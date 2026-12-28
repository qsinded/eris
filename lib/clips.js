import fs from 'node:fs';
import path from 'node:path';

const SKIP = /do[ _]not[ _]post|old versions|\\before |portfolio|samples|^\\noisy\\/i;

const HIDE = /do[ _]not[ _]post|old versions|\\before |white bar versions/i;

// Reads `Title: text`, or `**Title:**` with the text in a code block below it.
const field = (part, name) => {
  const m = new RegExp(`^\\**${name}:\\**\\s*(?:\`\`\`\\s*([\\s\\S]+?)\`\`\`|(.+))`, 'm').exec(part);
  return (m?.[1] ?? m?.[2])?.trim();
};

/** Titles and descriptions from a POSTS.md: `## name.mp4 (notes)`, then `Title:` and `Description:` lines. */
function readPosts(file) {
  const posts = new Map();
  if (!fs.existsSync(file)) return posts;
  for (const part of fs.readFileSync(file, 'utf8').split(/^## /m).slice(1)) {
    const name = /^(.+?\.mp4)(.*)/i.exec(part);
    if (!name) continue;
    posts.set(name[1].replaceAll('/', '\\'), {
      title: field(part, 'Title'),
      description: field(part, 'Description'),
      blocked: /do not post/i.test(name[2]),
    });
  }
  return posts;
}

/** Finished clips for the phone, newest first. Old and rejected versions stay out. */
export function listClips(root) {
  const main = readPosts(path.join(root, 'POSTS.md'));
  const own = new Map();
  const clips = [];
  for (const f of fs.readdirSync(root, { recursive: true })) {
    if (!/\.mp4$/i.test(f) || HIDE.test(`\\${f}`)) continue;
    const stat = fs.statSync(path.join(root, f), { throwIfNoEntry: false });
    if (!stat?.size) continue;
    const dir = path.dirname(f);
    if (!own.has(dir)) own.set(dir, dir === '.' ? new Map() : readPosts(path.join(root, dir, 'POSTS.md')));
    const name = path.basename(f);
    // A folder with its own notes reuses names like clip_1, so the main notes are not about it.
    const post = own.get(dir).size ? own.get(dir).get(name) : main.get(f) ?? main.get(name);
    clips.push({ path: path.join(root, f), name, folder: dir === '.' ? 'Other' : dir.split(path.sep)[0], at: stat.mtimeMs, ...post });
  }
  return clips.sort((a, b) => b.at - a.at);
}

/**
 * Returns a check to run on a timer. It reports each new mp4 once, when its size has stopped growing.
 * Clips are known by name and size, so moving one to another folder is not news.
 */
export function createClipCheck(root, notify) {
  const scan = () => {
    const found = new Map();
    for (const f of fs.readdirSync(root, { recursive: true })) {
      if (!/\.mp4$/i.test(f) || SKIP.test(`\\${f}`)) continue;
      const size = fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.size;
      if (size) found.set(`${path.basename(f)}|${size}`, f);
    }
    return found;
  };
  // shortcut: clips finished while Eris is closed are not reported, save this list to disk if that matters
  const known = new Set(scan().keys());
  let last = new Map();
  return () => {
    const now = scan();
    for (const [key, f] of now) {
      if (known.has(key) || !last.has(key)) continue;
      known.add(key);
      notify({ title: 'Clip done: post it on YouTube', body: `${path.basename(f)} is ready in ${path.basename(path.dirname(path.join(root, f)))}. Tap to watch.`, clip: path.join(root, f) });
    }
    last = now;
  };
}
