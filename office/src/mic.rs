//! Talking instead of typing: records with the PC's microphone and writes the words down on this PC.

use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

const MODEL: &str = "ggml-large-v3-turbo-q5_0.bin";
const RATE: usize = 16_000; // what Whisper listens at
const FRAME: usize = RATE / 50;
const NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, Default, PartialEq)]
pub enum Mic {
    #[default]
    Off,
    Listening(Instant),
    Writing,
}

#[link(name = "winmm")]
unsafe extern "system" {
    fn mciSendStringW(command: *const u16, answer: *mut u16, length: u32, window: isize) -> u32;
}

/// Windows ties a recording to the thread that opened it, so all of these run on the window's thread.
fn mci(command: &str) -> Result<(), String> {
    let wide: Vec<u16> = command.encode_utf16().chain([0]).collect();
    // SAFETY: `wide` ends in a zero and lives through the call, and no answer is asked for.
    match unsafe { mciSendStringW(wide.as_ptr(), std::ptr::null_mut(), 0, 0) } {
        0 => Ok(()),
        _ => Err("The microphone did not start. Check that it is plugged in and that Windows lets apps use it.".into()),
    }
}

fn model_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("whisper-cpp")
}

pub fn start() -> Result<(), String> {
    if !model_dir().join(MODEL).exists() {
        return Err("The mic needs its speech model first. The README says how to get it.".into());
    }
    cancel();
    mci("open new type waveaudio alias eris")?;
    mci("set eris bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2").and_then(|_| mci("record eris")).inspect_err(|_| cancel())
}

pub fn cancel() {
    let _ = mci("close eris");
}

/// Ends the recording and gives the file it is in.
pub fn stop() -> Result<PathBuf, String> {
    let file = std::env::temp_dir().join(format!("eris-{}.wav", uuid::Uuid::new_v4()));
    let saved = mci("stop eris").and_then(|_| mci(&format!("save eris \"{}\"", file.display())));
    cancel();
    saved.map(|_| file).map_err(|_| "The recording could not be saved. Try again.".into())
}

/// The words in a recording, empty if nobody spoke. The file is deleted, unless writing it down failed.
pub fn words(file: &Path) -> Result<String, String> {
    let text = read(file).map_err(|e| format!("Could not write down what you said ({e}). The recording is kept in {}", file.display()))?;
    let _ = std::fs::remove_file(file);
    Ok(text)
}

fn read(file: &Path) -> Result<String, String> {
    let wav = std::fs::read(file).map_err(|e| e.to_string())?;
    let data = wav.windows(4).position(|w| w == b"data").ok_or("the recording is empty")? + 8;
    let sound: Vec<i16> = wav.get(data..).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    let speech = speech(&sound);
    if speech.is_empty() {
        return Ok(String::new());
    }
    // Whisper hears 30 seconds at a time. Equal parts, because it makes up words for a very short last one.
    let seconds = speech.len() as f32 / RATE as f32;
    let part = seconds / (seconds / 29.0).ceil() + 0.1;
    let mut ffmpeg = Command::new("ffmpeg")
        .current_dir(model_dir()) // a drive letter in the filter would need escaping
        .args(["-v", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "-", "-af"])
        .arg(format!("whisper=model={MODEL}:language=auto:queue={part}:destination=-:format=text"))
        .args(["-f", "null", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(NO_WINDOW)
        .spawn()
        .map_err(|_| "ffmpeg is missing")?;
    let bytes: Vec<u8> = speech.iter().flat_map(|s| s.to_le_bytes()).collect();
    // If ffmpeg stops early, its own error below says more than this one.
    let _ = ffmpeg.stdin.take().expect("stdin is piped").write_all(&bytes);
    let out = ffmpeg.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).lines().next().unwrap_or("ffmpeg stopped").to_owned());
    }
    Ok(heard(&String::from_utf8_lossy(&out.stdout)))
}

/// Only the parts where someone speaks, with a little air around them. Whisper makes up words for silence.
fn speech(sound: &[i16]) -> Vec<i16> {
    let loud: Vec<f32> = sound.chunks(FRAME).map(|f| (f.iter().map(|s| f32::from(*s).powi(2)).sum::<f32>() / f.len() as f32).sqrt()).collect();
    let mut sorted = loud.clone();
    sorted.sort_by(f32::total_cmp);
    let Some(room) = sorted.get(sorted.len() / 10) else { return Vec::new() };
    // shortcut: loudness only, so a loud fan or music counts as speech, use a voice detector if that bothers
    let limit = (room * 3.0).clamp(80.0, 500.0);
    let spoken: Vec<bool> = loud.iter().map(|l| *l > limit).collect();
    if spoken.iter().filter(|s| **s).count() < 10 {
        return Vec::new(); // under 0.2 seconds: a click, not a word
    }
    const AIR: usize = 20; // 0.4 seconds
    sound.chunks(FRAME).enumerate().filter(|(i, _)| spoken[i.saturating_sub(AIR)..(i + AIR + 1).min(spoken.len())].contains(&true)).flat_map(|(_, f)| f).copied().collect()
}

/// One line of text, with the app's name put right: "Eris" is heard as "Aris", "Aries" or "Ares".
fn heard(text: &str) -> String {
    let fix = |word: &str| {
        let name = word.trim_matches(|c: char| !c.is_alphanumeric());
        if ["aris", "aries", "ares", "eris"].contains(&name.to_lowercase().as_str()) { word.replace(name, "Eris") } else { word.to_owned() }
    };
    text.split_whitespace().map(fix).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f32, height: f32) -> Vec<i16> {
        (0..(seconds * RATE as f32) as usize).map(|i| ((i as f32 * 0.2).sin() * height) as i16).collect()
    }

    #[test]
    fn silence_and_clicks_are_not_speech() {
        assert!(speech(&[]).is_empty());
        assert!(speech(&tone(5.0, 0.0)).is_empty());
        assert!(speech(&tone(5.0, 90.0)).is_empty());
        assert!(speech(&[tone(2.0, 20.0), tone(0.05, 8000.0), tone(2.0, 20.0)].concat()).is_empty());
    }

    #[test]
    fn long_pauses_go_and_speech_stays() {
        let kept = speech(&[tone(3.0, 20.0), tone(2.0, 4000.0), tone(10.0, 20.0), tone(2.0, 4000.0)].concat()).len() as f32 / RATE as f32;
        assert!((5.0..5.4).contains(&kept), "{kept}");
        assert_eq!(speech(&tone(4.0, 4000.0)).len(), 4 * RATE);
    }

    #[test]
    fn the_name_is_put_right() {
        assert_eq!(heard("Hey Aris, ask\n aries.\nAres, Paris stays"), "Hey Eris, ask Eris. Eris, Paris stays");
    }

    /// Needs the speech model: `ERIS_WAV=file cargo test -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn writes_down_a_file() {
        println!("WORDS: {:?}", read(Path::new(&std::env::var("ERIS_WAV").unwrap())));
    }
}
