//! What the window knows about the office. Fed by Eris, read by the screen.

use serde_json::Value;

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Field {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Item {
    pub id: String,
    pub role: String,
    /// The agent that sent this message, if it was not the owner.
    pub from: Option<String>,
    pub text: String,
    pub state: String,
    pub output: String,
    pub fields: Vec<Field>,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Question {
    pub question: String,
    pub options: Vec<(String, String)>,
    pub multi: bool,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Card {
    pub id: String,
    pub title: String,
    pub reason: String,
    pub fields: Vec<Field>,
    /// Empty for an approval.
    pub questions: Vec<Question>,
    pub is_question: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mood {
    Ready,
    Working,
    Waiting,
}

#[derive(Clone, Default)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub job: String,
    pub items: Vec<Item>,
    pub partial: String,
    pub running: bool,
    pub background: u64,
    pub pending: Vec<Card>,
}

/// What the network side must do after an event.
#[derive(PartialEq, Debug)]
pub enum After {
    Nothing,
    ReloadChat(String),
    ReloadAll,
    /// A new message travelled from one agent (by name) to another (by id).
    Travel(String, String),
}

fn s(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}

fn list<T>(v: &Value, f: impl Fn(&Value) -> T) -> Vec<T> {
    v.as_array().map(|a| a.iter().map(f).collect()).unwrap_or_default()
}

fn fields(v: &Value) -> Vec<Field> {
    list(&v["fields"], |f| Field { label: s(f, "label"), value: s(f, "value") })
}

/// Splits `[Message from agent "name"]` from the message itself.
fn sender(text: &str) -> Option<(String, String)> {
    let (name, rest) = text.strip_prefix("[Message from agent \"")?.split_once("\"]\n")?;
    Some((name.to_owned(), rest.to_owned()))
}

fn item(v: &Value) -> Item {
    let role = s(v, "role");
    let text = if role == "tool" { s(v, "title") } else { s(v, "text") };
    let (from, text) = match sender(&text) {
        Some((name, rest)) if role == "user" => (Some(name), rest),
        _ => (None, text),
    };
    Item { id: s(v, "id"), role, from, text, state: s(v, "state"), output: s(v, "output"), fields: fields(v) }
}

fn card(v: &Value) -> Card {
    Card {
        id: s(v, "requestId"),
        title: s(v, "title"),
        reason: s(v, "reason"),
        fields: fields(v),
        is_question: v["kind"] == "question",
        questions: list(&v["questions"], |q| Question {
            question: s(q, "question"),
            multi: q["multiSelect"] == true,
            options: list(&q["options"], |o| (s(o, "label"), s(o, "description"))),
        }),
    }
}

impl Agent {
    pub fn new(v: &Value) -> Self {
        Agent { id: s(v, "id"), name: s(v, "name"), job: s(v, "job"), ..Default::default() }
    }

    pub fn load(&mut self, v: &Value) {
        self.items = list(&v["items"], item);
        self.partial = s(v, "partial");
        self.running = v["running"] == true;
        self.background = v["background"].as_u64().unwrap_or(0);
        self.pending = list(&v["pending"], card);
    }

    pub fn mood(&self) -> Mood {
        if !self.pending.is_empty() {
            Mood::Waiting
        } else if self.running || self.background > 0 {
            Mood::Working
        } else {
            Mood::Ready
        }
    }

    /// The newest thing worth showing on the table.
    pub fn latest(&self) -> String {
        if let Some(c) = self.pending.first() {
            return if c.is_question { c.questions.first().map(|q| q.question.clone()).unwrap_or_default() } else { format!("Allow this? {}", c.title) };
        }
        let text = if self.partial.trim().is_empty() { self.items.last().map(|i| i.text.as_str()).unwrap_or_default() } else { &self.partial };
        let line = text.lines().rev().find(|l| l.chars().any(char::is_alphanumeric)).unwrap_or_default();
        line.chars().filter(|c| !matches!(c, '*' | '`' | '#' | '|')).collect::<String>().trim().to_owned()
    }

    fn apply(&mut self, e: &Value) -> After {
        match e["type"].as_str().unwrap_or_default() {
            "item" => {
                let new = item(&e["item"]);
                if new.role == "claude" {
                    self.partial.clear();
                }
                if let Some(old) = self.items.iter_mut().find(|i| i.id == new.id) {
                    *old = new;
                } else {
                    let from = new.from.clone();
                    self.items.push(new);
                    if let Some(from) = from {
                        return After::Travel(from, self.id.clone());
                    }
                }
            }
            "delta" => {
                // Eris counts in UTF-16, as JavaScript does.
                let start = e["start"].as_u64().unwrap_or(0) as usize;
                let have: Vec<u16> = self.partial.encode_utf16().collect();
                if start > have.len() {
                    return After::ReloadChat(self.id.clone());
                }
                self.partial = String::from_utf16_lossy(&have[..start]) + e["text"].as_str().unwrap_or_default();
            }
            "pending" => {
                let new = card(&e["card"]);
                if !self.pending.iter().any(|c| c.id == new.id) {
                    self.pending.push(new);
                }
            }
            "settled" => self.pending.retain(|c| e["requestId"] != c.id.as_str()),
            "background" => self.background = e["count"].as_u64().unwrap_or(0),
            "running" => self.running = e["running"] == true,
            _ => {}
        }
        After::Nothing
    }
}

pub fn apply(agents: &mut [Agent], e: &Value) -> After {
    if matches!(e["type"].as_str(), Some("hello" | "agents")) {
        return After::ReloadAll;
    }
    match agents.iter_mut().find(|a| e["chat"] == a.id.as_str()) {
        Some(a) => a.apply(e),
        None => After::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn office() -> Vec<Agent> {
        vec![Agent::new(&json!({"id": "1", "name": "render"})), Agent::new(&json!({"id": "2", "name": "review"}))]
    }

    #[test]
    fn live_text_joins_by_utf16_and_asks_again_after_a_gap() {
        let mut a = office();
        let d = |start: usize, text: &str| json!({"type": "delta", "chat": "1", "start": start, "text": text});
        assert_eq!(apply(&mut a, &d(0, "hi 😀")), After::Nothing);
        apply(&mut a, &d(5, "!"));
        assert_eq!(a[0].partial, "hi 😀!");
        apply(&mut a, &d(5, "!")); // repeated
        assert_eq!(a[0].partial, "hi 😀!");
        assert_eq!(apply(&mut a, &d(50, "x")), After::ReloadChat("1".into()));
        apply(&mut a, &json!({"type": "item", "chat": "1", "item": {"id": "m", "role": "claude", "text": "**Done**\n\n---"}}));
        assert_eq!((a[0].partial.as_str(), a[0].latest().as_str()), ("", "Done"));
    }

    #[test]
    fn a_message_between_agents_travels_once() {
        let mut a = office();
        let e = json!({"type": "item", "chat": "2", "item": {"id": "m", "role": "user", "text": "[Message from agent \"render\"]\ncheck\nthis"}});
        assert_eq!(apply(&mut a, &e), After::Travel("render".into(), "2".into()));
        assert_eq!(apply(&mut a, &e), After::Nothing);
        assert_eq!((a[1].items[0].from.as_deref(), a[1].items[0].text.as_str()), (Some("render"), "check\nthis"));
    }

    #[test]
    fn waiting_comes_before_working_until_it_is_settled() {
        let mut a = office();
        apply(&mut a, &json!({"type": "running", "chat": "1", "running": true}));
        assert_eq!(a[0].mood(), Mood::Working);
        let p = json!({"type": "pending", "chat": "1", "card": {"requestId": "r", "kind": "approval", "title": "Run a command", "fields": [{"label": "command", "value": "del x"}]}});
        apply(&mut a, &p);
        apply(&mut a, &p);
        assert_eq!((a[0].mood(), a[0].pending.len(), a[0].latest().as_str()), (Mood::Waiting, 1, "Allow this? Run a command"));
        apply(&mut a, &json!({"type": "settled", "chat": "1", "requestId": "r"}));
        apply(&mut a, &json!({"type": "running", "chat": "1", "running": false}));
        assert_eq!(a[0].mood(), Mood::Ready);
        assert_eq!(apply(&mut a, &json!({"type": "running", "chat": "9", "running": true})), After::Nothing);
    }
}
