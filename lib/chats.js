import crypto from 'node:crypto';
import { addMessage, fields, reveal, toolTitle } from './items.js';

const MAX_LIVE = 3; // each live chat keeps one Claude Code process open

export class UserError extends Error {}

// The owner chose their existing Claude login, so a stray key must not switch billing.
const env = { ...process.env };
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) delete env[k];

function inbox() {
  const waiting = [];
  let wake;
  let closed = false;
  return {
    push(text) {
      waiting.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        if (waiting.length) yield waiting.shift();
        else await new Promise((r) => (wake = r));
      }
    },
  };
}

export function createChats({ sdk, cwd, emit, notify }) {
  const live = new Map();
  const seen = new Set(); // message ids, so a retry after a dropped signal never runs twice

  const view = (c) => ({
    id: c.id,
    items: c.items,
    partial: c.partial,
    running: c.running,
    background: c.background.length,
    pending: [...c.pending.values()].map((p) => p.card),
  });

  async function history(id) {
    const items = [];
    for (const m of await sdk.getSessionMessages(id, { dir: cwd })) addMessage(items, m);
    // Nothing is running in a chat that is only on disk.
    for (const i of items) if (i.state === 'running') i.state = 'stopped';
    return items;
  }

  function setRunning(c, running) {
    if (c.running === running) return;
    c.running = running;
    emit({ type: 'running', chat: c.id, running });
  }

  function put(c, item) {
    c.items.push(item);
    emit({ type: 'item', chat: c.id, item });
  }

  function mark(c, toolId, from, to) {
    const item = c.items.find((i) => i.id === toolId && i.state === from);
    if (!item) return;
    item.state = to;
    emit({ type: 'item', chat: c.id, item });
  }

  function settle(c, requestId, result) {
    const p = c.pending.get(requestId);
    if (!p) return false;
    c.pending.delete(requestId);
    p.resolve(result);
    mark(c, p.toolId, 'waiting', 'running');
    emit({ type: 'settled', chat: c.id, requestId });
    return true;
  }

  function ask(c, tool, input, opts) {
    return new Promise((resolve) => {
      const requestId = opts.requestId ?? crypto.randomUUID();
      const isQuestion = tool === 'AskUserQuestion';
      const card = isQuestion
        ? { requestId, kind: 'question', questions: input.questions }
        : {
            requestId,
            kind: 'approval',
            // Claude writes `description` itself, so the heading must not repeat it as fact.
            title: toolTitle(tool, { ...input, description: undefined }),
            tool,
            reason: opts.decisionReason ? reveal(opts.decisionReason) : undefined,
            fields: fields(input),
          };
      c.pending.set(requestId, { card, input, resolve, toolId: opts.toolUseID });
      mark(c, opts.toolUseID, 'running', 'waiting');
      opts.signal?.addEventListener('abort', () => settle(c, requestId, { behavior: 'deny', message: 'Cancelled.' }), { once: true });
      emit({ type: 'pending', chat: c.id, card });
      notify({ chat: c.id, title: isQuestion ? 'Claude has a question' : 'Claude needs your approval', body: isQuestion ? 'Open Eris to answer.' : card.title });
    });
  }

  function onMessage(c, m) {
    if (m.type === 'stream_event') {
      if (m.parent_tool_use_id) return;
      setRunning(c, true);
      if (m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') {
        // `start` lets the phone notice a missed or repeated piece.
        emit({ type: 'delta', chat: c.id, start: c.partial.length, text: m.event.delta.text });
        c.partial += m.event.delta.text;
      }
      return;
    }
    if (m.type === 'assistant' || m.type === 'user') {
      const changed = addMessage(c.items, m);
      if (changed.some((i) => i.role === 'claude')) c.partial = '';
      for (const item of changed) emit({ type: 'item', chat: c.id, item });
      return;
    }
    if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
      c.background = m.tasks ?? [];
      emit({ type: 'background', chat: c.id, count: c.background.length });
    }
    if (m.type === 'result') {
      c.partial = '';
      if (c.stopping) {
        put(c, { id: crypto.randomUUID(), role: 'note', text: c.queue.length ? 'Stopped. Messages you sent while Claude was working were not run.' : 'Stopped.' });
        c.queue = [];
      }
      else if (m.subtype !== 'success') {
        put(c, { id: crypto.randomUUID(), role: 'error', text: m.errors?.join('\n') || 'Claude stopped before finishing. Send another message to continue.' });
      }
      if (!c.stopping && c.queue.length) return c.inbox.push(c.queue.shift());
      if (!c.stopping) notify({ chat: c.id, title: 'Claude finished', body: 'Open Eris to see the result.' });
      c.stopping = false;
      setRunning(c, false);
    }
  }

  async function pump(c) {
    let problem;
    try {
      for await (const m of c.query) {
        if (live.get(c.id) !== c) return;
        onMessage(c, m);
      }
    } catch (e) {
      problem = e.message;
    }
    // A closed chat may already have been reopened under the same id.
    if (live.get(c.id) !== c) return;
    live.delete(c.id);
    for (const id of [...c.pending.keys()]) settle(c, id, { behavior: 'deny', message: 'Claude Code closed.' });
    if (problem || c.running) {
      put(c, { id: crypto.randomUUID(), role: 'error', text: `Claude Code closed on your PC. Send another message to continue.${c.queue.length ? ' Messages you sent while it was working were not run.' : ''}${problem ? `\n${problem}` : ''}` });
    }
    c.partial = '';
    setRunning(c, false);
  }

  function makeRoom() {
    if (live.size < MAX_LIVE) return;
    const idle = [...live.values()].find((c) => !c.running && !c.background.length && !c.pending.size);
    if (!idle) throw new UserError(`${MAX_LIVE} chats are already working. Wait for one to finish, or stop one.`);
    live.delete(idle.id);
    idle.inbox.close();
    idle.query.close?.();
  }

  function start(id, items, isNew) {
    makeRoom();
    const c = { id, items, partial: '', running: false, background: [], queue: [], stopping: false, pending: new Map(), inbox: inbox() };
    c.query = sdk.query({
      prompt: c.inbox,
      options: {
        ...(isNew ? { sessionId: id } : { resume: id }),
        cwd,
        env,
        includePartialMessages: true,
        // Everyday work runs by itself; Claude Code's safety check asks about or blocks risky actions.
        permissionMode: 'auto',
        askWhenAutoModeCannotCheck: true,
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        settingSources: ['user', 'project', 'local'],
        canUseTool: (tool, input, opts) => ask(c, tool, input, opts),
      },
    });
    live.set(id, c);
    pump(c);
    return c;
  }

  return {
    async list() {
      const saved = await sdk.listSessions({ dir: cwd, limit: 40 });
      const rows = saved.map((s) => ({ id: s.sessionId, title: s.summary || s.firstPrompt || 'Untitled chat', at: s.lastModified }));
      for (const c of live.values()) {
        if (!rows.some((r) => r.id === c.id)) rows.unshift({ id: c.id, title: c.items[0]?.text ?? 'New chat', at: Date.now() });
      }
      return rows.map((r) => ({ ...r, running: !!live.get(r.id)?.running, waiting: !!live.get(r.id)?.pending.size }));
    },

    async open(id) {
      const c = live.get(id);
      return c ? view(c) : { id, items: await history(id), partial: '', running: false, pending: [] };
    },

    async send(id, text, messageId = crypto.randomUUID()) {
      if (seen.has(messageId)) return;
      seen.add(messageId);
      try {
        let c = live.get(id);
        if (!c) {
          const saved = await sdk.getSessionInfo(id, { dir: cwd });
          const items = saved ? await history(id) : [];
          // Another send may have started this chat while the history loaded.
          c = live.get(id) ?? start(id, items, !saved);
        }
        put(c, { id: messageId, role: 'user', text });
        // Held here, not in Claude Code, so Stop also stops what was waiting.
        if (c.running) return void c.queue.push(text);
        setRunning(c, true);
        c.inbox.push(text);
      } catch (e) {
        seen.delete(messageId);
        throw e;
      }
    },

    async stop(id) {
      const c = live.get(id);
      if (!c) return;
      if (!c.running) {
        await Promise.all(c.background.map((t) => c.query.stopTask(t.task_id)));
        return;
      }
      c.stopping = true;
      for (const r of [...c.pending.keys()]) settle(c, r, { behavior: 'deny', message: 'The user stopped this task.' });
      await c.query.interrupt();
    },

    answer(id, requestId, { allow, answers }) {
      const c = live.get(id);
      const p = c?.pending.get(requestId);
      if (!p) throw new UserError('That request is no longer waiting.');
      const isQuestion = p.card.kind === 'question';
      settle(
        c,
        requestId,
        allow === true
          ? { behavior: 'allow', updatedInput: isQuestion ? { questions: p.input.questions, answers: answers ?? {} } : p.input }
          : { behavior: 'deny', message: 'The user said no from their phone.' },
      );
    },
  };
}
