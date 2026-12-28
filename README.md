<img src="public/logo.svg" width="88" alt="">

# Eris

Use Claude Code on your own PC from your own phone, on any internet connection.

Send prompts, watch replies arrive, approve or deny actions, answer questions, stop a task, speak instead of typing, hear replies, and see pictures and clips in the chat. When Claude needs you, a violet-edged panel opens.

## How it works

```
phone  --private Tailscale network-->  your PC: Eris  -->  Claude Code
```

Claude runs on the PC with your files. The phone only shows the chat. The PC must be on with the Eris window open.

## Set up

You need Windows, [Node 20+](https://nodejs.org), [Claude Code](https://code.claude.com) signed in, and [Tailscale](https://tailscale.com) on both the PC and the phone with the same account.

1. On the PC, double-click `Eris.cmd`. The first time, Tailscale may show a link to turn on HTTPS. Open it, then start Eris again.
2. On the phone, turn on Tailscale and open the `https://….ts.net` address the window shows, in Chrome.
3. Type the 8-number pairing code.
4. In Chrome's menu, choose **Add to Home screen**. Open Eris from there, then **Chats → Turn on notifications**.

Set `ERIS_CWD` to choose the folder Claude Code works in. Chats belong to that folder. Set `ERIS_CLIPS` to choose the folder where a new mp4 sends a notification; tap it to watch the clip. **Chats → Clips** shows every finished clip in it by folder, with titles from its `POSTS.md`.

Claude works in auto mode: everyday reading, writing and running goes ahead by itself, and Claude Code's safety check asks about or blocks risky actions.

## Safety

- Eris listens only on the PC itself. Tailscale carries it privately to your devices. **Never use Tailscale Funnel with it.**
- A paired phone can do anything Claude Code can do on the PC. Lock your phone.
- Lost the phone? Close Eris, delete `.eris\phones.json` in your user folder, and remove the phone in Tailscale.
- An action you don't answer never runs. Rules you already allowed in Claude Code's own settings still run without asking.
- Pairing data stays in `.eris` in your user folder, never in this repo.
- Speaking uses Chrome, which may send your voice to Google to turn it into text.

Eris uses the Claude Code sign-in on the PC and is meant for one person's own use. Anthropic doesn't allow offering Claude sign-in inside products for other people, so to build on this for others, use an API key.

## Tests

`npm test`
