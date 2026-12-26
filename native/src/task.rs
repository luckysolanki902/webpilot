use crate::cdp::{Cdp, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use tokio::time::{sleep, timeout};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Task {
    pub id: u64,
    pub account: String,
    pub url: String,
    pub selector: String,
    pub expected: Option<String>,
    #[serde(default)]
    fields: Vec<(String, String)>,
    pub timeout_ms: u64,
    stable_ms: u64,
    max_bytes: usize,
    // Session state travels only on the trusted pipe to the encrypted store.
    #[serde(skip_serializing)]
    pub cookies: Option<Vec<Value>>,
    #[serde(skip_serializing)]
    storage: Option<Value>,
}
fn clean_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
}
impl Task {
    pub fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        self.id > 0
            && self.id <= 9_007_199_254_740_991
            && clean_id(&self.account)
            && (1..=60000).contains(&self.timeout_ms)
            && self.stable_ms <= 5000
            && (16..=65536).contains(&self.max_bytes)
            && !self.selector.trim().is_empty()
            && self.selector.len() <= 2048
            && self
                .expected
                .as_ref()
                .is_none_or(|s| !s.is_empty() && s.len() <= 8192)
            && self.url.len() <= 8192
            && !self
                .url
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
            && self
                .url
                .strip_prefix("https://")
                .or_else(|| self.url.strip_prefix("http://"))
                .is_some_and(|s| {
                    let host = s.split(['/', '?', '#']).next().unwrap_or("");
                    !host.is_empty() && !host.contains('@')
                })
            && self.fields.len() <= 32
            && (self.fields.is_empty() || self.expected.is_some())
            && self.fields.iter().all(|(k, v)| {
                clean_id(k)
                    && seen.insert(k)
                    && !v.is_empty()
                    && v.len() <= 8192
                    && !v.contains('\0')
            })
            && self
                .storage
                .as_ref()
                .is_none_or(|v| v.is_object() && self.cookies.is_some())
            && self
                .cookies
                .as_ref()
                .is_none_or(|v| v.len() <= 128 && self.expected.is_some())
    }
}

