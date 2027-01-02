#![windows_subsystem = "windows"]

mod cat;
mod net;
mod preview;
mod state;

use cat::*;
use eframe::egui::{self, Align, Align2, Button, Color32, FontFamily, FontId, Frame, Key, Layout, Margin, Modifiers, Panel, Rect, RichText, ScrollArea, Sense, Stroke, TextEdit, TextWrapMode, Ui, Vec2, pos2, vec2};
use egui_commonmark::{CommonMarkCache, CommonMarkViewer};
use net::{Eris, Shared};
use preview::{Kind, Picture, Preview};
use serde_json::{Map, Value};
use state::{Agent, Card, Field, Item, Mood};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SHOWN: usize = 150; // newest items drawn in Focus, so a very long chat stays quick
const FLIGHT: f32 = 1.4;

#[derive(PartialEq)]
enum Page {
    Home,
    Focus,
}

#[derive(Default)]
struct NewAgent {
    name: String,
    job: String,
    chat: Option<(String, String)>,
}

/// The owner's progress on the card that is waiting for them.
#[derive(Default)]
struct Turn {
    id: String,
    since: Option<Instant>,
    read: bool,
    picked: Vec<Vec<bool>>,
    other: Vec<String>,
}

struct Office {
    eris: Eris,
    page: Page,
    focus: String,
    drafts: Arc<Mutex<HashMap<String, String>>>,
    adding: Arc<Mutex<Option<NewAgent>>>,
    removing: bool,
    /// The agent whose job is being changed: id, name and the new job.
    editing: Arc<Mutex<Option<(String, String, String)>>>,
    turn: Turn,
    markdown: CommonMarkCache,
    /// Focus shows the preview instead of the conversation.
    previewing: bool,
    preview: Preview,
}

fn bold(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name("bold".into()))
}

fn setup(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    let windows = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
    let mut load = |name: &str, file: &str| {
        let Ok(bytes) = std::fs::read(format!("{windows}\\Fonts\\{file}")) else { return false };
        fonts.font_data.insert(name.into(), Arc::new(egui::FontData::from_owned(bytes)));
        true
    };
    let (regular, semibold, symbols) = (load("segoe", "segoeui.ttf"), load("segoe-bold", "seguisb.ttf"), load("symbols", "seguisym.ttf"));
    if symbols {
        // Last in line, for signs the other fonts lack.
        fonts.families.values_mut().for_each(|f| f.push("symbols".into()));
    }
    let normal = fonts.families.entry(FontFamily::Proportional).or_default();
    if regular {
        normal.insert(0, "segoe".into());
    }
    let mut strong = normal.clone();
    if semibold {
        strong.insert(0, "segoe-bold".into());
    }
    fonts.families.insert(FontFamily::Name("bold".into()), strong);
    ctx.set_fonts(fonts);
    ctx.set_theme(egui::Theme::Dark);
    ctx.all_styles_mut(|s| {
        use egui::TextStyle::*;
        s.text_styles = [(Small, 13.0), (Body, 16.0), (Button, 16.0), (Heading, 22.0)].map(|(k, n)| (k, FontId::proportional(n))).into();
        s.text_styles.insert(Monospace, FontId::monospace(14.0));
        s.spacing.button_padding = vec2(14.0, 8.0);
        s.spacing.item_spacing = vec2(10.0, 8.0);
        let v = &mut s.visuals;
        v.panel_fill = INK;
        v.window_fill = PANEL;
        v.window_stroke = Stroke::new(1.0, LINE);
        v.extreme_bg_color = INK;
        v.faint_bg_color = PANEL;
        v.hyperlink_color = VIOLET;
        v.selection.bg_fill = Color32::from_rgb(88, 66, 150);
        v.selection.stroke = Stroke::new(1.0, TEXT);
        for (w, fill, line) in [(&mut v.widgets.noninteractive, PANEL, LINE), (&mut v.widgets.inactive, RAISED, LINE), (&mut v.widgets.hovered, LINE, VIOLET), (&mut v.widgets.active, LINE, TEXT), (&mut v.widgets.open, RAISED, VIOLET)] {
            w.bg_fill = fill;
            w.weak_bg_fill = fill;
            w.bg_stroke = Stroke::new(1.0, line);
            w.fg_stroke = Stroke::new(1.5, TEXT);
            w.corner_radius = 12.into();
        }
    });
}

