mod cdp;
mod task;

use cdp::{Cdp, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    future::{poll_fn, Future},
    io::{self, Write},
    task::Poll,
    thread,
    time::{Duration, Instant},
};
use task::Task;
use tokio::{
    sync::{mpsc, oneshot},
    time::{timeout, timeout_at},
};

struct Job {
    task: Task,
    arrival: Instant,
    deadline: Instant,
}
enum Event {
    Request(Vec<u8>),
    Done(u64, Result<Value>),
    Stop,
}
struct Active {
    account: String,
    cancel: Option<oneshot::Sender<()>>,
    permit: mpsc::Sender<()>,
}
fn elapsed(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.
}
fn reply(v: Value) -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{v}")?;
    stdout.flush()
}
fn error(id: u64, code: &str) -> Value {
    json!({"id":id,"error":code})
}

async fn until<T>(
    mut cancel: oneshot::Receiver<()>,
    deadline: Instant,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    let mut work = std::pin::pin!(work);
    timeout_at(
        deadline.into(),
        poll_fn(move |cx| {
            if std::pin::Pin::new(&mut cancel).poll(cx).is_ready() {
                Poll::Ready(Err("CANCELLED"))
            } else {
                work.as_mut().poll(cx)
            }
        }),
    )
    .await
    .map_err(|_| "TIMEOUT")?
}
async fn run(
    cdp: Cdp,
    job: Job,
    cancel: oneshot::Receiver<()>,
    permit: mpsc::Receiver<()>,
) -> Result<Value> {
    let start = Instant::now();
    if start >= job.deadline {
        return Err("TIMEOUT");
    }
    // A context must be accounted for even when the caller disconnects or times out.
    // Retire the entire browser if we cannot prove disposal.
    let ctx = timeout(Duration::from_secs(5), task::create(&cdp))
        .await
        .map_err(|_| "CLOSED")?
        .map_err(|_| "CLOSED")?;
    let answer = until(cancel, job.deadline, async {
        let tab = task::attach(&cdp, &ctx).await?;
        task::perform(&cdp, &tab, &job.task, start, permit).await
    })
    .await;
    task::dispose(&cdp, &ctx).await.map_err(|_| "CLOSED")?;
    let mut out = answer?;
    out["queueMs"] = json!((start - job.arrival).as_secs_f64() * 1000.);
    out["processingMs"] = json!(elapsed(start));
    Ok(out)
}
fn eligible(queue: &VecDeque<Job>, active: &HashMap<u64, Active>) -> Option<usize> {
    queue
        .iter()
        .position(|j| !active.values().any(|a| a.account == j.task.account))
}
fn fixture_url(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.split_once('/'))
        .is_some_and(|(port, _)| {
            port.bytes().all(|c| c.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|n| n > 0)
        })
}
async fn schedule(cdp: Cdp, capacity: usize, sandbox: bool) -> io::Result<()> {
    let (tx, mut rx) = mpsc::channel(64);
    let reader = tx.clone();
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        while let Ok(Some(line)) = cdp::frame(&mut input, b'\n', 131072) {
            if reader.blocking_send(Event::Request(line)).is_err() {
                return;
            }
        }
        let _ = reader.blocking_send(Event::Stop);
    });
    let mut queue = VecDeque::<Job>::new();
    let mut active = HashMap::<u64, Active>::new();
    // The greeting identifies the wire protocol. Keep 5.0.0 Node and Python
    // clients compatible across documentation-only package releases.
    reply(json!({"ready":true,"version":"5.0.0"}))?;
    loop {
        while let Some(i) = queue.iter().position(|q| q.deadline <= Instant::now()) {
            let job = queue.remove(i).unwrap();
            reply(error(job.task.id, "TIMEOUT"))?;
        }
        while active.len() < capacity {
            let Some(i) = eligible(&queue, &active) else {
                break;
            };
            let job = queue.remove(i).unwrap();
            let id = job.task.id;
            let (stop, cancel) = oneshot::channel();
            let (permit, gate) = mpsc::channel(1);
            active.insert(
                id,
                Active {
                    account: job.task.account.clone(),
                    cancel: Some(stop),
                    permit,
                },
            );
            let tx = tx.clone();
            let cdp = cdp.clone();
            tokio::spawn(async move {
                let result = run(cdp, job, cancel, gate).await;
                let _ = tx.send(Event::Done(id, result)).await;
            });
        }
        let event = if let Some(next) = queue.iter().map(|q| q.deadline).min() {
            let Ok(event) = timeout_at(next.into(), rx.recv()).await else {
                continue;
            };
            event
        } else {
            rx.recv().await
        };
        match event {
            Some(Event::Request(line)) => {
                let Ok(v) = serde_json::from_slice::<Value>(&line) else {
                    return Ok(());
                };
                if let Some(id) = v["permit"].as_u64() {
                    if let Some(a) = active.get(&id) {
                        let _ = a.permit.try_send(());
                    }
                    continue;
                }
                if let Some(id) = v["cancel"].as_u64() {
                    if let Some(i) = queue.iter().position(|q| q.task.id == id) {
                        queue.remove(i);
                        reply(error(id, "CANCELLED"))?;
                    } else if let Some(sender) = active.get_mut(&id).and_then(|a| a.cancel.take()) {
                        let _ = sender.send(());
                    }
                    continue;
                }
                let id = v["id"].as_u64().unwrap_or_default();
                if active.contains_key(&id) || queue.iter().any(|q| q.task.id == id) {
                    return Ok(());
                }
                let task = match serde_json::from_value::<Task>(v) {
                    Ok(t) if t.valid() && (sandbox || fixture_url(&t.url)) => t,
                    _ => {
                        reply(error(id, "INVALID"))?;
                        continue;
                    }
                };
                if queue.len() >= 128 {
                    reply(error(id, "BUSY"))?;
                    continue;
                }
                let arrival = Instant::now();
                let deadline = arrival + Duration::from_millis(task.timeout_ms);
                queue.push_back(Job {
                    task,
                    arrival,
                    deadline,
                });
            }
            Some(Event::Done(id, result)) => {
                let active_job = active.remove(&id).unwrap();
                if matches!(result, Err("CLOSED")) {
                    return Ok(());
                }
                reply(if active_job.cancel.is_none() {
                    error(id, "CANCELLED")
                } else {
                    match result {
                        Ok(value) => json!({"id":id,"result":value}),
                        Err(code) => error(id, code),
                    }
                })?;
            }
            _ => return Ok(()),
        }
    }
}

