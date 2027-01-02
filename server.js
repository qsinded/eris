import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAgents } from './lib/agents.js';
import { createAuth } from './lib/auth.js';
import { env, createChats, UserError } from './lib/chats.js';
import { createUsage } from './lib/usage.js';
import { createClipCheck, listClips } from './lib/clips.js';
import { createDesktop } from './lib/desktop.js';
import { createPush } from './lib/push.js';
import { withPictures } from './public/text.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
};
const MEDIA = /\.(png|jpe?g|gif|webp|mp4|webm|mov|mp3|wav|m4a)$/i;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const VENDOR = {
  '/vendor/marked.js': 'node_modules/marked/lib/marked.esm.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.es.mjs',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MAX_PICTURES = 4;

async function readJson(req, max = 1e6) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > max) throw new HttpError(413, 'That message is too long.');
  }
  try {
    const data = JSON.parse(body);
    if (data && typeof data === 'object') return data;
  } catch {}
  throw new HttpError(400, 'Eris could not read that request.');
}

function sendFile(req, res, file, type) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new HttpError(404, 'That file is not on the PC any more.');
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else start = Math.max(0, stat.size - Number(range[2]));
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    status = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  }
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
  if (req.method === 'HEAD' || !stat.size) return res.end();
  pipeline(fs.createReadStream(file, { start, end }), res, () => {});
}

