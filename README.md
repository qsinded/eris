<img src="public/logo.svg" width="88" alt="">

# Eris

Use Claude Code on your own PC from your own phone, on any internet connection.

Send prompts and photos, watch replies arrive, approve or deny actions, answer questions, stop a task, speak instead of typing, hear replies, and see pictures and clips in the chat. When Claude needs you, a violet-edged panel opens.

## How it works

```
phone  --private Tailscale network-->  your PC: Eris  -->  Claude Code
```

Claude runs on the PC with your files. The phone only shows the chat. The PC must be on, awake and running Eris.

## Set up

You need Windows, [Node 20+](https://nodejs.org), [Claude Code](https://code.claude.com) signed in, and [Tailscale](https://tailscale.com) on both the PC and the phone with the same account.

1. On the PC, double-click `Eris.cmd`. The first time, Tailscale may show a link to turn on HTTPS. Open it, then start Eris again.
2. On the phone, turn on Tailscale and open the `https://….ts.net` address the window shows, in Chrome.
3. Type the 8-number pairing code.
4. In Chrome's menu, choose **Add to Home screen**. Open Eris from there, then **Chats → Turn on notifications**.

### Run it in the tray

After the first setup, close the Eris window and run Eris without one:

1. Make a shortcut with this target, using the path to your own copy:

   ```
   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\path\to\eris\tray.ps1"
   ```

2. To start Eris when you sign in to Windows, press `Win + R`, type `shell:startup`, and put the shortcut in that folder.

The Eris icon is next to the clock, maybe behind the **^** arrow. Click it to open the office window (or the web page, if the office is not built). Right-click it for the web page. The same menu can restart Eris and show a new pairing code, see the log, or quit. Restarting or quitting also stops any chat Eris is working on.

### The office on your PC

Eris Office is a small Windows app, written in Rust, that shows many chats at once. Each chat is an agent: a cat at its own table. Build it with [Rust](https://rustup.rs), then open `office\target\release\eris-office.exe` while Eris runs:

```
cd office
cargo build --release
```

- **Home** shows every agent, what it is doing and its latest line. **Focus** opens one conversation.
- **Usage** shows how much of your Claude plan is used (the 5-hour limit and the weekly ones) and when each starts again, with the share of each chat and agent on this PC. Looking at it uses nothing.
- **Preview**, next to Chat in Focus, shows what you asked, what the agent is doing, and the newest pictures, videos and files from that chat. It needs [ffmpeg](https://ffmpeg.org) to show pictures. Only pictures, videos and sounds can be opened from there; other files can only be shown in their folder.
- **Talk**, in the message box in Focus, turns on the microphone. Speak, pause as long as you like, then press **Send**: your words are written down and sent. **Cancel** throws the recording away. It uses the microphone chosen in Windows and needs a full [ffmpeg](https://ffmpeg.org) 8 build (with Whisper) and the speech model [`ggml-large-v3-turbo-q5_0.bin`](https://huggingface.co/ggerganov/whisper.cpp/tree/main) (570 MB) in `%LOCALAPPDATA%\whisper-cpp`.
- **Add agent** starts a new chat or gives an old one a table. Close an old chat's terminal window first. **Edit job**, in Focus, changes what an agent takes care of. **Remove agent** only clears the table; the chat stays saved.
- Ask one agent to message another by name. One message from you allows up to 6 messages between agents, then they wait for you. An agent's message never counts as your permission.
- Up to 6 chats stay open at once. An agent that is idle for 10 minutes closes to free memory, and opens again on its next message.

### See the desktop

**Chats → Desktop** shows the PC's screen live, about 10 pictures a second or fewer on a slow connection. It only shows; it can't click or type. It needs [ffmpeg](https://ffmpeg.org) on the PC and records only while the view is open.

### Send a picture

Tap the camera in the message box, then **Take a photo** or **Choose pictures** (up to 4). Add a question and send. The pictures are saved in `.eris\pictures` on the PC, where Claude opens them. Eris doesn't delete them.

### Settings

Set `ERIS_CWD` to choose the folder Claude Code works in. Chats belong to that folder. Set `ERIS_CLIPS` to choose the folder where a new mp4 sends a notification; tap it to watch the clip. **Chats → Clips** shows every finished clip in it by folder, with titles from its `POSTS.md`.

Claude works in auto mode: everyday reading, writing and running goes ahead by itself, and Claude Code's safety check asks about or blocks risky actions.

## Safety

- Eris listens only on the PC itself. Tailscale carries it privately to your devices. **Never use Tailscale Funnel with it.**
- A paired phone can do anything Claude Code can do on the PC, and can see its screen. Lock your phone.
- Lost the phone? Quit Eris, delete `.eris\phones.json` in your user folder, and remove the phone in Tailscale.
- An action you don't answer never runs. Rules you already allowed in Claude Code's own settings still run without asking.
- The office window signs in with a key in `.eris\office-key`, which changes every time Eris starts.
- Pairing data, pictures you send and the tray's log stay in `.eris` in your user folder, never in this repo.
- Speaking on the phone uses Chrome, which may send your voice to Google to turn it into text. In the office window your voice stays on the PC, and the recording is deleted once it is written down.

Eris uses the Claude Code sign-in on the PC and is meant for one person's own use. Anthropic doesn't allow offering Claude sign-in inside products for other people, so to build on this for others, use an API key.

## Tests

`npm test`, and `cargo test` in `office`