pub fn serve(
    path: &str,
    capacity: usize,
    sandbox: bool,
    proxy: Option<&str>,
    compact: bool,
) -> io::Result<()> {
    if !(1..=32).contains(&capacity) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (_chrome, cdp) = cdp::launch(path, sandbox, proxy, compact)?;
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_time()
        .build()?
        .block_on(schedule(cdp, capacity, sandbox))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixture_mode_restricts_entrypoint() {
        assert!(fixture_url("http://127.0.0.1:3100/form"));
        for invalid in [
            "https://example.org/",
            "http://127.0.0.1:80@example.com/",
            "http://127.0.0.1:65536/",
            "http://127.0.0.1:0/",
        ] {
            assert!(!fixture_url(invalid));
        }
    }
    #[test]
    fn deadline_and_cancel_prevent_dispatch() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tx, rx) = oneshot::channel();
            tx.send(()).unwrap();
            assert_eq!(
                until(rx, Instant::now() + Duration::from_secs(1), async { Ok(1) }).await,
                Err("CANCELLED")
            );
            let (_tx, rx) = oneshot::channel();
            assert_eq!(
                until::<u8>(
                    rx,
                    Instant::now() + Duration::from_millis(2),
                    std::future::pending()
                )
                .await,
                Err("TIMEOUT")
            );
        });
    }
    #[test]
    fn account_fifo_does_not_block_others() {
        let q:VecDeque<_>=["a","a","b","c"].into_iter().enumerate().map(|(i,a)| Job{arrival:Instant::now(),deadline:Instant::now(),task:serde_json::from_value(json!({"id":i+1,"account":a,"url":"https://example.org/","selector":"p","timeoutMs":5000,"stableMs":100,"maxBytes":512})).unwrap()}).collect();
        let mut active = HashMap::new();
        assert_eq!(eligible(&q, &active), Some(0));
        for (id, account, idx) in [(1, "a", Some(2)), (2, "b", Some(3)), (3, "c", None)] {
            active.insert(
                id,
                Active {
                    account: account.into(),
                    cancel: None,
                    permit: mpsc::channel(1).0,
                },
            );
            assert_eq!(eligible(&q, &active), idx);
        }
    }
}
