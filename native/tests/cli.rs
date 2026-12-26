//! End-to-end CLI transport tests independent of a Chromium installation.
#![cfg(unix)]
use serde_json::{json, Value};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    os::unix::{
        fs::{symlink, MetadataExt, PermissionsExt},
        net::UnixListener,
    },
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

const BIN: &str = env!("CARGO_BIN_EXE_webpilot");

struct Fixture {
    tmp: TempDir,
    socket: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        // Use a short path for Darwin's sockaddr_un.
        let tmp = tempfile::tempdir_in("/tmp").unwrap();
        let uid = tmp.path().metadata().unwrap().uid();
        let dir = tmp.path().join(format!("wp2-{uid}"));
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        Self {
            tmp,
            socket: dir.join("test.sock"),
        }
    }
    fn command(&self) -> Command {
        let mut cmd = Command::new(BIN);
        cmd.env("TMPDIR", self.tmp.path())
            .env("PATH", "/nonexistent")
            .args(["--session", "test"]);
        cmd
    }
}

#[test]
fn installed_cli_fallback_preserves_arguments_and_exit_codes() {
    let f = Fixture::new();
    let bin = f.tmp.path().join("native-bin/webpilot");
    let script = f.tmp.path().join("dist/index.js");
    fs::create_dir(bin.parent().unwrap()).unwrap();
    fs::create_dir(script.parent().unwrap()).unwrap();
    fs::copy(BIN, &bin).unwrap();
    fs::write(
        script,
        "console.log(JSON.stringify(process.argv.slice(2)));process.exitCode=17",
    )
    .unwrap();
    for args in [
        vec!["--mcp", "--compact"],
        vec!["--stream"],
        vec![
            "--agent",
            "--session",
            "test",
            "open",
            "https://example.org/",
        ],
        vec!["--session", "test", "newtab"],
        vec!["--session", "test", "run", "--file", "a b.json"],
        vec!["--session", "test", "press", "--unknown"],
        vec!["--session", "test", "screenshot", "space & $(test)"],
    ] {
        let out = Command::new(&bin)
            .env("TMPDIR", f.tmp.path())
            .args(&args)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(17));
        assert_eq!(
            serde_json::from_slice::<Value>(&out.stdout).unwrap(),
            json!(args)
        );
    }
}

#[test]
fn rejects_non_private_directories_and_socket_substitution() {
    let f = Fixture::new();
    let dir = f.socket.parent().unwrap();
    let check = || {
        let out = f.command().arg("extract").output().unwrap();
        assert!(!out.status.success());
        assert!(out.stdout.is_empty());
        assert!(String::from_utf8_lossy(&out.stderr).contains("Unsafe session"));
    };
    fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
    check();
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(&f.socket, "not a socket").unwrap();
    check();
    fs::remove_file(&f.socket).unwrap();
    let target = f.tmp.path().join("other");
    let _listener = UnixListener::bind(&target).unwrap();
    symlink(target, &f.socket).unwrap();
    check();
    let replacement = f.tmp.path().join("moved");
    fs::rename(dir, &replacement).unwrap();
    symlink(replacement, dir).unwrap();
    check();
}

#[test]
fn exactly_one_request_on_success_failure_or_lost_receipt() {
    let f = Fixture::new();
    let listener = UnixListener::bind(&f.socket).unwrap();
    listener.set_nonblocking(true).unwrap();
    for (reply, success, valid) in [
        (r#"{"status":"verified","text":"done"}"#, true, true),
        (r#"{"status":"unconfirmed","text":"inspect"}"#, false, true),
        (r#"{"status":"failed","text":"stopped"}"#, false, true),
        ("", false, false),
        (r#"{"status":"ok","text":"private"#, false, false),
        (r#"{"status":"incorrect","text":"private"}"#, false, false),
    ] {
        let mut child = f
            .command()
            .args([
                "--agent", "click", "Save", "--role", "button", "--expect", "Done",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let start = Instant::now();
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    if start.elapsed() > Duration::from_secs(5)
                        || child.try_wait().unwrap().is_some()
                    {
                        let _ = child.kill();
                        let _ = child.wait();
                        panic!("CLI failed to connect");
                    }
                    thread::sleep(Duration::from_millis(2));
                }
                Err(e) => panic!("{e}"),
            }
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&raw).unwrap(),
            json!({"op":"click","name":"Save","role":"button","expect":"Done"})
        );
        stream.write_all(reply.as_bytes()).unwrap();
        drop(stream);
        let output = child.wait_with_output().unwrap();
        assert_eq!(output.status.success(), success);
        if valid {
            assert_eq!(output.stdout, format!("{reply}\n").as_bytes());
        } else {
            assert!(output.stdout.is_empty());
            let message = String::from_utf8_lossy(&output.stderr);
            assert!(message.contains("Check state before retrying"));
            assert!(!message.contains("private"));
        }
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}
