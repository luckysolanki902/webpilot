//! NUL-delimited Chromium debugging pipes. No TCP listener, arbitrary remote
//! endpoints, or user-supplied protocol methods. Each tab gets a fresh context.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    os::{fd::AsRawFd, unix::process::CommandExt},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
};
use tokio::sync::{broadcast, oneshot};

pub type Result<T> = std::result::Result<T, &'static str>;
type Pending = HashMap<u64, oneshot::Sender<Value>>;
#[derive(Default)]
struct State {
    next: u64,
    pending: Pending,
    closed: bool,
}
#[derive(Clone)]
pub struct Cdp {
    writer: mpsc::SyncSender<Vec<u8>>,
    state: Arc<Mutex<State>>,
    events: broadcast::Sender<Arc<Value>>,
}
pub struct Chrome(Child, tempfile::TempDir);
impl Drop for Chrome {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        // TempDir removes the per-process profile after the child exits.
        let _ = self.1.path();
    }
}
pub fn frame(r: &mut impl BufRead, delim: u8, limit: usize) -> io::Result<Option<Vec<u8>>> {
    let mut buf = Vec::new();
    let n = r.take(limit as u64 + 1).read_until(delim, &mut buf)?;
    if n == 0 {
        return Ok(None);
    }
    if n > limit || buf.pop() != Some(delim) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Some(buf))
}
pub fn launch(
    path: &str,
    sandbox: bool,
    proxy: Option<&str>,
    compact: bool,
) -> io::Result<(Chrome, Cdp)> {
    if !std::path::Path::new(path).is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let root = tempfile::Builder::new().prefix("wp-chrome-").tempdir()?;
    let (input, mut to_browser) = io::pipe()?;
    let (from_browser, output) = io::pipe()?;
    let mut cmd = Command::new(path);
    cmd.env_clear()
        .env("HOME", root.path())
        .env("LANG", "en_US.UTF-8")
        .arg(format!("--user-data-dir={}", root.path().display()))
        .args([
            "--remote-debugging-pipe",
            "--headless",
            "--no-startup-window",
            "--no-first-run",
            "--disable-background-networking",
            "--disable-extensions",
            "--disable-sync",
            "--disable-dev-shm-usage",
            "--no-default-browser-check",
            "--disable-breakpad",
            "--disable-component-update",
            "--disable-default-apps",
            "--disable-features=Translate",
            "--disable-gpu",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if compact {
        cmd.args([
            "--disable-software-rasterizer",
            "--disable-gpu-compositing",
            "--window-size=800,600",
            "--disable-webgl",
        ]);
    }
    if let Some(proxy) = proxy {
        let Some(port) = proxy
            .strip_prefix("http://127.0.0.1:")
            .filter(|v| v.bytes().all(|c| c.is_ascii_digit()))
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|v| *v > 0)
        else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        cmd.arg(format!("--proxy-server=http://127.0.0.1:{port}"))
            .args([
                "--proxy-bypass-list=<-loopback>",
                "--disable-quic",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ]);
    }
    if !sandbox {
        cmd.arg("--no-sandbox");
    }
    let (fd_in, fd_out) = (input.as_raw_fd(), output.as_raw_fd());
    // SAFETY: the pipe ends remain owned through spawn. Only async-signal-safe
    // descriptor operations are performed in the child. Duplicate both first
    // to avoid overwriting an input descriptor numbered 3 or 4.
    unsafe {
        cmd.pre_exec(move || {
            let a = libc::fcntl(fd_in, libc::F_DUPFD_CLOEXEC, 5);
            let b = libc::fcntl(fd_out, libc::F_DUPFD_CLOEXEC, 5);
            if a < 0 || b < 0 || libc::dup2(a, 3) < 0 || libc::dup2(b, 4) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = Chrome(cmd.spawn()?, root);
    drop((input, output));
    let (writer, rx) = mpsc::sync_channel::<Vec<u8>>(128);
    let state = Arc::new(Mutex::new(State::default()));
    let shared = state.clone();
    let (events, _) = broadcast::channel(512);
    let tx = events.clone();
    thread::spawn(move || {
        for bytes in rx {
            if to_browser.write_all(&bytes).is_err() {
                break;
            }
        }
    });
    thread::spawn(move || {
        let mut reader = BufReader::new(from_browser);
        while let Ok(Some(bytes)) = frame(&mut reader, 0, 8 << 20) {
            let Ok(v) = serde_json::from_slice::<Value>(&bytes) else {
                break;
            };
            if let Some(id) = v["id"].as_u64() {
                if let Some(reply) = shared.lock().unwrap().pending.remove(&id) {
                    let _ = reply.send(v);
                }
            } else if v["method"] == "Fetch.requestPaused"
                || (v["method"] == "Page.lifecycleEvent"
                    && v["params"]["name"] == "DOMContentLoaded")
            {
                let _ = tx.send(Arc::new(v));
            }
        }
        let mut s = shared.lock().unwrap();
        s.closed = true;
        s.pending.clear();
    });
    Ok((
        child,
        Cdp {
            writer,
            state,
            events,
        },
    ))
}
struct Guard(Arc<Mutex<State>>, u64);
impl Drop for Guard {
    fn drop(&mut self) {
        self.0.lock().unwrap().pending.remove(&self.1);
    }
}
impl Cdp {
    pub async fn call(&self, session: &str, method: &str, params: Value) -> Result<Value> {
        let (tx, rx) = oneshot::channel();
        let id = {
            let mut s = self.state.lock().unwrap();
            if s.closed {
                return Err("CLOSED");
            }
            s.next += 1;
            let id = s.next;
            s.pending.insert(id, tx);
            id
        };
        let _guard = Guard(self.state.clone(), id);
        let mut request = json!({"id":id,"method":method,"params":params});
        if !session.is_empty() {
            request["sessionId"] = json!(session);
        }
        let mut bytes = serde_json::to_vec(&request).map_err(|_| "INVALID")?;
        bytes.push(0);
        self.writer.try_send(bytes).map_err(|_| "CLOSED")?;
        let mut response = rx.await.map_err(|_| "CLOSED")?;
        if response.get("error").is_some() {
            return Err("UNCONFIRMED");
        }
        Ok(response["result"].take())
    }
    pub async fn open(&self, session: &str, url: &str, local: bool) -> Result<u64> {
        self.call(session, "Page.enable", json!({})).await?;
        self.call(
            session,
            "Page.setLifecycleEventsEnabled",
            json!({"enabled":true}),
        )
        .await?;
        let mut events = self.events.subscribe();
        let r = if local {
            // Never load the application during restore. This fresh context
            // cannot have an existing service worker or cached documents.
            self.call(
                session,
                "Fetch.enable",
                json!({"patterns":[{"urlPattern":"*"}]}),
            )
            .await?;
            let driver = self.clone();
            let target = session.to_owned();
            let params = json!({"url":url});
            let pending =
                tokio::spawn(async move { driver.call(&target, "Page.navigate", params).await });
            loop {
                let event = events.recv().await.map_err(|_| "UNCONFIRMED")?;
                if event["sessionId"] != session || event["method"] != "Fetch.requestPaused" {
                    continue;
                }
                if event["params"]["request"]["url"] != url
                    || event["params"]["resourceType"] != "Document"
                {
                    return Err("UNCONFIRMED");
                }
                self.call(session, "Fetch.fulfillRequest",json!({
                    "requestId":event["params"]["requestId"], "responseCode":200,
                    "responseHeaders":[{"name":"Content-Type","value":"text/html"},{"name":"Cache-Control","value":"no-store"},{"name":"Content-Security-Policy","value":"default-src 'none'"}],
                    "body":"PCFkb2N0eXBlIGh0bWw+PGJvZHk+"
                })).await?;
                break;
            }
            let response = pending.await.map_err(|_| "CLOSED")??;
            self.call(session, "Fetch.disable", json!({})).await?;
            response
        } else {
            self.call(session, "Page.navigate", json!({"url":url}))
                .await?
        };
        let frame = r["frameId"].as_str().ok_or("UNCONFIRMED")?;
        let loader = r["loaderId"].as_str().ok_or("UNCONFIRMED")?;
        if r.get("errorText").is_some() || r["isDownload"] == true {
            return Err("UNCONFIRMED");
        }
        loop {
            let event = events.recv().await.map_err(|_| "UNCONFIRMED")?;
            if event["sessionId"] == session
                && event["params"]["loaderId"] == loader
                && event["params"]["frameId"] == frame
            {
                break;
            }
        }
        let world = self
            .call(
                session,
                "Page.createIsolatedWorld",
                json!({"frameId":frame,"worldName":"webpilot.reader"}),
            )
            .await?;
        world["executionContextId"].as_u64().ok_or("UNCONFIRMED")
    }
    pub async fn eval(
        &self,
        session: &str,
        world: u64,
        script: &'static str,
        data: Value,
    ) -> Result<Value> {
        let mut reply=self.call(session,"Runtime.callFunctionOn",json!({
            "executionContextId":world,"functionDeclaration":script.trim().trim_end_matches(';'),"arguments":[{"value":data}],
            "returnByValue":true,"silent":true,"awaitPromise":true
        })).await?;
        if reply.get("exceptionDetails").is_some() {
            return Err("UNCONFIRMED");
        }
        Ok(reply["result"]["value"].take())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frames_are_bounded_and_complete() {
        let mut b = &b"abc\0de\0"[..];
        assert_eq!(frame(&mut b, 0, 4).unwrap().unwrap(), b"abc");
        assert_eq!(frame(&mut b, 0, 4).unwrap().unwrap(), b"de");
        assert!(frame(&mut b, 0, 4).unwrap().is_none());
        for input in ["abcd\0", "abc", "abc\n"] {
            assert!(frame(&mut input.as_bytes(), 0, 4).is_err())
        }
    }
}
