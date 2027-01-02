# Design

Black and white, with two colors that each have one job (owner's choice, 2026-12-28; it replaced green and gold).

- **Violet means it is your turn.** It appears in the logo and on things waiting on the owner. Never on ordinary buttons or decoration.
- **Light blue means Claude is working.** Also links and focus rings.

| Role | Value |
|---|---|
| Ground / raised / lifted | `#09090b` / `#161618` / `#262629` |
| Lines | `#3c3c42` |
| Text / soft text | `#fafafa` / `#b3b3bc` |
| Everyday action | `#ffffff`, ink `#09090b` |
| Working, links (light blue) | `#9bd8ff` |
| Your turn (violet) | `#b69cff`, ink `#170b36` |
| Problems | `#ff9d8a` |

- **Type:** Atkinson Hyperlegible Next everywhere. Its Mono only for commands, paths and code.
- **Shape:** round controls, 1rem to 1.75rem corners, no shadows, no glow.
- **Touch:** nothing tappable is under 2.75rem. Main actions are at least 3rem and sit at the thumb.
- **Signature move:** a black sheet with a dark violet border (`#6a45c9`) rises in place of the message box, with everything that will run on it and a violet Allow button. Its buttons ignore taps for the first 0.7 seconds.
- **Approvals:** headings state the plain action. Claude's own description is shown as a field, never as the heading.
- **Words:** plain and short. Errors say what happened and what to do.
- **Logo:** Moon buddy, a small white planet with a face and a violet moon. `public/logo.svg`, drawn by hand in code. The PNG icons are rendered from it.
- **Face:** in the chat header, the same character shows what is going on. Working: small eyes that look around. Your turn: wide eyes. Done: happy eyes for 5 seconds. PC out of reach: closed eyes and a gray moon. The status text always says it in words too.

## Office window

Black and light violet only (owner's choice, 2027-01-02), from the owner's sketch. Colors live in `office/src/cat.rs`.

- **Each agent is a cat at a table.** Ready: dim violet, happy eyes. Working: bright, typing. Needs you: bright, raised paw, thick border. The words on the table always say it too.
- **A message between agents** is a small letter that flies from one table to the other. In Focus it has a violet outline and the sender's name.
- Allow waits 0.7 seconds and until the whole request was on screen, as on the phone.
