//! Talks to Eris on this PC: one stream of events in, short requests out.

use crate::state::{After, Agent, apply};
use eframe::egui::Context;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One limit of the Claude plan.
pub struct Limit {
    pub name: String,
    pub percent: f32,
    /// When it starts again: milliseconds since 1970, and as words like "Sat 2:00 PM".
    pub resets: Option<u64>,
    pub clock: String,
}

/// What used a limit: its name, how it is split, and each share in percent.
pub struct Part {
    pub limit: String,
    pub title: String,
    pub rows: Vec<(String, f32)>,
}

#[derive(Default)]
pub struct Shared {
    pub agents: Vec<Agent>,
    /// Saved chats (id, title), for giving an old chat a table.
    pub chats: Vec<(String, String)>,
    pub online: bool,
    pub problem: String,
    /// Messages on their way: from (name), to (id), when they left.
    pub travel: Vec<(String, String, Instant)>,
    pub limits: Vec<Limit>,
    pub usage_problem: String,
    pub usage_asked: Option<Instant>,
    pub parts: Vec<Part>,
    pub parts_problem: String,
    pub parts_asked: Option<Instant>,
}

#[derive(Clone)]
pub struct Eris {
    shared: Arc<Mutex<Shared>>,
    ctx: Context,
    http: ureq::Agent,
}

// The number, not "localhost": Windows tries another address for that name first and waits on it.
fn base() -> String {
    format!("http://127.0.0.1:{}", std::env::var("ERIS_PORT").unwrap_or_else(|_| "4777".into()))
}

fn key() -> Result<String, String> {
    let dir = std::env::var_os("ERIS_DIR").map(PathBuf::from).or_else(|| Some(PathBuf::from(std::env::var_os("USERPROFILE")?).join(".eris")));
    dir.and_then(|d| std::fs::read_to_string(d.join("office-key")).ok())
        .ok_or_else(|| "Eris has no office key yet. Start Eris, or restart it once if it is running an older version.".into())
}

const AWAY: &str = "Can't reach Eris. Start it from its icon on the desktop.";

impl Eris {
    pub fn start(ctx: Context) -> Self {
        let http = ureq::Agent::new_with_config(ureq::Agent::config_builder().http_status_as_error(false).proxy(None).build());
        let eris = Eris { shared: Default::default(), ctx, http };
        let me = eris.clone();
        std::thread::spawn(move || {
            loop {
                let error = me.listen().err().unwrap_or_else(|| AWAY.into());
                let mut s = me.lock();
                s.online = false;
                s.problem = error;
                drop(s);
                me.ctx.request_repaint();
                std::thread::sleep(Duration::from_secs(2));
            }
        });
        eris
    }