pub fn compact(raw: &str, limit: usize) -> (String, bool) {
    let mut out = String::new();
    let mut space = false;
    for c in raw.chars() {
        if c.is_control()
            || c.is_whitespace()
            || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        {
            space = !out.is_empty();
            continue;
        }
        if out.len() + c.len_utf8() + usize::from(space) > limit {
            while out.len() + 3 > limit {
                out.pop();
            }
            out.push('…');
            return (out, true);
        }
        if space {
            out.push(' ');
        }
        space = false;
        out.push(c);
    }
    (out, false)
}
fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.
}
pub async fn dispose(cdp: &Cdp, ctx: &str) -> Result<()> {
    timeout(
        Duration::from_secs(3),
        cdp.call(
            "",
            "Target.disposeBrowserContext",
            json!({"browserContextId":ctx}),
        ),
    )
    .await
    .map_err(|_| "CLOSED")??;
    Ok(())
}
pub struct Tab {
    pub ctx: String,
    session: String,
}
pub async fn create(cdp: &Cdp) -> Result<String> {
    let r = cdp
        .call(
            "",
            "Target.createBrowserContext",
            json!({"disposeOnDetach":true}),
        )
        .await?;
    Ok(r["browserContextId"].as_str().ok_or("CLOSED")?.to_owned())
}
pub async fn attach(cdp: &Cdp, ctx: &str) -> Result<Tab> {
    cdp.call(
        "",
        "Browser.setDownloadBehavior",
        json!({"browserContextId":ctx,"behavior":"deny"}),
    )
    .await?;
    let target = cdp
        .call(
            "",
            "Target.createTarget",
            json!({"browserContextId":ctx,"url":"about:blank","background":true}),
        )
        .await?;
    let tab = cdp
        .call(
            "",
            "Target.attachToTarget",
            json!({"targetId":target["targetId"],"flatten":true}),
        )
        .await?;
    Ok(Tab {
        ctx: ctx.to_owned(),
        session: tab["sessionId"].as_str().ok_or("FAILED")?.to_owned(),
    })
}
// The trusted controller confirms a live lease after queueing and before each
// draft edit. An expired/revoked lease cannot be used to start a new step.
async fn authorize(
    t: &Task,
    edit: bool,
    permit: &mut tokio::sync::mpsc::Receiver<()>,
) -> Result<()> {
    if t.cookies.is_some() {
        crate::reply(json!({"id":t.id,"authorize":true,"edit":edit})).map_err(|_| "CLOSED")?;
        permit.recv().await.ok_or("CANCELLED")?;
    }
    Ok(())
}
pub async fn perform(
    cdp: &Cdp,
    tab: &Tab,
    t: &Task,
    begin: Instant,
    mut permit: tokio::sync::mpsc::Receiver<()>,
) -> Result<Value> {
    authorize(t, false, &mut permit).await?;
    if let Some(c) = &t.cookies {
        if !c.is_empty() {
            cdp.call(
                "",
                "Storage.setCookies",
                json!({"browserContextId":tab.ctx,"cookies":c}),
            )
            .await?;
        }
    }
    if let Some(snapshot) = &t.storage {
        if !snapshot.as_object().is_some_and(|o| o.is_empty()) {
            let origin = t.url.split('/').take(3).collect::<Vec<_>>().join("/");
            let stub = format!("{origin}/.well-known/webpilot-local-check");
            let world = cdp.open(&tab.session, &stub, true).await?;
            if cdp
                .eval(
                    &tab.session,
                    world,
                    include_str!("restore.js"),
                    json!({"stub":stub,"snapshot":snapshot}),
                )
                .await?
                != true
            {
                return Err("UNCONFIRMED");
            }
            authorize(t, false, &mut permit).await?;
        }
    }
    let acquire = ms(begin);
    let s = &tab.session;
    let start = Instant::now();
    let world = cdp.open(s, &t.url, false).await?;
    let open = ms(start);
    let read = Instant::now();
    let v = cdp
        .eval(s, world, include_str!("read.js"), json!(t))
        .await?;
    let text = v.as_str().ok_or("UNCONFIRMED")?;
    let (text, truncated) = compact(text, t.max_bytes);
    if text.is_empty() || (truncated && t.expected.is_some()) {
        return Err("UNCONFIRMED");
    }
    let read = ms(read);
    let start = Instant::now();
    for (i, (_, value)) in t.fields.iter().enumerate() {
        authorize(t, true, &mut permit).await?;
        if cdp
            .eval(
                s,
                world,
                include_str!("focus.js"),
                json!({"job":t,"index":i}),
            )
            .await?
            != true
        {
            return Err("UNCONFIRMED");
        }
        cdp.call(s, "Input.insertText", json!({"text":value}))
            .await?;
    }
    if !t.fields.is_empty() {
        if cdp
            .eval(s, world, include_str!("check.js"), json!(t))
            .await?
            != true
        {
            return Err("UNCONFIRMED");
        }
        if t.stable_ms > 0 {
            sleep(Duration::from_millis(t.stable_ms)).await;
        }
        if cdp
            .eval(s, world, include_str!("check.js"), json!(t))
            .await?
            != true
        {
            return Err("UNCONFIRMED");
        }
    }
    let fill = ms(start);
    if cdp
        .eval(s, world, include_str!("oracle.js"), json!(t))
        .await?
        != true
    {
        return Err("UNCONFIRMED");
    }
    let mut result = json!({"text":text,"truncated":truncated,"checked":t.fields.len(),
        "acquireMs":acquire,"openMs":open,"readMs":read,"fillMs":fill});
    if t.storage.is_some() {
        let storage = cdp
            .eval(
                s,
                world,
                include_str!("capture.js"),
                json!({"url":t.url,"selector":t.selector,"expected":t.expected}),
            )
            .await?;
        if !storage.is_object() || storage.to_string().len() > 98304 {
            return Err("UNCONFIRMED");
        }
        result["storage"] = storage;
    }
    if t.cookies.is_some() {
        let mut state = cdp
            .call(
                "",
                "Storage.getCookies",
                json!({"browserContextId":tab.ctx}),
            )
            .await?;
        result["cookies"] = state["cookies"].take();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn base() -> Value {
        json!({"id":1,"account":"acct","selector":"main","url":"https://example.org/","timeoutMs":5000,"maxBytes":100,"stableMs":100})
    }
    fn valid(v: Value) -> bool {
        serde_json::from_value::<Task>(v).is_ok_and(|t| t.valid())
    }
    #[test]
    fn rejects_confused_inputs() {
        assert!(valid(base()));
        for (k, x) in [
            ("id", json!(0)),
            ("account", json!("a/b")),
            ("selector", json!(" ")),
            ("timeoutMs", json!(60001)),
            ("stableMs", json!(-1)),
            ("maxBytes", json!(4)),
            ("script", json!("x")),
            ("url", json!("javascript:void(0)")),
            ("url", json!("http://name@host/")),
            ("fields", json!([["field", "val"]])),
            ("cookies", json!([])),
        ] {
            let mut v = base();
            v[k] = x;
            assert!(!valid(v), "{k}");
        }
        let mut v = base();
        v["expected"] = json!("Form");
        for f in [
            json!([["a", "v"], ["a", "x"]]),
            json!([["", "y"]]),
            json!([["a", ""]]),
        ] {
            v["fields"] = f;
            assert!(!valid(v.clone()));
        }
    }
    #[test]
    fn utf8_budget_and_controls() {
        let s = " \nabc\u{202e}  hi 🪷🔥 🪷🔥 something";
        for limit in 16..200 {
            let (out, truncated) = compact(s, limit);
            assert!(out.len() <= limit);
            assert_eq!(out.ends_with('…'), truncated);
        }
        assert_eq!(compact(s, 100).0, "abc hi 🪷🔥 🪷🔥 something");
    }
}