export function createApp({ sdk, dir, cwd, clips: clipsDir, desktop = createDesktop() }) {
  const auth = createAuth(path.join(dir, 'phones.json'));
  const push = createPush(dir);
  const agents = createAgents(path.join(dir, 'office.json'));
  const streams = new Set();
  const emit = (event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const s of streams) s.write(line);
  };
  const chats = createChats({
    sdk,
    cwd,
    agents,
    emit,
    notify: (message) => void push.send(message),
  });
  setInterval(() => streams.forEach((s) => s.write('data: {"type":"beat"}\n\n')), 20_000).unref();

  setInterval(() => chats.sleepIdle(10 * 60_000), 60_000).unref();

  const usage = createUsage({ sdk, cwd, env, agents });

  const api = {
    'GET /api/hello': () => ({}),
    'GET /api/chats': () => chats.list(),
    'GET /api/clips': () => (clipsDir ? listClips(clipsDir) : []),
    'GET /api/chat': (_, url) => chats.open(url.searchParams.get('id')),
    'GET /api/push-key': () => ({ key: push.publicKey }),
    'POST /api/push': (b) => {
      if (!push.add(b)) throw new HttpError(400, 'The phone sent an unusable notification address.');
    },
    'POST /api/send': (b) => {
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      const pictures = b.pictures ?? [];
      // The phone sends every picture as a JPEG, and those always start with these letters.
      if (!Array.isArray(pictures) || pictures.length > MAX_PICTURES || !pictures.every((p) => typeof p === 'string' && p.startsWith('/9j/'))) {
        throw new HttpError(400, 'Eris could not read those pictures.');
      }
      if (!text && !pictures.length) throw new HttpError(400, 'Type a message first.');
      if (!UUID.test(b.id) || !UUID.test(b.messageId)) throw new HttpError(400, 'Eris could not read that request.');
      const folder = path.join(dir, 'pictures');
      if (pictures.length) fs.mkdirSync(folder, { recursive: true });
      const files = pictures.map((p, i) => {
        const file = path.join(folder, `${b.messageId}-${i + 1}.jpg`);
        fs.writeFileSync(file, p, 'base64');
        return file;
      });
      return chats.send(b.id, withPictures(text, files), b.messageId);
    },
    'GET /api/usage': () => usage.limits(),
    'GET /api/usage/parts': () => usage.parts(),
    'GET /api/agents': () => agents.list(),
    'POST /api/agents': (b) => {
      const agent = agents.add(b);
      emit({ type: 'agents' });
      return agent;
    },
    'POST /api/agents/job': (b) => {
      agents.setJob(b.id, b.job);
      emit({ type: 'agents' });
    },
    'POST /api/agents/remove': (b) => {
      chats.removeAgent(b.id);
      emit({ type: 'agents' });
    },
    'POST /api/stop': (b) => chats.stop(b.id),
    'POST /api/answer': (b) => chats.answer(b.id, b.requestId, b),
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const host = req.headers.host ?? '';
    // Blocks other websites and public Funnel traffic from reaching the local server.
    if (!/^(localhost|127\.0\.0\.1|[\w-]+\.[\w-]+\.ts\.net)(:\d+)?$/i.test(host) || req.headers['tailscale-funnel-request']) {
      throw new HttpError(403, 'Eris only answers on its private address.');
    }
    if (req.method === 'POST' && req.headers.origin?.replace(/^https?:\/\//, '') !== host) {
      throw new HttpError(403, 'That request did not come from Eris.');
    }

    if (!url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Not allowed.');
      const pub = path.join(ROOT, 'public');
      const file = VENDOR[url.pathname]
        ? path.join(ROOT, VENDOR[url.pathname])
        : path.join(pub, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!VENDOR[url.pathname] && !file.startsWith(pub + path.sep)) throw new HttpError(404, 'Not found.');
      return sendFile(req, res, file, VENDOR[url.pathname] ? TYPES['.js'] : TYPES[path.extname(file)] ?? 'application/octet-stream');
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      const token = auth.pair((await readJson(req)).code);
      if (!token) throw new HttpError(401, 'That code is wrong or has expired. Restart Eris on your PC for a new one.');
      res.setHeader('Set-Cookie', `eris=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`);
      return res.end('{}');
    }

    if (!auth.check(/(?:^|;\s*)eris=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1])) throw new HttpError(401, 'Pair this phone first.');

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"hello"}\n\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (url.pathname === '/api/desktop' && req.method === 'GET') {
      const frame = await desktop(Number(url.searchParams.get('after')));
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(frame ? 200 : 204, frame ? { 'Content-Type': 'image/jpeg', 'X-Frame': frame.n } : {});
      return res.end(frame?.jpeg);
    }
    if (url.pathname === '/api/file' && ['GET', 'HEAD'].includes(req.method)) {
      const file = url.searchParams.get('path') ?? '';
      // Drive paths only: a network path would make Windows contact another computer.
      if (!/^[a-z]:[\\/]/i.test(file) || !MEDIA.test(file)) throw new HttpError(403, 'Eris only opens pictures, video and sound.');
      return sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()]);
    }

    const route = api[`${req.method} ${url.pathname}`];
    if (!route) throw new HttpError(404, 'Not found.');
    const result = await route(req.method === 'POST' ? await readJson(req, url.pathname === '/api/send' ? 12e6 : undefined) : null, url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(result ?? {}));
  }

  const server = http.createServer((req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    handle(req, res).catch((e) => {
      const status = e.status ?? (e instanceof UserError ? 409 : 500);
      if (status === 500) console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the PC. Check the Eris window there.' : e.message }));
    });
  });
  // Written only once this Eris owns the port, so a second start cannot lock the office out.
  server.on('listening', () => fs.writeFileSync(path.join(dir, 'office-key'), auth.officeKey()));
  return { server, auth, push };
}

function watchClips(root, push) {
  try {
    const check = createClipCheck(root, (message) => void push.send(message));
    setInterval(() => {
      try {
        check();
      } catch (e) {
        console.error('Clips not checked:', e.message);
      }
    }, 15_000);
    console.log(`Clip alerts:   ${root}`);
  } catch (e) {
    console.error('Clip alerts are off:', e.message);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.ERIS_PORT ?? 4777);
  const cwd = process.env.ERIS_CWD ?? os.homedir();
  const { server, auth, push } = createApp({
    sdk: await import('@anthropic-ai/claude-agent-sdk'),
    dir: process.env.ERIS_DIR ?? path.join(os.homedir(), '.eris'),
    cwd,
    clips: process.env.ERIS_CLIPS,
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? 'Eris is already running on this PC.' : e.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`\nEris is running for ${cwd}`);
    console.log(`On this PC:    http://localhost:${port}`);
    if (process.env.ERIS_CLIPS) watchClips(process.env.ERIS_CLIPS, push);
    console.log(`Pairing code:  ${auth.newCode().replace(/(....)/, '$1 ')}   (one use, 10 minutes)\n`);
  });
}