fn mood_word(m: Mood) -> &'static str {
    match m {
        Mood::Ready => "Ready",
        Mood::Working => "Working",
        Mood::Waiting => "Needs you",
    }
}

/// Violet with dark text: the one main action in a place.
fn main_button(text: &str) -> Button<'_> {
    Button::new(RichText::new(text).color(INK).font(bold(16.0))).fill(VIOLET)
}

fn dialog() -> Frame {
    Frame::new().fill(PANEL).stroke(Stroke::new(1.0, DIM)).corner_radius(18).inner_margin(24)
}

fn field_list(ui: &mut Ui, fields: &[Field]) {
    for f in fields {
        ui.label(RichText::new(&f.label).color(SOFT).small());
        ui.add(egui::Label::new(RichText::new(&f.value).monospace()).wrap());
    }
}

impl Office {
    fn home(&mut self, ui: &mut Ui, s: &mut Shared) {
        if s.agents.is_empty() {
            ui.vertical_centered(|ui| {
                ui.add_space(ui.available_height() * 0.28);
                let (r, _) = ui.allocate_exact_size(vec2(220.0, 130.0), Sense::hover());
                desk(ui.painter(), Rect::from_min_max(pos2(r.left(), r.bottom() - 44.0), r.max), Mood::Ready, false, 0.0);
                ui.add_space(12.0);
                ui.label(RichText::new(if s.online { "Your office is empty" } else { "Waiting for Eris" }).font(bold(22.0)));
                if s.online {
                    ui.label(RichText::new("Add an agent, and it gets its own table here.").color(SOFT));
                    if ui.add(main_button("Add agent")).clicked() {
                        self.open_add();
                    }
                }
            });
            return;
        }
        let time = ui.input(|i| i.time);
        let mut seats = HashMap::new();
        ScrollArea::vertical().auto_shrink(false).show(ui, |ui| {
            let gap = 26.0;
            let columns = ((ui.available_width() + gap) / (270.0 + gap)).floor().clamp(1.0, 4.0);
            let size = vec2((ui.available_width() - gap * (columns - 1.0)) / columns, 232.0);
            ui.spacing_mut().item_spacing = Vec2::splat(gap);
            for row in s.agents.chunks(columns as usize) {
                ui.horizontal(|ui| {
                    for a in row {
                        let seat = self.seat(ui, a, size, time);
                        seats.insert(a.id.clone(), seat);
                    }
                });
            }
        });
        s.travel.retain(|(_, _, at)| at.elapsed().as_secs_f32() < FLIGHT);
        for (from, to, at) in &s.travel {
            let from = s.agents.iter().find(|a| a.name == *from).and_then(|a| seats.get(&a.id));
            if let (Some(a), Some(b)) = (from, seats.get(to)) {
                letter(ui.painter(), *a, *b, at.elapsed().as_secs_f32() / FLIGHT);
                ui.ctx().request_repaint();
            }
        }
    }

