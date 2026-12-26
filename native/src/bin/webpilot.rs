//! Single-command client for existing Webpilot sessions. Use the JS CLI for
//! session startup, MCP, streaming, files and commands outside the fast subset.
//! Once connected, a missing receipt is uncertain. Never replay the operation.
use std::{
    env,
    path::PathBuf,
    process::{Command, ExitCode},
};

fn entry() -> Option<PathBuf> {
    let exe = env::current_exe().ok()?.canonicalize().ok()?;
    let bin = exe.parent()?;
    let root = match bin.file_name()?.to_str()? {
        "native-bin" => bin.parent()?,
        "debug" | "release" if bin.parent()?.ends_with("native/target") => {
            bin.ancestors().nth(3)?
        }
        _ => return None,
    };
    let script = root.join("dist/index.js");
    script.is_file().then_some(script)
}

fn node() -> ExitCode {
    if let Some(script) = entry() {
        let mut cmd = Command::new("node");
        cmd.arg(script).args(env::args_os().skip(1));
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let _ = cmd.exec();
        }
        #[cfg(not(unix))]
        if let Ok(status) = cmd.status() {
            return ExitCode::from(status.code().unwrap_or(1) as u8);
        }
    }
    eprintln!("Cannot start Webpilot. Check Node.js and the installed package.");
    ExitCode::FAILURE
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.len() == 1 && (args[0] == "--version" || args[0] == "-V") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    #[cfg(unix)]
    if let Some(call) = args
        .iter()
        .map(|a| a.to_str())
        .collect::<Option<Vec<_>>>()
        .and_then(session::parse)
    {
        match session::dispatch(call) {
            Ok(Some(code)) => return code,
            Ok(None) => (),
            Err(msg) => {
                eprintln!("{msg}");
                return ExitCode::FAILURE;
            }
        }
    }
    node()
}

#[cfg(unix)]
mod session {
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::{
        borrow::Cow,
        env, fs,
        io::{self, Read, Write},
        net::Shutdown,
        os::unix::{
            fs::{FileTypeExt, MetadataExt},
            net::UnixStream,
        },
        path::{Path, PathBuf},
        process::ExitCode,
        time::{Duration, Instant},
    };

    const UNCERTAIN: &str = "Session ended. Check state before retrying.";
    const OFFLINE: &str = "Session unavailable. Start with open. Check state before retrying.";
    const UNSAFE: &str = "Unsafe session directory or socket";
    const LIMIT: u64 = 16 * 1024 * 1024;

