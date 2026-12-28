# Eris design (approved in chat, 2026-12-28)

**Why:** the owner wants to keep projects on their PC moving from their phone, on any internet connection, in their own app.

**Goals:** send prompts, watch replies live, stop a task, reopen past chats, approve or deny actions, answer questions, get phone notifications, speak prompts, hear replies, see pictures and clips in the chat.

**Non-goals:** more than one owner, cloud hosting, a store app, file upload, approval presets.

**Would be a failure if:** a stranger could reach it, an action ran without a clear yes, or the app hid what was being approved.

**Constraints**
- The repo is public. Tokens, pairing data, keys and chats stay in `~/.eris` and `~/.claude`, never in the repo.
- Uses the Claude Code login already on the PC (owner's decision). Eris never reads or forwards it. Anthropic's docs do not clearly cover personal use of a login this way and forbid offering it in products for others, so Eris stays a one-person tool.
- The server listens on 127.0.0.1 only. Tailscale Serve provides private HTTPS. Never Funnel.
- No answer to an approval means the action does not run.

**Approaches considered**
1. Installable web app + local server + Tailscale: **picked**. Full design control, never public.
2. Telegram bot: least work, but no design of our own and messages pass through Telegram.
3. Claude app with Remote Control: supported and free of upkeep, but the owner wants their own app.

**Look:** dark, gold used sparingly, logo is a golden apple shaped like a chat bubble. Built and checked with Impeccable.