    fn seat(&mut self, ui: &mut Ui, a: &Agent, size: Vec2, time: f64) -> egui::Pos2 {
        let (r, response) = ui.allocate_exact_size(size, Sense::click());
        let mood = a.mood();
        let p = ui.painter();
        p.text(r.center_top() + vec2(0.0, 2.0), Align2::CENTER_TOP, &a.name, bold(19.0), TEXT);
        let table = Rect::from_min_max(pos2(r.left() + 4.0, r.top() + 118.0), r.max - vec2(4.0, 4.0));
        desk(p, table, mood, response.hovered(), time);
        if response.has_focus() {
            p.rect_stroke(r, 16.0, Stroke::new(2.0, TEXT), egui::StrokeKind::Inside);
        }
        let inner = table.shrink2(vec2(16.0, 0.0));
        p.text(pos2(inner.left(), table.top() + 30.0), Align2::LEFT_CENTER, mood_word(mood), bold(14.0), if mood == Mood::Ready { SOFT } else { VIOLET });
        let latest = a.latest();
        let text = if latest.is_empty() { if a.job.is_empty() { "No messages yet" } else { &a.job } } else { &latest };
        let mut job = egui::text::LayoutJob::simple(text.to_owned(), FontId::proportional(15.0), TEXT, inner.width());
        job.wrap.max_rows = 2;
        let galley = ui.fonts_mut(|f| f.layout_job(job));
        p.galley(pos2(inner.left(), table.top() + 46.0), galley, TEXT);
        if mood != Mood::Ready {
            ui.ctx().request_repaint_after(Duration::from_millis(80));
        }
        response.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, format!("{}, {}. {latest}", a.name, mood_word(mood))));
        if response.on_hover_cursor(egui::CursorIcon::PointingHand).clicked() {
            self.focus = a.id.clone();
            self.page = Page::Focus;
        }
        table.center_top() - vec2(0.0, 30.0)
    }

    fn focus(&mut self, ui: &mut Ui, s: &mut Shared) {
        if !s.agents.iter().any(|a| a.id == self.focus) {
            self.focus = s.agents.first().map(|a| a.id.clone()).unwrap_or_default();
        }
        ui.horizontal_wrapped(|ui| {
            for a in &s.agents {
                let mark = match a.mood() {
                    Mood::Ready => "",
                    Mood::Working => "  …",
                    Mood::Waiting => "  !",
                };
                if ui.selectable_label(a.id == self.focus, format!("{}{mark}", a.name)).clicked() {
                    self.focus = a.id.clone();
                }
            }
        });
        let Some(a) = s.agents.iter().find(|a| a.id == self.focus) else {
            ui.label("Add an agent first, then open it here.");
            return;
        };
        let mood = a.mood();
        Panel::bottom(("dock", a.pending.first().map(|c| &c.id))).frame(Frame::new().inner_margin(Margin { top: 10, ..Margin::ZERO })).resizable(false).show_separator_line(false).show(ui, |ui| match a.pending.first() {
            Some(card) => self.card(ui, &a.id, card),
            None => self.composer(ui, a, s.online),
        });
        ui.horizontal(|ui| {
            ui.label(RichText::new(&a.name).font(bold(24.0)));
            ui.label(RichText::new(mood_word(mood)).color(if mood == Mood::Ready { SOFT } else { VIOLET }));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if (a.running || a.background > 0) && ui.button("Stop").clicked() {
                    self.eris.stop(&a.id);
                }
                if ui.add_enabled(s.online, Button::new(if a.job.is_empty() { "Add a job" } else { "Edit job" })).clicked() {
                    s.problem.clear();
                    *self.editing.lock().unwrap() = Some((a.id.clone(), a.name.clone(), a.job.clone()));
                }
            });
        });
        if !a.job.is_empty() {
            ui.add(egui::Label::new(RichText::new(&a.job).color(SOFT)).truncate());
        }
        ui.horizontal(|ui| {
            ui.selectable_value(&mut self.previewing, false, "Chat");
            ui.selectable_value(&mut self.previewing, true, "Preview");
        });
        ui.add_space(4.0);
        if a.running {
            ui.ctx().request_repaint_after(Duration::from_millis(250));
        }
        if self.previewing {
            return self.preview(ui, a);
        }
        ScrollArea::vertical().id_salt(&a.id).auto_shrink(false).stick_to_bottom(true).show(ui, |ui| {
            let hidden = a.items.len().saturating_sub(SHOWN);
            if hidden > 0 {
                ui.label(RichText::new(format!("{hidden} older entries are not shown here. Your phone shows them all.")).color(SOFT).small());
            }
            for i in &a.items[hidden..] {
                ui.push_id(&i.id, |ui| self.item(ui, i));
            }
            if !a.partial.is_empty() {
                ui.push_id("partial", |ui| CommonMarkViewer::new().show(ui, &mut self.markdown, &a.partial));
            } else if mood == Mood::Working {
                ui.label(RichText::new("Working…").color(VIOLET));
            }
            ui.add_space(8.0);
        });
    }

    /// What this agent is working on: the request, the step it is at, and the newest file.
    fn preview(&mut self, ui: &mut Ui, a: &Agent) {
        self.preview.refresh(a);
        ui.ctx().request_repaint_after(Duration::from_secs(2));
        let part = |ui: &mut Ui, title: &str, text: &str| {
            ui.label(RichText::new(title).color(VIOLET).font(bold(14.0)));
            let mut job = egui::text::LayoutJob::simple(text.to_owned(), FontId::proportional(16.0), TEXT, ui.available_width());
            job.wrap.max_rows = 3;
            ui.add(egui::Label::new(job).show_tooltip_when_elided(false));
            ui.add_space(4.0);
        };
        ScrollArea::vertical().id_salt(("preview", &a.id)).auto_shrink(false).show(ui, |ui| {
            if let Some(i) = a.items.iter().rev().find(|i| i.role == "user") {
                let words: Vec<&str> = i.text.lines().filter(|l| !l.starts_with("[Picture from my phone:")).collect();
                part(ui, &i.from.as_ref().map_or("You asked".to_owned(), |f| format!("{f} asked")), &words.join("\n"));
            }
            let step = a.items.iter().rev().find(|i| i.role == "tool" && i.state == "running").map(|i| i.text.clone());
            let (title, text) = match a.mood() {
                Mood::Ready => ("Last answer", a.items.iter().rev().find(|i| i.role == "claude").map(|i| i.text.replace(['*', '`', '#'], "")).unwrap_or_default()),
                Mood::Working => ("Working on", step.unwrap_or_else(|| a.latest())),
                Mood::Waiting => ("Needs you", a.latest()),
            };
            part(ui, title, if text.is_empty() { "Nothing yet" } else { &text });
            let Some(file) = self.preview.current() else {
                ui.label(RichText::new("Pictures, videos and files this agent works on will show here.").color(SOFT));
                return;
            };
            let name = |p: &std::path::Path| p.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let kind = preview::kind(&file.0);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(name(&file.0)).font(bold(18.0))).on_hover_text(file.0.to_string_lossy());
                let open = match kind {
                    Kind::Picture => "Open",
                    Kind::Video | Kind::Sound => "Play",
                    Kind::Other => "",
                };
                if !open.is_empty() && ui.add(main_button(open)).clicked() {
                    preview::open(&file.0);
                }
                if ui.button("Show in folder").clicked() {
                    preview::show_in_folder(&file.0);
                }
            });
            if matches!(kind, Kind::Picture | Kind::Video) {
                match self.preview.picture(&file, ui.ctx()) {
                    Picture::Ready(t) => {
                        let image = egui::Image::from_texture(&t).max_size(vec2(ui.available_width(), 420.0)).corner_radius(12).alt_text(name(&file.0));
                        ui.add(image);
                    }
                    Picture::Loading => drop(ui.label(RichText::new("Loading the picture…").color(SOFT))),
                    Picture::Failed => drop(ui.label(RichText::new("No picture of this file yet. It may still be rendering.").color(SOFT))),
                }
            }
            if self.preview.files.len() > 1 {
                ui.add_space(6.0);
                ui.label(RichText::new("Files in this chat, newest first").color(VIOLET).font(bold(14.0)));
                let mut pick = None;
                for (n, f) in self.preview.files.iter().enumerate() {
                    if ui.selectable_label(f.0 == file.0, name(&f.0)).on_hover_text(f.0.to_string_lossy()).clicked() {
                        pick = Some((n > 0).then(|| f.0.clone()));
                    }
                }
                if let Some(p) = pick {
                    self.preview.picked = p;
                }
            }
            ui.add_space(8.0);
        });
    }

    fn item(&mut self, ui: &mut Ui, i: &Item) {
        match i.role.as_str() {
            "user" => {
                let who = i.from.as_deref().unwrap_or("You");
                let (fill, line) = if i.from.is_some() { (INK, VIOLET) } else { (RAISED, RAISED) };
                Frame::new().fill(fill).stroke(Stroke::new(1.0, line)).corner_radius(14).inner_margin(Margin::symmetric(14, 10)).show(ui, |ui| {
                    ui.label(RichText::new(who).color(VIOLET).font(bold(14.0)));
                    ui.add(egui::Label::new(&i.text).wrap());
                });
            }
            "claude" => {
                CommonMarkViewer::new().show(ui, &mut self.markdown, &i.text);
            }
            "tool" => {
                let state = match i.state.as_str() {
                    "done" => "",
                    "running" => " (running)",
                    "waiting" => " (needs you)",
                    "failed" => " (failed)",
                    _ => " (stopped)",
                };
                let title: String = i.text.lines().next().unwrap_or_default().chars().take(110).collect();
                egui::CollapsingHeader::new(RichText::new(format!("{title}{state}")).color(SOFT).size(14.0)).id_salt("tool").show(ui, |ui| {
                    field_list(ui, &i.fields);
                    if !i.output.is_empty() {
                        field_list(ui, &[Field { label: "Result".into(), value: i.output.clone() }]);
                    }
                });
            }
            "error" => {
                ui.add(egui::Label::new(RichText::new(format!("Problem: {}", i.text)).color(TEXT).font(bold(15.0))).wrap());
            }
            _ => {
                ui.add(egui::Label::new(RichText::new(&i.text).color(SOFT).italics()).wrap());
            }
        }
    }

    fn composer(&mut self, ui: &mut Ui, a: &Agent, online: bool) {
        let mut drafts = self.drafts.lock().unwrap();
        let draft = drafts.entry(a.id.clone()).or_default();
        let id = egui::Id::unique("message");
        // Enter sends, Shift+Enter starts a new line.
        let enter = ui.memory(|m| m.has_focus(id)) && ui.input_mut(|i| !i.modifiers.shift && i.consume_key(Modifiers::NONE, Key::Enter));
        let mut send = enter;
        Frame::new().fill(PANEL).stroke(Stroke::new(1.0, LINE)).corner_radius(16).inner_margin(10).show(ui, |ui| {
            ui.horizontal(|ui| {
                let width = ui.available_width() - 90.0;
                ScrollArea::vertical().max_height(160.0).max_width(width).show(ui, |ui| {
                    let hint = format!("Message {}", a.name);
                    ui.add(TextEdit::multiline(draft).id(id).hint_text(hint).desired_rows(1).desired_width(width).frame(Frame::NONE));
                });
                send |= ui.add_enabled(online && !draft.trim().is_empty(), main_button("Send")).clicked();
            });
        });
        if send && online && !draft.trim().is_empty() {
            let text = std::mem::take(draft).trim().to_owned();
            let (all, chat, back) = (self.drafts.clone(), a.id.clone(), text.clone());
            self.eris.send(&a.id, text, move || {
                // Not sent: give the words back, in front of anything typed since.
                let mut all = all.lock().unwrap();
                let now = all.entry(chat).or_default();
                *now = if now.is_empty() { back } else { format!("{back}\n{now}") };
            });
        }
    }

    fn card(&mut self, ui: &mut Ui, chat: &str, card: &Card) {
        if self.turn.id != card.id {
            self.turn = Turn {
                id: card.id.clone(),
                since: Some(Instant::now()),
                read: false,
                picked: card.questions.iter().map(|q| vec![false; q.options.len()]).collect(),
                other: vec![String::new(); card.questions.len()],
            };
        }
        let turn = &mut self.turn;
        let half = ui.ctx().content_rect().height() * 0.45;
        Frame::new().fill(PANEL).stroke(Stroke::new(2.0, VIOLET)).corner_radius(16).inner_margin(16).show(ui, |ui| {
            ui.set_width(ui.available_width());
            let title = if card.is_question { "A question for you".to_owned() } else { format!("Allow this? {}", card.title) };
            ui.label(RichText::new(title).font(bold(19.0)));
            let out = ScrollArea::vertical().id_salt(&card.id).max_height(half).show(ui, |ui| {
                ui.set_width(ui.available_width());
                if !card.reason.is_empty() {
                    ui.add(egui::Label::new(&card.reason).wrap());
                }
                field_list(ui, &card.fields);
                for (n, q) in card.questions.iter().enumerate() {
                    ui.add_space(6.0);
                    ui.label(RichText::new(&q.question).font(bold(16.0)));
                    for (k, (label, about)) in q.options.iter().enumerate() {
                        let on = turn.picked[n][k];
                        let clicked = if q.multi { ui.checkbox(&mut on.clone(), label).clicked() } else { ui.radio(on, label).clicked() };
                        if clicked {
                            if !q.multi {
                                turn.picked[n].fill(false);
                            }
                            turn.picked[n][k] = !on || !q.multi;
                        }
                        ui.indent((n, k), |ui| ui.add(egui::Label::new(RichText::new(about).color(SOFT).small()).wrap()));
                    }
                    ui.add(TextEdit::singleline(&mut turn.other[n]).hint_text("Or type your own answer").desired_width(f32::INFINITY));
                }
            });
            // Allow waits a moment, and until the end was on screen, so nothing is approved unseen.
            turn.read |= out.content_size.y - out.state.unclamped_offset().y - out.inner_rect.height() < 8.0;
            let waited = turn.since.is_some_and(|t| t.elapsed() > Duration::from_millis(700));
            if !waited {
                ui.ctx().request_repaint_after(Duration::from_millis(100));
            }
            let mut answers = Map::new();
            for (n, q) in card.questions.iter().enumerate() {
                let own = turn.other[n].trim();
                let mut all: Vec<&str> = q.options.iter().zip(&turn.picked[n]).filter(|(_, on)| **on && (q.multi || own.is_empty())).map(|(o, _)| o.0.as_str()).collect();
                if !own.is_empty() {
                    all.push(own);
                }
                if !all.is_empty() {
                    answers.insert(q.question.clone(), all.join(", ").into());
                }
            }
            let ready = waited && if card.is_question { answers.len() == card.questions.len() } else { turn.read };
            if !card.is_question && !turn.read {
                ui.label(RichText::new("Scroll to the end to allow this.").color(SOFT));
            }
            ui.horizontal(|ui| {
                let (no, yes) = if card.is_question { ("Skip", "Send answer") } else { ("Deny", "Allow") };
                if ui.add_enabled(waited, Button::new(no)).clicked() {
                    self.eris.answer(chat, &card.id, false, Value::Null);
                }
                if ui.add_enabled(ready, main_button(yes)).clicked() {
                    self.eris.answer(chat, &card.id, true, answers.into());
                }
            });
        });
    }

    fn open_add(&mut self) {
        *self.adding.lock().unwrap() = Some(NewAgent::default());
        self.eris.load_chats();
    }

    fn add_dialog(&mut self, ctx: &egui::Context, s: &Shared) {
        let mut slot = self.adding.lock().unwrap();
        let Some(new) = slot.as_mut() else { return };
        let mut close = false;
        let modal = egui::Modal::new(egui::Id::unique("add")).frame(dialog()).show(ctx, |ui| {
            ui.set_width(440.0);
            ui.label(RichText::new("Add agent").font(bold(22.0)));
            let name = ui.label("Name");
            ui.add(TextEdit::singleline(&mut new.name).hint_text("render").char_limit(24).desired_width(f32::INFINITY)).labelled_by(name.id);
            let job = ui.label("Job (optional)");
            ui.add(TextEdit::multiline(&mut new.job).hint_text("What this agent takes care of").char_limit(4000).desired_rows(3).desired_width(f32::INFINITY)).labelled_by(job.id);
            ui.label("Conversation");
            egui::ComboBox::from_id_salt("chat").width(440.0).wrap_mode(TextWrapMode::Truncate).selected_text(new.chat.as_ref().map_or("Start a new one", |c| &c.1)).show_ui(ui, |ui| {
                ui.selectable_value(&mut new.chat, None, "Start a new one");
                for c in s.chats.iter().filter(|c| !s.agents.iter().any(|a| a.id == c.0)) {
                    ui.selectable_value(&mut new.chat, Some(c.clone()), &c.1);
                }
            });
            if new.chat.is_some() {
                ui.label(RichText::new("Is this chat open in a terminal? Close it there first, or two Claudes will work in the same chat.").color(VIOLET));
            }
            if !s.problem.is_empty() {
                ui.label(RichText::new(&s.problem).font(bold(15.0)));
            }
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                close = ui.button("Cancel").clicked();
                if ui.add_enabled(s.online && !new.name.trim().is_empty(), main_button("Add agent")).clicked() {
                    let slot = self.adding.clone();
                    self.eris.add(&new.name, &new.job, new.chat.as_ref().map(|c| c.0.as_str()), move |ok| {
                        if ok {
                            *slot.lock().unwrap() = None;
                        }
                    });
                }
            });
        });
        if close || modal.should_close() {
            *slot = None;
        }
    }

    fn remove_dialog(&mut self, ctx: &egui::Context, s: &Shared) {
        if !self.removing {
            return;
        }
        let modal = egui::Modal::new(egui::Id::unique("remove")).frame(dialog()).show(ctx, |ui| {
            ui.set_width(440.0);
            ui.label(RichText::new("Remove agent").font(bold(22.0)));
            ui.label(RichText::new("This clears the table. The conversation stays saved, and you can give it a table again.").color(SOFT));
            ScrollArea::vertical().max_height(360.0).show(ui, |ui| {
                for a in &s.agents {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&a.name).font(bold(16.0)));
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let free = a.mood() == Mood::Ready;
                            if ui.add_enabled(free && s.online, Button::new("Remove")).clicked() {
                                self.eris.remove(&a.id);
                            }
                            if !free {
                                ui.label(RichText::new("Stop it first").color(SOFT));
                            }
                        });
                    });
                }
            });
            if !s.problem.is_empty() {
                ui.label(&s.problem);
            }
            ui.button("Done").clicked()
        });
        if modal.inner || modal.should_close() {
            self.removing = false;
        }
    }

    fn job_dialog(&mut self, ctx: &egui::Context, s: &Shared) {
        let mut slot = self.editing.lock().unwrap();
        let Some((id, name, job)) = slot.as_mut() else { return };
        let mut close = false;
        let modal = egui::Modal::new(egui::Id::unique("job")).frame(dialog()).show(ctx, |ui| {
            ui.set_width(440.0);
            let title = ui.label(RichText::new(format!("Job of {name}")).font(bold(22.0)));
            ScrollArea::vertical().max_height(300.0).show(ui, |ui| {
                ui.add(TextEdit::multiline(job).hint_text("What this agent takes care of").char_limit(4000).desired_rows(4).desired_width(f32::INFINITY)).labelled_by(title.id);
            });
            ui.label(RichText::new("The agent follows the new job from your next message, once it is free.").color(SOFT));
            if !s.problem.is_empty() {
                ui.label(RichText::new(&s.problem).font(bold(15.0)));
            }
            ui.horizontal(|ui| {
                close = ui.button("Cancel").clicked();
                if ui.add_enabled(s.online, main_button("Save")).clicked() {
                    let slot = self.editing.clone();
                    self.eris.set_job(id, job, move |ok| {
                        if ok {
                            *slot.lock().unwrap() = None;
                        }
                    });
                }
            });
        });
        if close || modal.should_close() {
            *slot = None;
        }
    }

    /// A page button as in the sketch: the word, with a small picture under it.
    fn rail(&mut self, ui: &mut Ui, page: Page, name: &str) {
        let on = self.page == page;
        let (r, response) = ui.allocate_exact_size(vec2(68.0, 70.0), Sense::click());
        let color = if on { VIOLET } else if response.hovered() || response.has_focus() { TEXT } else { SOFT };
        let p = ui.painter();
        p.text(r.center_top() + vec2(0.0, 4.0), Align2::CENTER_TOP, name, bold(14.0), color);
        let icon = Rect::from_center_size(r.center() + vec2(0.0, 12.0), vec2(34.0, 30.0));
        p.rect(icon, 8.0, if on { RAISED } else { INK }, Stroke::new(1.8, color), egui::StrokeKind::Inside);
        if page == Page::Home {
            for (x, y) in [(-6.0, -5.0), (6.0, -5.0), (-6.0, 5.0), (6.0, 5.0)] {
                p.circle_filled(icon.center() + vec2(x, y), 2.6, color);
            }
        } else {
            p.circle_filled(icon.center(), 5.5, color);
        }
        response.widget_info(|| egui::WidgetInfo::selected(egui::Role::Button, true, on, name));
        if response.clicked() {
            self.page = page;
        }
    }
}

