//! What an agent is working on: the files its conversation talks about, and a picture of each.

use crate::state::Agent;
use eframe::egui::{ColorImage, Context, TextureHandle, TextureOptions};
use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

const PICTURES: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
const VIDEOS: [&str; 3] = ["mp4", "webm", "mov"];
const SOUNDS: [&str; 3] = ["mp3", "wav", "m4a"];
const LOOK_BACK: usize = 150; // newest entries searched for files
const MAX_FILES: usize = 12;
const NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Picture,
    Video,
    Sound,
    Other,
}

pub fn kind(path: &Path) -> Kind {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    let is = |list: &[&str]| list.contains(&ext.as_str());
    if is(&PICTURES) {
        Kind::Picture
    } else if is(&VIDEOS) {
        Kind::Video
    } else if is(&SOUNDS) {
        Kind::Sound
    } else {
        Kind::Other
    }
}

/// Where a path that begins with a drive starts: `C:\`, `C:/`, or `/c/` as Git Bash writes it.
fn drive(rest: &str, before: Option<char>) -> Option<char> {
    let mut c = rest.chars();
    let (a, b, d) = (c.next()?, c.next()?, c.next()?);
    let apart = |also: &str| before.is_none_or(|p| !p.is_alphanumeric() && !also.contains(p));
    if a.is_ascii_alphabetic() && b == ':' && matches!(d, '\\' | '/') && apart("_") {
        Some(a)
    } else if a == '/' && b.is_ascii_alphabetic() && d == '/' && apart("_./:\\") {
        Some(b)
    } else {
        None
    }
}

/// Full paths of pictures, videos and sounds in `text`, in order.
fn media(text: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut before = None;
    // Every start is tried, as a path with spaces can look like it runs into the next one.
    for (at, here) in text.char_indices() {
        if let Some(letter) = drive(&text[at..], before) {
            let body = &text[at + 3..];
            let mut depth = 0;
            let end = body
                .find(|c| match c {
                    '(' => { depth += 1; false }
                    ')' => { depth -= 1; depth < 0 }
                    _ => "\n\r\"'<>|?*`:".contains(c),
                })
                .unwrap_or(body.len());
            let body = &body[..end];
            let stop = body.match_indices('.').find_map(|(dot, _)| {
                let ext: String = body[dot + 1..].chars().take_while(|c| c.is_alphanumeric()).collect();
                let stop = dot + 1 + ext.len();
                (kind(Path::new(&body[..stop])) != Kind::Other).then_some(stop)
            });
            if let Some(stop) = stop {
                let parts: Vec<&str> = body[..stop].split(['\\', '/']).filter(|p| !p.is_empty()).collect();
                found.push(PathBuf::from(format!("{}:\\{}", letter.to_ascii_uppercase(), parts.join("\\"))));
            }
        }
        before = Some(here);
    }
    found
}

/// Files this conversation is about, newest first, without repeats.
fn mentioned(a: &Agent) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = Vec::new();
    for i in a.items.iter().rev().take(LOOK_BACK) {
        let mut here = media(&i.text);
        for f in &i.fields {
            here.extend(media(&f.value));
        }
        here.extend(media(&i.output));
        // Any kind of file counts when the agent wrote it.
        if i.text.starts_with("Write ") || i.text.starts_with("Edit ") {
            let file = i.fields.iter().find(|f| f.label == "file_path").filter(|f| drive(&f.value, None).is_some());
            here.extend(file.map(|f| PathBuf::from(f.value.replace('/', "\\"))));
        }
        for p in here.into_iter().rev() {
            if !all.contains(&p) {
                all.push(p);
            }
        }
    }
    all
}

#[derive(Clone)]
pub enum Picture {
    Loading,
    Ready(TextureHandle),
    Failed,
}

#[derive(Default)]
pub struct Preview {
    agent: String,
    seen: usize,
    checked: Option<Instant>,
    /// Files that exist now, and when each last changed.
    pub files: Vec<(PathBuf, SystemTime)>,
    /// The file the owner picked. None follows the newest one.
    pub picked: Option<PathBuf>,
    pictures: Arc<Mutex<HashMap<(PathBuf, SystemTime), Picture>>>,
}