    pub(super) struct Call<'a> {
        name: &'a str,
        json: bool,
        command: Value,
    }

    fn number(s: &str) -> Option<Value> {
        if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n = s.parse::<u64>().ok()?;
        (n <= 9_007_199_254_740_991).then_some(Value::from(n))
    }

    // Deliberately conservative. Unknown or ambiguous syntax delegates to
    // src/cli/parser.ts before looking up the socket. All requests still pass
    // through the original command validator and browser engine.
    pub(super) fn parse(mut args: Vec<&str>) -> Option<Call<'_>> {
        let i = args.iter().position(|a| *a == "--session")?;
        let name = *args.get(i + 1)?;
        if !(1..=24).contains(&name.len())
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || name.starts_with("--")
        {
            return None;
        }
        args.drain(i..i + 2);
        let json = if let Some(i) = args.iter().position(|a| *a == "--agent") {
            args.remove(i);
            true
        } else {
            false
        };
        if args.first() == Some(&"-V") {
            return None;
        }
        let mut iter = args.into_iter();
        let original = iter.next().unwrap_or("snapshot");
        let op = match original {
            "open" | "go" | "goto" => "navigate",
            "show" | "find" | "s" => "snapshot",
            "fill" | "t" => "type",
            "reload" => "refresh",
            "c" => "click",
            other => other,
        };
        let mut command = json!({"op":op});
        let mut positional = Vec::new();
        while let Some(word) = iter.next() {
            let Some(flag) = word.strip_prefix("--") else {
                positional.push(word);
                continue;
            };
            let key = if flag == "stable-ms" {
                "stableMs"
            } else {
                flag
            };
            if command.get(key).is_some() {
                return None;
            }
            command[key] = match flag {
                "diff" | "full" | "rank" | "recover" => Value::Bool(true),
                "links" | "forms" | "tables" | "meta" | "text" if op == "extract" => {
                    if command.get("type").is_some() {
                        return None;
                    }
                    command["type"] = Value::from(flag);
                    continue;
                }
                "stable-ms" | "limit" | "budget" | "timeout" => {
                    let raw = iter.next()?;
                    if flag == "timeout"
                        && (raw.starts_with('0')
                            || raw.len() > 5
                            || !matches!(
                                op,
                                "click"
                                    | "check"
                                    | "press"
                                    | "navigate"
                                    | "type"
                                    | "wait"
                                    | "hover"
                                    | "select"
                            ))
                    {
                        return None;
                    }
                    number(raw)?
                }
                "focus" | "role" | "selector" | "expect" => {
                    let raw = iter.next()?;
                    if raw.is_empty()
                        || raw.starts_with("--")
                        || (flag == "expect" && raw.starts_with('{'))
                    {
                        return None;
                    }
                    Value::from(raw)
                }
                _ => return None,
            };
        }
        let mut rest = positional.into_iter();
        match op {
            "navigate" => command["url"] = Value::from(rest.next()?),
            "newtab" => {
                if let Some(url) = rest.next() {
                    command["url"] = Value::from(url);
                }
            }
            "extract" | "snapshot" if op == "extract" || original == "find" => {
                if let Some(focus) = rest.next() {
                    command["focus"] = Value::from(focus);
                } else if original == "find" {
                    return None;
                }
            }
            "click" | "check" | "select" | "hover" | "type" => {
                let target = rest.next()?;
                let digits = target
                    .strip_prefix('@')
                    .or_else(|| target.strip_prefix('[')?.strip_suffix(']'))
                    .unwrap_or(target);
                if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                    command["elementId"] = number(digits)?;
                } else {
                    command["name"] = Value::from(target);
                }
                if matches!(op, "type" | "select") {
                    command[if op == "type" { "text" } else { "value" }] =
                        Value::from(rest.next()?);
                }
            }
            "press" => command["key"] = Value::from(rest.next()?),
            "wait" if command.get("expect").is_none() => {
                command["expect"] = Value::from(rest.next()?)
            }
            "tab" => {
                let arg = rest.next()?;
                command["index"] = number(
                    arg.strip_prefix('[')
                        .and_then(|s| s.strip_suffix(']'))
                        .unwrap_or(arg),
                )?;
            }
            "scroll" => {
                command["direction"] = Value::from(rest.next().unwrap_or("down"));
                if let Some(raw) = rest.next() {
                    command["amount"] = number(raw)?;
                }
            }
            "stats" | "history" | "tabs" | "snapshot" | "cancel" | "close" | "closetab"
            | "back" | "forward" | "refresh" | "wait" | "site_tools" => {}
            _ => return None,
        }
        if rest.next().is_some() {
            return None;
        }
        Some(Call {
            name,
            json,
            command,
        })
    }

    fn socket(name: &str) -> PathBuf {
        // Match node:os.tmpdir on Unix, including its TMP and TEMP fallbacks.
        let dir = ["TMPDIR", "TMP", "TEMP"]
            .into_iter()
            .filter_map(env::var_os)
            .find(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        dir.join(format!("wp2-{}", uid()))
            .join(format!("{name}.sock"))
    }
    fn uid() -> u32 {
        // SAFETY: getuid() has no arguments or preconditions.
        unsafe { libc::getuid() }
    }
    fn inspect(path: &Path) -> Result<bool, &'static str> {
        let read = |p: &Path| match fs::symlink_metadata(p) {
            Ok(meta) if meta.uid() == uid() => Ok(Some(meta)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            _ => Err(UNSAFE),
        };
        let Some(dir) = read(path.parent().ok_or(UNSAFE)?)? else {
            return Ok(false);
        };
        if !dir.is_dir() || dir.mode() & 0o077 != 0 {
            return Err(UNSAFE);
        }
        let Some(socket) = read(path)? else {
            return Ok(false);
        };
        if !socket.file_type().is_socket() {
            return Err(UNSAFE);
        }
        Ok(true)
    }

    // Check the connected peer as well as the path, before sending anything.
    #[cfg(target_os = "macos")]
    fn same_user(stream: &UnixStream) -> bool {
        use std::os::fd::AsRawFd;
        let (mut user, mut group) = (0, 0);
        // SAFETY: the stream owns a live descriptor and both outputs are valid.
        let status = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut user, &mut group) };
        status == 0 && user == uid()
    }
    #[cfg(target_os = "linux")]
    fn same_user(stream: &UnixStream) -> bool {
        use std::{mem::size_of, os::fd::AsRawFd};
        let mut cred = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let size = size_of::<libc::ucred>() as libc::socklen_t;
        let mut len = size;
        // SAFETY: the descriptor is live, with a writable, correctly sized ucred.
        let status = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&mut cred as *mut libc::ucred).cast(),
                &mut len,
            )
        };
        status == 0 && len == size && cred.uid == uid()
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fn same_user(_: &UnixStream) -> bool {
        // Native binaries are only distributed for the verified platforms.
        false
    }

    fn request(stream: UnixStream, data: &[u8]) -> io::Result<Vec<u8>> {
        request_until(stream, data, Instant::now() + Duration::from_secs(95))
    }

    fn request_until(
        mut stream: UnixStream,
        mut data: &[u8],
        deadline: Instant,
    ) -> io::Result<Vec<u8>> {
        use std::os::fd::AsRawFd;
        let mut body = Vec::new();
        // Never set socket options after writing. Darwin can reject those
        // operations when the peer has closed but unread reply bytes remain.
        stream.set_nonblocking(true)?;
        let fd = stream.as_raw_fd();
        let ready = |events, op: &mut dyn FnMut() -> io::Result<usize>| {
            let mut poll = libc::pollfd {
                fd,
                events,
                revents: 0,
            };
            loop {
                let now = Instant::now();
                if now >= deadline {
                    return Err(io::ErrorKind::TimedOut.into());
                }
                match op() {
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {}
                    result => return result,
                }
                let ms = (deadline - now)
                    .as_millis()
                    .saturating_add(1)
                    .min(i32::MAX as u128) as i32;
                // SAFETY: a single valid pollfd refers to the live stream.
                if unsafe { libc::poll(&mut poll, 1, ms) } < 0 {
                    let err = io::Error::last_os_error();
                    if err.kind() != io::ErrorKind::Interrupted {
                        return Err(err);
                    }
                }
            }
        };
        while !data.is_empty() {
            let count = ready(libc::POLLOUT, &mut || stream.write(data))?;
            if count == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            data = &data[count..];
        }
        stream.shutdown(Shutdown::Write)?;
        let mut chunk = [0u8; 8192];
        loop {
            let count = ready(libc::POLLIN, &mut || stream.read(&mut chunk))?;
            if count == 0 {
                return Ok(body);
            }
            if body.len() + count > LIMIT as usize {
                return Err(io::ErrorKind::InvalidData.into());
            }
            body.extend_from_slice(&chunk[..count]);
        }
    }

    // Borrow plain text directly and skip optional metadata. A typed receipt
    // also rejects duplicate status or text fields instead of accepting the last.
    #[derive(Deserialize)]
    struct Receipt<'a> {
        #[serde(borrow)]
        status: Cow<'a, str>,
        #[serde(borrow)]
        text: Cow<'a, str>,
    }

    fn reply(body: &[u8], json: bool, mut output: impl Write) -> io::Result<ExitCode> {
        let raw = std::str::from_utf8(body).map_err(|_| io::ErrorKind::InvalidData)?;
        if !raw.trim_start().starts_with('{') {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let parsed: Receipt = serde_json::from_str(raw)?;
        let text = parsed.text.as_ref();
        let status = parsed.status.as_ref();
        let code = match status {
            "ok" | "verified" => ExitCode::SUCCESS,
            "failed" | "unconfirmed" => ExitCode::FAILURE,
            _ => return Err(io::ErrorKind::InvalidData.into()),
        };
        if json {
            // Echo the compact receipt as emitted by the JS server. Never
            // propagate embedded line delimiters into a JSONL stream.
            if body.iter().any(|b| matches!(b, b'\r' | b'\n')) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            output.write_all(body)?;
            output.write_all(b"\n")?;
        } else if status == "ok" {
            writeln!(output, "{text}")?;
        } else if text.is_empty() {
            writeln!(output, "{status}")?;
        } else {
            writeln!(output, "{status}: {text}")?;
        }
        Ok(code)
    }

    pub(super) fn dispatch(call: Call<'_>) -> Result<Option<ExitCode>, &'static str> {
        let path = socket(call.name);
        let data = serde_json::to_vec(&call.command).map_err(|_| "Invalid command")?;
        if data.len() > 262144 {
            return Ok(None);
        }
        if !inspect(&path)? {
            return if call.command["op"] == "navigate" || call.command["op"] == "newtab" {
                Ok(None)
            } else {
                Err(OFFLINE)
            };
        }
        let stream = UnixStream::connect(path).map_err(|_| OFFLINE)?;
        if !same_user(&stream) {
            return Err(UNSAFE);
        }
        // From here on, even a timeout or malformed reply may follow a write.
        let body = request(stream, &data).map_err(|_| UNCERTAIN)?;
        reply(&body, call.json, io::stdout().lock())
            .map(Some)
            .map_err(|_| UNCERTAIN)
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::thread;

        fn job(args: &[&str]) -> Value {
            parse(
                ["--agent", "--session", "e2e_0-ts"]
                    .iter()
                    .chain(args.iter())
                    .copied()
                    .collect(),
            )
            .unwrap()
            .command
        }
        #[test]
        fn handles_aliases_and_defaults() {
            assert_eq!(job(&[]), json!({"op":"snapshot"}));
            for op in ["show", "s", "snapshot"] {
                assert_eq!(job(&[op]), job(&[]));
            }
            for op in ["go", "goto", "open", "navigate"] {
                assert_eq!(
                    job(&[op, "http://localhost/", "--timeout", "120"]),
                    json!({"op":"navigate","url":"http://localhost/","timeout":120})
                );
            }
            for op in ["type", "t", "fill"] {
                assert_eq!(
                    job(&[op, "[009]", "A\nB"]),
                    json!({"op":"type","elementId":9,"text":"A\nB"})
                );
            }
            assert_eq!(job(&["reload"]), json!({"op":"refresh"}));
            assert_eq!(
                job(&["find", "next", "--rank"]),
                json!({"op":"snapshot","focus":"next","rank":true})
            );
            assert_eq!(job(&["newtab"]), json!({"op":"newtab"}));
            assert_eq!(job(&["tab", "[0]"]), json!({"op":"tab","index":0}));
            assert_eq!(job(&["scroll"]), json!({"op":"scroll","direction":"down"}));
        }
        #[test]
        fn preserves_strings_flags_and_reference_kinds() {
            assert_eq!(
                job(&["type", "👩‍💻", ""]),
                json!({"op":"type","name":"👩‍💻","text":""})
            );
            assert_eq!(
                job(&["press", "Enter"]),
                json!({"op":"press","key":"Enter"})
            );
            assert_eq!(
                job(&["select", "A", "East"]),
                json!({"op":"select","name":"A","value":"East"})
            );
            assert_eq!(
                job(&[
                    "c",
                    "Save",
                    "--role",
                    "button",
                    "--expect",
                    "Done",
                    "--stable-ms",
                    "0"
                ]),
                json!({"op":"click","name":"Save","role":"button","expect":"Done","stableMs":0})
            );
            assert_eq!(job(&["wait", "Done"]), job(&["wait", "--expect", "Done"]));
            assert_eq!(
                job(&["snapshot", "--budget", "120", "--diff"]),
                json!({"op":"snapshot","budget":120,"diff":true})
            );
            for kind in ["links", "tables", "forms", "text", "meta"] {
                assert_eq!(
                    job(&[
                        "extract",
                        "needle",
                        &format!("--{kind}"),
                        "--selector",
                        "main",
                        "--limit",
                        "30"
                    ]),
                    json!({"op":"extract","focus":"needle","type":kind,"selector":"main","limit":30})
                );
            }
            for arg in ["1", "[1]", "@1"] {
                assert_eq!(job(&["hover", arg]), json!({"op":"hover","elementId":1}));
            }
            for arg in ["[1", "@1x", "@", "@@1", "-1", "１"] {
                assert_eq!(job(&["hover", arg]), json!({"op":"hover","name":arg}));
            }
        }

        #[test]
        fn refuses_ambiguous_syntax_before_dispatch() {
            for args in [
                vec!["click", "ok", "--expect", "{}"],
                vec!["click", "a", "b"],
                vec!["type", "name"],
                vec!["extract", "--meta", "--links"],
                vec!["--mcp"],
                vec!["--help"],
                vec!["--version"],
                vec!["--session", "other", "stats"],
                vec!["run", "--file", "private.json"],
                vec!["screenshot"],
                vec!["wait", "--timeout", "-1"],
                vec!["snapshot", "--budget", "12", "--budget", "60"],
                vec!["hover", "9007199254740992"],
                vec!["press", "--unknown"],
                vec!["tab", "@1"],
                vec!["--stream"],
                vec!["--serve", "x"],
                vec!["eval", "x"],
                vec!["source"],
            ] {
                let mut invocation = vec!["--session", "x"];
                invocation.extend(args);
                assert!(parse(invocation).is_none());
            }
        }
        #[test]
        fn invalid_session_names_never_resolve_to_paths() {
            for name in [
                "",
                "/",
                "..",
                "./relative",
                "a.sock",
                "our name",
                "👀",
                "abcdefghijklmnopqrstuvwxyz",
                "--help",
                "a\nb",
            ] {
                assert!(parse(vec!["--session", name, "stats"]).is_none());
            }
            let call = parse(vec!["extract", "--agent", "--session", "a_123-4"]).unwrap();
            assert!(call.json);
            assert_eq!(call.name, "a_123-4");
        }
        #[test]
        fn output_and_exit_codes_match_the_js_cli() {
            for status in ["ok", "verified", "failed", "unconfirmed"] {
                let data = json!({"text":"中文\nline2","status":status}).to_string();
                for json in [false, true] {
                    let mut out = vec![];
                    let code = reply(data.as_bytes(), json, &mut out).unwrap();
                    assert_eq!(
                        code,
                        if matches!(status, "failed" | "unconfirmed") {
                            ExitCode::FAILURE
                        } else {
                            ExitCode::SUCCESS
                        }
                    );
                    let expected = if json {
                        format!("{data}\n")
                    } else if status == "ok" {
                        "中文\nline2\n".into()
                    } else {
                        format!("{status}: 中文\nline2\n")
                    };
                    assert_eq!(out, expected.as_bytes());
                }
            }
        }
        #[test]
        fn uncertain_receipts_do_not_disclose_body() {
            for data in [
                "",
                "null",
                "malformed",
                r#"["ok","secret"]"#,
                r#"{"status":"ok"}"#,
                r#"{"status":"fake","text":"secret"}"#,
                r#"{"status":"failed","status":"ok","text":"secret"}"#,
                r#"{"status":"ok","text":"ok","text":"secret"}"#,
                r#"{"status":"ok","text":"secret"}{}"#,
                "{\n\"status\":\"ok\",\"text\":\"secret\"}",
            ] {
                let mut out = vec![];
                assert!(reply(data.as_bytes(), true, &mut out).is_err());
                assert!(out.is_empty());
            }
        }
        #[test]
        fn silent_open_peer_cannot_extend_the_deadline() {
            let (a, _b) = UnixStream::pair().unwrap();
            let result = request_until(a, b"test", Instant::now() + Duration::from_millis(5));
            assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        }
        #[test]
        fn expired_request_is_never_sent() {
            let (a, mut b) = UnixStream::pair().unwrap();
            assert!(same_user(&a));
            let result = request_until(a, b"cancelled", Instant::now());
            assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
            let mut data = Vec::new();
            b.read_to_end(&mut data).unwrap();
            assert!(data.is_empty());
        }
        #[test]
        fn accepts_optional_metadata_and_escaped_text() {
            let raw = br#"{"status":"ok","text":"A\nB","metadata":{"value":[1,false]}}"#;
            let mut output = vec![];
            assert_eq!(reply(raw, false, &mut output).unwrap(), ExitCode::SUCCESS);
            assert_eq!(output, b"A\nB\n");
        }
        #[test]
        fn receives_last_chunk_after_immediate_disconnect() {
            for _ in 0..64 {
                let (a, mut b) = UnixStream::pair().unwrap();
                let sender = thread::spawn(move || {
                    let mut cmd = String::new();
                    b.read_to_string(&mut cmd).unwrap();
                    assert_eq!(cmd, "request");
                    b.write_all(&[b'a'; 16384]).unwrap();
                    b.write_all(b"last").unwrap();
                });
                let data = request(a, b"request").unwrap();
                sender.join().unwrap();
                assert_eq!(data.len(), 16388);
                assert!(data.ends_with(b"last"));
            }
        }
    }
}
