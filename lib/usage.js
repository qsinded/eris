import crypto from 'node:crypto';
import { UserError } from './agents.js';

const HOUR = 3_600_000;
const SHOWN = 8;
const FIVE = '5-hour limit';
const WEEK = 'This week, all models';
const clock = (ms) => new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Shares of a whole in percent, biggest first. What has no name and what does not fit becomes one last row. */
function shares(rows, rest) {
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  const named = rows.filter(([name, n]) => name && n > 0).sort((a, b) => b[1] - a[1]).slice(0, SHOWN);
  const other = total - named.reduce((sum, [, n]) => sum + n, 0);
  return [...named, [rest, other]].filter(([, n]) => n > 0).map(([name, n]) => ({ name, percent: (n / total) * 100 }));
}

/** Keeps an answer for `fresh` ms, a failed one too, so an open page cannot start Claude Code over and over. */
function keep(fresh, read) {
  let last;
  return () => {
    if (!last || Date.now() - last.at > fresh) last = { at: Date.now(), answer: read() };
    return last.answer;
  };
}

/** How much of the Claude plan is used, and by what. Asks Claude Code itself, without sending a message, so looking costs nothing. */
export function createUsage({ sdk, cwd, env, agents, wait = 50_000 }) {
  async function ask(skipBehaviors) {
    let query;
    let end;
    let timer;
    const ended = new Promise((r) => (end = r));
    try {
      query = sdk.query({ prompt: (async function* () { await ended; })(), options: { cwd, env, settingSources: [], persistSession: false } });
      return await Promise.race([
        // The name says it may change. Then the messages below show, and only this page stops working.
        query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors }),
        new Promise((_, no) => (timer = setTimeout(() => no(new Error('no answer in time')), wait))),
      ]);
    } finally {
      clearTimeout(timer);
      end();
      query?.close?.();
    }
  }

  async function limits() {
    try {
      const { rate_limits: r } = await ask(true);
      const list = [
        [FIVE, r?.five_hour],
        [WEEK, r?.seven_day],
        ['This week, Opus', r?.seven_day_opus],
        ['This week, Sonnet', r?.seven_day_sonnet],
        ...(r?.model_scoped ?? []).map((m) => [`This week, ${m.display_name}`, m]),
      ]
        .filter(([, w]) => typeof w?.utilization === 'number')
        .map(([name, w]) => {
          const resets = Date.parse(w.resets_at) || null;
          return { name, percent: w.utilization, resets, clock: resets ? clock(resets) : '' };
        });
      if (!list.length) throw new Error('no limits in the answer');
      return list;
    } catch (e) {
      console.error('Usage not read:', e.message);
      throw new UserError('Claude Code did not share your usage just now. Eris tries again in a minute.');
    }
  }

  /** What used each limit: [{ limit, title, rows }]. Reads the chats of the last week, so it takes some seconds. */
  async function parts() {
    try {
      const { rate_limits: r, behaviors } = await ask(false);
      // Not in the SDK's types: Claude's own count for each chat, in steps of `bucket_ms`, under a hashed chat id.
      const { bucket_ms: step, sessions } = behaviors.session_usage;
      const names = new Map();
      for (const s of await sdk.listSessions({ limit: 500 })) {
        const hash = `sha256_${crypto.createHash('sha256').update(s.sessionId).digest('hex')}`;
        names.set(hash, agents?.get(s.sessionId)?.name ?? (s.summary || s.firstPrompt || 'Untitled chat').replace(/\s+/g, ' ').slice(0, 80));
      }
      const byChat = (window, hours) => {
        const from = Date.parse(window?.resets_at) - hours * HOUR;
        const used = (s) => s.usage.reduce((sum, [n, amount]) => sum + (n * step >= from ? amount : 0), 0);
        return shares(sessions.map((s) => [names.get(s.session_id), used(s)]), 'Other chats');
      };
      const places = r?.seven_day_breakdown?.rows ?? [];
      return [
        { limit: FIVE, title: 'By chat on this PC', rows: byChat(r?.five_hour, 5) },
        // Claude counts programs built on Claude Code apart from the terminal, and the numbers fit Eris.
        { limit: WEEK, title: 'By Claude app', rows: shares(places.map((p) => [p.key === 'cowork' ? 'Cowork (most likely Eris)' : p.key === 'claude_code' ? 'Claude Code in the terminal' : p.display_name, p.percent]), 'Other') },
        { limit: WEEK, title: 'By chat on this PC', rows: byChat(r?.seven_day, 168) },
      ].filter((p) => p.rows.length);
    } catch (e) {
      console.error('Usage by chat not read:', e.message);
      throw new UserError('Claude Code did not share what used it just now. Eris tries again in 5 minutes.');
    }
  }

  return { limits: keep(50_000, limits), parts: keep(290_000, parts) };
}