impl Preview {
    /// Looks for files again when the conversation moved on, or now and then, since a render can change a file later.
    pub fn refresh(&mut self, a: &Agent) {
        if self.agent != a.id {
            *self = Preview { agent: a.id.clone(), ..Default::default() };
        }
        if self.seen == a.items.len() && self.checked.is_some_and(|t| t.elapsed() < Duration::from_secs(2)) {
            return;
        }
        (self.seen, self.checked) = (a.items.len(), Some(Instant::now()));
        let existing = |p: PathBuf| {
            let m = std::fs::metadata(&p).ok().filter(|m| m.is_file())?;
            Some((p, m.modified().ok()?))
        };
        self.files = mentioned(a).into_iter().filter_map(existing).take(MAX_FILES).collect();
        self.pictures.lock().unwrap().retain(|k, _| self.files.contains(k));
    }

    pub fn current(&self) -> Option<(PathBuf, SystemTime)> {
        self.files.iter().find(|f| Some(&f.0) == self.picked.as_ref()).or(self.files.first()).cloned()
    }

    pub fn picture(&self, file: &(PathBuf, SystemTime), ctx: &Context) -> Picture {
        let mut all = self.pictures.lock().unwrap();
        if let Some(p) = all.get(file) {
            return p.clone();
        }
        all.insert(file.clone(), Picture::Loading);
        let (pictures, file, ctx) = (self.pictures.clone(), file.clone(), ctx.clone());
        std::thread::spawn(move || {
            let done = match still(&file.0) {
                Some(image) => Picture::Ready(ctx.load_texture(file.0.to_string_lossy(), image, TextureOptions::LINEAR)),
                None => Picture::Failed,
            };
            pictures.lock().unwrap().insert(file, done);
            ctx.request_repaint();
        });
        Picture::Loading
    }
}

/// One picture of the file, made small enough for the screen. For a video, a moment after its start.
fn still(path: &Path) -> Option<ColorImage> {
    let take = |skip: &[&str]| {
        let out = Command::new("ffmpeg")
            .args(["-v", "error", "-nostdin"])
            .args(skip)
            .arg("-i")
            .arg(path)
            .args(["-frames:v", "1", "-vf", "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease", "-pix_fmt", "rgba", "-c:v", "png", "-f", "image2pipe", "-"])
            .creation_flags(NO_WINDOW)
            .output()
            .ok()?;
        eframe::icon_data::from_png_bytes(&out.stdout).ok()
    };
    let png = if kind(path) == Kind::Video { take(&["-ss", "1"]).or_else(|| take(&[])) } else { take(&[]) }?;
    Some(ColorImage::from_rgba_unmultiplied([png.width as usize, png.height as usize], &png.rgba))
}

/// Opens a picture, video or sound in its usual app. Anything else could be a program, so it is never opened.
pub fn open(path: &Path) {
    if kind(path) != Kind::Other {
        let _ = Command::new("explorer.exe").arg(path).spawn();
    }
}

pub fn show_in_folder(path: &Path) {
    let _ = Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Agent;
    use serde_json::json;

    #[test]
    fn media_paths_are_found_in_every_form() {
        let found = |t: &str| media(t).iter().map(|p| p.display().to_string()).collect::<Vec<_>>();
        assert_eq!(found(r"Done: `C:\Users\me\done clips(claude)\a b.mp4`."), [r"C:\Users\me\done clips(claude)\a b.mp4"]);
        assert_eq!(found("see (/c/x/é 1.PNG) and d:/y//z.v2.jpg, ok"), [r"C:\x\é 1.PNG", r"D:\y\z.v2.jpg"]);
        assert_eq!(found(r#"{"p":"C:\\a\\b.wav"}"#), [r"C:\a\b.wav"]);
        assert!(found(r"C:\a.py then /c/x.png").contains(&r"C:\x.png".to_owned()));
        for none in ["https://a.b/c/d.png", r"C:\a\run.exe", r"\\pc\c\d.png", r"C:\x.pngs", "😀 C:", "b.png"] {
            assert!(found(none).is_empty(), "{none}");
        }
    }

    #[test]
    fn newest_file_comes_first_once_and_written_files_count() {
        let mut a = Agent::new(&json!({"id": "1", "name": "x"}));
        let tool = |id: &str, title: &str, file: &str| json!({"id": id, "role": "tool", "title": title, "state": "done", "fields": [{"label": "file_path", "value": file}]});
        a.load(&json!({"items": [tool("1", "Read a.png", r"C:\a.png"), tool("2", "Write s.md", "C:/s.md"), tool("3", "Read n.md", r"C:\n.md"), {"id": "4", "role": "claude", "text": r"C:\b.png then C:\a.png"}]}));
        let names: Vec<_> = mentioned(&a).iter().map(|p| p.display().to_string()).collect();
        assert_eq!(names, [r"C:\a.png", r"C:\b.png", r"C:\s.md"]);
    }
}