    pub fn lock(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Shows a problem to the owner, from any thread.
    pub fn problem(&self, text: String) {
        self.lock().problem = text;
        self.ctx.request_repaint();
    }

    fn call(&self, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let url = base() + path;
        let cookie = format!("eris={}", key()?);
        let limit = Some(Duration::from_secs(60));
        let reply = match body {
            Some(b) => self.http.post(url).header("cookie", cookie).header("origin", base()).config().timeout_global(limit).build().send(b.to_string()),
            None => self.http.get(url).header("cookie", cookie).config().timeout_global(limit).build().call(),
        };
        let mut reply = reply.map_err(|_| AWAY.to_string())?;
        // A long conversation can be larger than the library's usual limit.
        let text = reply.body_mut().with_config().limit(200_000_000).read_to_string().map_err(|e| e.to_string())?;
        let value: Value = serde_json::from_str(&text).unwrap_or_default();
        if reply.status().is_success() {
            return Ok(value);
        }
        Err(match reply.status().as_u16() {
            404 => "Eris is running an older version. Restart it once.".into(),
            _ => value["error"].as_str().unwrap_or("Eris could not do that.").to_owned(),
        })
    }

    fn load_chat(&self, id: &str) -> Result<(), String> {
        let view = self.call(&format!("/api/chat?id={id}"), None)?;
        if let Some(a) = self.lock().agents.iter_mut().find(|a| a.id == id) {
            a.load(&view);
        }
        self.ctx.request_repaint();
        Ok(())
    }

    fn load_all(&self) -> Result<(), String> {
        let list = self.call("/api/agents", None)?;
        let mut fresh = Vec::new();
        {
            let mut s = self.lock();
            let old = std::mem::take(&mut s.agents);
            for v in list.as_array().into_iter().flatten() {
                let new = Agent::new(v);
                let known = old.iter().find(|a| a.id == new.id).cloned();
                s.agents.push(known.map_or_else(|| new.clone(), |a| Agent { job: new.job.clone(), ..a }));
                fresh.push(new.id);
            }
        }
        fresh.iter().try_for_each(|id| self.load_chat(id))
    }

    fn listen(&self) -> Result<(), String> {
        let reply = self
            .http
            .get(base() + "/api/events")
            .header("cookie", format!("eris={}", key()?))
            .config()
            .timeout_connect(Some(Duration::from_secs(5)))
            .build()
            .call()
            .map_err(|_| AWAY.to_string())?;
        if !reply.status().is_success() {
            return Err("Eris did not accept this window. Restart Eris once.".into());
        }
        for line in BufReader::new(reply.into_body().into_reader()).lines() {
            let line = line.map_err(|_| AWAY.to_string())?;
            let Some(data) = line.strip_prefix("data: ") else { continue };
            let Ok(event) = serde_json::from_str::<Value>(data) else { continue };
            let after = apply(&mut self.lock().agents, &event);
            match after {
                After::Nothing => {}
                After::ReloadChat(id) => self.load_chat(&id)?,
                After::ReloadAll => {
                    self.load_all()?;
                    let mut s = self.lock();
                    if !s.online {
                        s.online = true;
                        s.problem.clear();
                    }
                }
                After::Travel(from, to) => self.lock().travel.push((from, to, Instant::now())),
            }
            if event["type"] != "beat" {
                self.ctx.request_repaint();
            }
        }
        Err(AWAY.into())
    }

    /// Runs one request away from the screen. `done` gets the answer, a problem is shown to the owner.
    fn post(&self, path: &'static str, body: Value, done: impl FnOnce(&Self, Result<(), String>) + Send + 'static) {
        let me = self.clone();
        std::thread::spawn(move || {
            let result = me.call(path, Some(&body)).map(|_| ());
            me.lock().problem = result.as_ref().err().cloned().unwrap_or_default();
            done(&me, result);
            me.ctx.request_repaint();
        });
    }

    pub fn send(&self, id: &str, text: String, failed: impl FnOnce() + Send + 'static) {
        let body = json!({"id": id, "messageId": uuid::Uuid::new_v4().to_string(), "text": text});
        self.post("/api/send", body, |_, r| if r.is_err() { failed() });
    }

    pub fn stop(&self, id: &str) {
        self.post("/api/stop", json!({"id": id}), |_, _| {});
    }

    pub fn answer(&self, id: &str, request: &str, allow: bool, answers: Value) {
        let chat = id.to_owned();
        self.post("/api/answer", json!({"id": id, "requestId": request, "allow": allow, "answers": answers}), move |me, r| {
            if r.is_err() {
                let _ = me.load_chat(&chat);
            }
        });
    }

    pub fn add(&self, name: &str, job: &str, chat: Option<&str>, done: impl FnOnce(bool) + Send + 'static) {
        self.post("/api/agents", json!({"name": name, "job": job, "chat": chat}), |_, r| done(r.is_ok()));
    }

    pub fn set_job(&self, id: &str, job: &str, done: impl FnOnce(bool) + Send + 'static) {
        self.post("/api/agents/job", json!({"id": id, "job": job}), |_, r| done(r.is_ok()));
    }

    pub fn remove(&self, id: &str) {
        self.post("/api/agents/remove", json!({"id": id}), |_, _| {});
    }

    pub fn load_usage(&self) {
        let me = self.clone();
        std::thread::spawn(move || {
            let result = me.call("/api/usage", None);
            let mut s = me.lock();
            s.usage_problem = result.as_ref().err().cloned().unwrap_or_default();
            if let Ok(v) = result {
                let text = |l: &Value, k: &str| l[k].as_str().unwrap_or_default().to_owned();
                s.limits = v.as_array().into_iter().flatten().map(|l| Limit { name: text(l, "name"), percent: l["percent"].as_f64().unwrap_or(0.0) as f32, resets: l["resets"].as_u64(), clock: text(l, "clock") }).collect();
            }
            drop(s);
            me.ctx.request_repaint();
        });
    }

    pub fn load_parts(&self) {
        let me = self.clone();
        std::thread::spawn(move || {
            let result = me.call("/api/usage/parts", None);
            let mut s = me.lock();
            s.parts_problem = result.as_ref().err().cloned().unwrap_or_default();
            if let Ok(v) = result {
                let text = |l: &Value, k: &str| l[k].as_str().unwrap_or_default().to_owned();
                let rows = |p: &Value| p["rows"].as_array().into_iter().flatten().map(|r| (text(r, "name"), r["percent"].as_f64().unwrap_or(0.0) as f32)).collect();
                s.parts = v.as_array().into_iter().flatten().map(|p| Part { limit: text(p, "limit"), title: text(p, "title"), rows: rows(p) }).collect();
            }
            drop(s);
            me.ctx.request_repaint();
        });
    }

    pub fn load_chats(&self) {
        let me = self.clone();
        std::thread::spawn(move || {
            if let Ok(v) = me.call("/api/chats", None) {
                let text = |c: &Value, k: &str| c[k].as_str().unwrap_or_default().to_owned();
                me.lock().chats = v.as_array().into_iter().flatten().map(|c| (text(c, "id"), text(c, "title"))).collect();
                me.ctx.request_repaint();
            }
        });
    }
}
