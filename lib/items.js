// Turns Claude Code messages into the short list of items the phone shows.

const NOISE = /^\s*(<(command-|local-command|task-notification|bash-|system-)|Base directory for this skill:|Caveat: The messages below|\[Request interrupted by user|(Another Claude session sent a message:\s*)?(<agent-message[^>]*>\s*)?\[Subagent hand-back\]|This session is being continued from a previous conversation|\[Image: original \d)/;
const MAX_OUTPUT = 4000;

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? []).map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[picture]' : '')).filter(Boolean).join('\n');

// Invisible and direction-changing characters could make an approval read differently from what runs.
// A lone \r matters too: PowerShell runs what follows it as a new line.
export const reveal = (s) =>
  s.replaceAll('\r\n', '\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, (c) => {
    if (c === '\n' || c === '\t') return c;
    const hex = c.codePointAt(0).toString(16);
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
  });

export const fields = (input) =>
  Object.entries(input ?? {}).map(([label, v]) => ({
    label: reveal(label),
    value: reveal(typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? ''),
  }));

const fileName = (p) => String(p ?? '').split(/[\\/]/).pop();

export function toolTitle(name, input = {}) {
  const file = fileName(input.file_path ?? input.notebook_path);
  const title =
    {
      Bash: input.description || 'Run a command',
      PowerShell: input.description || 'Run a command',
      Read: `Read ${file}`,
      Write: `Write ${file}`,
      Edit: `Edit ${file}`,
      NotebookEdit: `Edit ${file}`,
      Grep: `Search for ${input.pattern}`,
      Glob: `Find ${input.pattern}`,
      WebSearch: `Search the web for ${input.query}`,
      WebFetch: `Open ${input.url}`,
      Skill: `Use the ${input.skill} skill`,
      Agent: input.description || 'Start a helper',
      Task: input.description || 'Start a helper',
    }[name] ?? name.replace(/^mcp__(.+?)__/, '$1: ').replaceAll('_', ' ');
  return reveal(title);
}

/** Adds one SDK or transcript message to `items` in place. Returns the items that changed. */
export function addMessage(items, m) {
  if (m.parent_tool_use_id || m.isSynthetic || m.isReplay) return [];
  const content = m.message?.content;
  const changed = [];
  const add = (item) => {
    items.push(item);
    changed.push(item);
  };

  if (m.type === 'assistant') {
    for (const [i, b] of (Array.isArray(content) ? content : []).entries()) {
      if (b.type === 'text' && b.text.trim()) add({ id: `${m.uuid}-${i}`, role: 'claude', text: b.text });
      if (b.type === 'tool_use') {
        add({ id: b.id, role: 'tool', title: toolTitle(b.name, b.input), fields: fields(b.input), state: 'running' });
      }
    }
  }

  if (m.type === 'user') {
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type !== 'tool_result') continue;
      const tool = items.find((x) => x.id === b.tool_use_id);
      if (!tool) continue;
      const out = textOf(b.content);
      tool.state = b.is_error ? 'failed' : 'done';
      tool.output = out.length > MAX_OUTPUT ? `${out.slice(0, MAX_OUTPUT)}\n(cut here, ${out.length} characters in total)` : out;
      changed.push(tool);
    }
    const text = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (text && !NOISE.test(text)) add({ id: m.uuid, role: 'user', text });
  }
  return changed;
}