impl eframe::App for Office {
    fn ui(&mut self, ui: &mut Ui, _: &mut eframe::Frame) {
        let eris = self.eris.clone();
        let mut guard = eris.lock();
        let s = &mut *guard;
        let pad = Frame::new().fill(INK).inner_margin(Margin::symmetric(16, 12));
        Panel::top("top").frame(pad).show_separator_line(false).show(ui, |ui| {
            ui.horizontal(|ui| {
                if ui.add_enabled(s.online, Button::new("Add agent")).clicked() {
                    s.problem.clear();
                    self.open_add();
                }
                if ui.add_enabled(!s.agents.is_empty(), Button::new("Remove agent")).clicked() {
                    s.problem.clear();
                    self.removing = true;
                }
                if !s.problem.is_empty() {
                    ui.add(egui::Label::new(RichText::new(&s.problem).color(VIOLET).font(bold(15.0))).truncate());
                }
            });
        });
        Panel::left("rail").exact_size(92.0).resizable(false).show_separator_line(false).frame(Frame::new().fill(INK).inner_margin(12)).show(ui, |ui| {
            self.rail(ui, Page::Home, "Home");
            self.rail(ui, Page::Focus, "Focus");
        });
        let room = Frame::new().fill(PANEL.gamma_multiply(0.55)).stroke(Stroke::new(1.0, LINE)).corner_radius(18).inner_margin(22).outer_margin(Margin { right: 14, bottom: 14, ..Margin::ZERO });
        egui::CentralPanel::default().frame(room).show(ui, |ui| match self.page {
            Page::Home => self.home(ui, s),
            Page::Focus => self.focus(ui, s),
        });
        let ctx = ui.ctx().clone();
        self.add_dialog(&ctx, s);
        self.remove_dialog(&ctx, s);
        self.job_dialog(&ctx, s);
    }
}

fn main() -> eframe::Result {
    let viewport = egui::ViewportBuilder::default().with_title("Eris Office").with_inner_size([1120.0, 800.0]).with_min_inner_size([520.0, 440.0]).with_icon(eframe::icon_data::from_png_bytes(include_bytes!("../../public/icon-192.png")).expect("the icon is a PNG"));
    eframe::run_native(
        "Eris Office",
        eframe::NativeOptions { viewport, ..Default::default() },
        Box::new(|cc| {
            setup(&cc.egui_ctx);
            Ok(Box::new(Office {
                eris: Eris::start(cc.egui_ctx.clone()),
                page: Page::Home,
                focus: String::new(),
                drafts: Default::default(),
                adding: Default::default(),
                removing: false,
                editing: Default::default(),
                turn: Turn::default(),
                markdown: CommonMarkCache::default(),
                previewing: false,
                preview: Preview::default(),
            }))
        }),
    )
}
