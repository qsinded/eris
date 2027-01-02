import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createAuth } from '../lib/auth.js';
import { createChats } from '../lib/chats.js';
import { createClipCheck, listClips } from '../lib/clips.js';
import { createDesktop } from '../lib/desktop.js';
import { addMessage, fields, toolTitle } from '../lib/items.js';
import { createApp } from '../server.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eris-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const until = async (check) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail('timed out');
};

const ID = '00000000-0000-4000-8000-000000000001';

// Asks to run `del x`, then reports the decision it got.
function fakeSdk(log = []) {
  return {
    log,
    listSessions: async () => [],
    getSessionInfo: async () => undefined,
    getSessionMessages: async () => [],
    query({ prompt, options }) {
      log.push(options);
      const gen = (async function* () {
        for await (const m of prompt) {
          if (m.message.content === 'crash') throw new Error('boom');
          const d = await options.canUseTool('Bash', { command: 'del x' }, { requestId: 'r1', signal: new AbortController().signal });
          log.push(d);
          yield { type: 'assistant', uuid: 'a', message: { content: [{ type: 'text', text: d.behavior }] } };
          yield { type: 'result', subtype: 'success' };
        }
      })();
      gen.interrupt = async () => {};
      return gen;
    },
  };
}

test('pairing code: one use, expires, five tries, only a hash saved', () => {
  let t = 0;
  const file = path.join(dir, 'a.json');
  const auth = createAuth(file, () => t);
  let code = auth.newCode();
  const token = auth.pair(`${code.slice(0, 4)} ${code.slice(4)}`);
  assert.ok(auth.check(token));
  assert.equal(auth.pair(code), null);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
  assert.ok(createAuth(file).check(token));
  assert.ok(!auth.check('') && !auth.check('nope'));
  code = auth.newCode();
  t = 11 * 60_000;
  assert.equal(auth.pair(code), null);
  code = auth.newCode();
  for (let i = 0; i < 5; i++) auth.pair('x');
  assert.equal(auth.pair(code), null);
});

test('messages become items; noise and helpers are left out', () => {
  const items = [];
  addMessage(items, { type: 'user', uuid: '1', message: { content: 'hi<system-reminder>secret</system-reminder>' } });
  addMessage(items, { type: 'user', uuid: '2', message: { content: '<command-name>/x</command-name>' } });
  for (const content of ['Another Claude session sent a message:\n<agent-message from="a1">\n[Subagent hand-back] report', '<agent-message from="a1">\n[Subagent hand-back] report', '[Subagent hand-back] report', 'This session is being continued from a previous conversation that ran out', '[Image: original 10x10, displayed at 5x5']) {
    addMessage(items, { type: 'user', uuid: '2b', message: { content } });
  }
  addMessage(items, { type: 'assistant', uuid: '3', message: { content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: 'C:\\a\\b.txt' } }] } });
  addMessage(items, { type: 'assistant', uuid: '4', parent_tool_use_id: 'z', message: { content: [{ type: 'text', text: 'helper' }] } });
  addMessage(items, { type: 'user', uuid: '5', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'body' }] }] } });
  assert.deepEqual(items.map((i) => i.text ?? i.title), ['hi', 'Read b.txt']);
  assert.equal(items[1].state, 'done');
  assert.equal(items[1].output, 'body');
  assert.equal(toolTitle('mcp__clip-fixer__render', {}), 'clip-fixer: render');
});

test('an approval shows hidden characters and the whole input', () => {
  assert.deepEqual(fields({ c: '# tidy\rdel x\r\nok\t\u3164\u{e0041}' })[0].value, '# tidy\\u000ddel x\nok\t\\u3164\\u{e0041}');
  const long = 'x'.repeat(50_000);
  assert.deepEqual(fields({ command: 'a\u202eb', n: 1, long }).map((f) => f.value), ['a\\u202eb', '1', long]);
});

for (const [allow, expected] of [[true, 'allow'], [false, 'deny'], ['yes', 'deny'], [undefined, 'deny']]) {
  test(`answer ${allow} means ${expected}, and only once`, async () => {
    const events = [];
    const sdk = fakeSdk();
    const chats = createChats({ sdk, cwd: dir, emit: (e) => events.push(e), notify() {} });
    const id = await chats.send(ID, 'go').then(() => ID);
    await until(() => events.some((e) => e.type === 'pending'));
    assert.equal((await chats.open(id)).pending[0].fields[0].value, 'del x');
    assert.equal(sdk.log.length, 1, 'nothing runs while waiting');
    chats.answer(id, 'r1', { allow });
    assert.throws(() => chats.answer(id, 'r1', { allow: true }), /no longer waiting/);
    await until(() => events.some((e) => e.type === 'running' && !e.running));
    assert.equal(sdk.log[1].behavior, expected);
    assert.equal(sdk.log[0].permissionMode, 'auto');
    assert.equal(sdk.log[0].env.ANTHROPIC_API_KEY, undefined);
  });
}

test('a crash is reported and the chat can go on', async () => {
  const events = [];
  const chats = createChats({ sdk: fakeSdk(), cwd: dir, emit: (e) => events.push(e), notify() {} });
  const id = await chats.send(ID, 'crash').then(() => ID);
  await until(() => events.some((e) => e.item?.role === 'error'));
  await chats.send(id, 'go');
  await until(() => events.some((e) => e.type === 'pending'));
});

// A chat whose turns end only when told to, and whose process closes only when told to.
function manualSdk() {
  const runs = [];
  return {
    runs,
    getSessionInfo: async () => undefined,
    getSessionMessages: async () => [],
    query({ prompt, options }) {
      const out = [];
      let wake;
      const run = { got: [], stopped: [], id: options.sessionId ?? options.resume, say: (m) => (out.push(m), wake?.()), finish: () => run.say({ type: 'result', subtype: 'success' }) };
      runs.push(run);
      (async () => { for await (const m of prompt) run.got.push(m.message.content); })();
      const gen = (async function* () {
        for (;;) {
          while (out.length) { const m = out.shift(); if (m === 'exit') return; yield m; }
          await new Promise((r) => (wake = r));
        }
      })();
      return Object.assign(gen, { interrupt: async () => run.say({ type: 'result', subtype: 'error_during_execution' }), close() {}, stopTask: async (t) => run.stopped.push(t) });
    },
  };
}
const uuid = (n) => ID.slice(0, -1) + n;

test('a repeated message runs once, later ones wait, and Stop drops them', async () => {
  const sdk = manualSdk();
  const chats = createChats({ sdk, cwd: dir, emit() {}, notify() {} });
  await chats.send(ID, 'A', 'm1');
  await chats.send(ID, 'A', 'm1');
  await chats.send(ID, 'B', 'm2');
  await until(() => sdk.runs[0].got.length);
  assert.deepEqual(sdk.runs[0].got, ['A']);
  sdk.runs[0].finish();
  await until(() => sdk.runs[0].got.length === 2);
  assert.equal((await chats.open(ID)).running, true);
  await chats.send(ID, 'C', 'm3');
  await chats.stop(ID);
  await until(() => sdk.runs[0].got.length === 2);
  const view = await chats.open(ID);
  assert.equal(view.running, false);
  assert.match(view.items.at(-1).text, /were not run/);
  assert.deepEqual(sdk.runs[0].got, ['A', 'B']);
});

test('a closed chat cannot break its reopened copy; background work can be stopped', async () => {
  const sdk = manualSdk();
  const chats = createChats({ sdk, cwd: dir, emit() {}, notify() {} });
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await chats.send(uuid(n), 'x');
    sdk.runs.at(-1).say({ type: 'system', subtype: 'background_tasks_changed', tasks: n === 1 ? [] : [{ task_id: `t${n}` }] });
    sdk.runs.at(-1).finish();
    for (;;) { if (!(await chats.open(uuid(n))).running) break; await new Promise((r) => setTimeout(r, 2)); }
  }
  await chats.send(uuid(7), 'x'); // closes chat 1
  await chats.stop(uuid(2));
  assert.deepEqual(sdk.runs[1].stopped, ['t2']);
  await assert.rejects(chats.send(uuid(1), 'again'), /already working/);
  sdk.runs[1].say({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  await new Promise((r) => setTimeout(r, 10));
  await chats.send(uuid(1), 'again');
  sdk.runs[0].say('exit'); // the old process finally ends
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await chats.open(uuid(1))).running, true);
});

let app, port;
before(async () => {
  app = createApp({ sdk: fakeSdk(), dir: path.join(dir, 'app'), cwd: dir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
});
after(() => app.server.close());

const call = (method, url, { body, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const h = { host: `localhost:${port}`, origin: `http://localhost:${port}`, ...headers };
    const req = http.request({ port, method, path: url, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });

test('the server refuses strangers, other sites and Funnel', async () => {
  assert.equal((await call('GET', '/api/chats')).status, 401);
  assert.equal((await call('POST', '/api/send', { body: { text: 'x' } })).status, 401);
  assert.equal((await call('GET', '/', { headers: { host: 'evil.com' } })).status, 403);
  assert.equal((await call('POST', '/api/pair', { headers: { origin: 'https://evil.com' }, body: { code: '1' } })).status, 403);
  assert.equal((await call('GET', '/', { headers: { 'tailscale-funnel-request': '?1' } })).status, 403);
  assert.equal((await call('GET', '/..%5cserver.js')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/server.js')).status, 404);
});

test('a paired phone can list chats and open media, with ranges, and nothing else', async () => {
  const paired = await call('POST', '/api/pair', { body: { code: app.auth.newCode() } });
  const headers = { cookie: paired.headers['set-cookie'][0].split(';')[0] };
  assert.match(paired.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await call('GET', '/api/chats', { headers })).body, '[]');
  const pic = path.join(dir, 'p.png');
  fs.writeFileSync(pic, '0123456789');
  fs.writeFileSync(path.join(dir, 'k.txt'), 'secret');
  const get = (p, extra) => call('GET', `/api/file?path=${encodeURIComponent(p)}`, { headers: { ...headers, ...extra } });
  assert.equal((await get(pic)).body, '0123456789');
  const part = await get(pic, { range: 'bytes=2-4' });
  assert.deepEqual([part.status, part.body, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
  assert.equal((await get(pic, { range: 'bytes=-3' })).body, '789');
  assert.equal((await get(pic, { range: 'bytes=99-' })).status, 416);
  assert.equal((await get(path.join(dir, 'k.txt'))).status, 403);
  assert.equal((await get('\\\\evil\\share\\p.png')).status, 403);
  assert.equal((await get(path.join(dir, 'gone.png'))).status, 404);
  assert.equal((await call('POST', '/api/send', { headers, body: { text: '  ' } })).status, 400);

  // Pictures: saved on the PC, named in the message, and shown again from there.
  const { splitPictures } = await import('../public/text.js');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1_500_000, 7)]);
  const send = (pictures) => call('POST', '/api/send', { headers, body: { id: uuid(7), messageId: uuid(8), text: '', pictures } });
  assert.equal((await send(['PHNjcmlwdD4='])).status, 400);
  assert.equal((await send(Array(5).fill('/9j/'))).status, 400);
  assert.equal((await send('/9j/')).status, 400);
  assert.ok(!fs.existsSync(path.join(dir, 'app', 'pictures')));
  assert.equal((await send([jpeg.toString('base64')])).status, 200);
  const { items } = JSON.parse((await call('GET', `/api/chat?id=${uuid(7)}`, { headers })).body);
  const { words, files } = splitPictures(items[0].text);
  assert.equal(words, 'Look at this and help me.');
  assert.equal(files.length, 1);
  assert.ok(fs.readFileSync(files[0]).equals(jpeg));
  assert.equal((await get(files[0])).status, 200);
});

test('media paths in replies are found once, in Windows form', async () => {
  const { heard, mediaPaths, spoken } = await import('../public/text.js');
  assert.deepEqual(mediaPaths('Saved `C:\\My Clips\\a b.mp4` and /c/Users/x/p.png, again C:/My Clips/a b.mp4. Not https://x.com/c/y.png'), ['C:\\My Clips\\a b.mp4', 'C:\\Users\\x\\p.png']);
  assert.deepEqual(mediaPaths('Look (C:\\a\\done clips(claude)\\x.mp4) here'), ['C:\\a\\done clips(claude)\\x.mp4']);
  assert.deepEqual(spoken('**Done.** See [this](http://x.y).\n```\ncode\n```'), ['Done.', 'See this.', 'Code is on the screen.']);
  assert.equal(heard(' open aries, Aries and eris but not varieties '), 'open Eris, Eris and Eris but not varieties');
});

test('a new clip is reported once, when it has stopped growing', () => {
  const root = path.join(dir, 'clips');
  for (const d of ['Fortnite', 'Roblox', 'old versions', 'noisy']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const put = (f, text) => fs.writeFileSync(path.join(root, f), text);
  put('Fortnite/old.mp4', '1');
  const sent = [];
  const check = createClipCheck(root, (m) => sent.push(m.body));
  put('Fortnite/new.mp4', '1');
  check();
  put('Fortnite/new.mp4', '12');
  check();
  assert.deepEqual(sent, []);
  check();
  check();
  assert.deepEqual(sent, ['new.mp4 is ready in Fortnite. Tap to watch.']);
  fs.renameSync(path.join(root, 'Fortnite/new.mp4'), path.join(root, 'Roblox/new.mp4'));
  put('old versions/x.mp4', '1');
  put('noisy/y.mp4', '1');
  put('Roblox/SAMPLE_do_not_post_yet.mp4', '1');
  check();
  check();
  assert.equal(sent.length, 1);
});

test('clips are listed newest first with their own notes, without old versions', () => {
  const root = path.join(dir, 'library');
  for (const d of ['Roblox', 'Movies/robot', 'old versions']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const put = (f, text, at) => {
    fs.writeFileSync(path.join(root, f), text);
    if (at) fs.utimesSync(path.join(root, f), at, at);
  };
  put('Roblox/clip_1.mp4', '1', 100);
  put('Roblox/clip_2.mp4', '1', 300);
  put('Movies/robot/clip_1.mp4', '1', 200);
  put('old versions/clip_1.mp4', '1', 400);
  put('POSTS.md', '# x\r\n## clip_1.mp4 (20 s)\r\nTitle: Egg\r\nDescription: Fly\r\n\r\n## Roblox/clip_2.mp4 (9 s) - DO NOT POST: spoils it\r\nTitle: Pull\r\n');
  put('Movies/robot/POSTS.md', '## clip_1.mp4\n**Title:**\n```\nRobot\n```\n**Description:**\n```\nOne\nTwo\n```\n');
  assert.deepEqual(
    listClips(root).map((c) => [c.folder, c.name, c.title, c.description, c.blocked]),
    [['Roblox', 'clip_2.mp4', 'Pull', undefined, true], ['Movies', 'clip_1.mp4', 'Robot', 'One\nTwo', false], ['Roblox', 'clip_1.mp4', 'Egg', 'Fly', false]],
  );
});

test('the desktop sends only new pictures, stops when nobody looks, and says when it fails', async () => {
  const runs = [];
  const start = () => {
    const run = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => (run.killed = true) });
    runs.push(run);
    return run;
  };
  const frame = createDesktop({ start, wait: 30, idle: 80 });
  const jpeg = (n) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);

  const first = frame(0);
  runs[0].stdout.emit('data', jpeg(1).subarray(0, 4)); // cut in the middle of the end mark
  runs[0].stdout.emit('data', Buffer.concat([jpeg(1).subarray(4), jpeg(2)]));
  const got = await first;
  assert.deepEqual(got.jpeg, jpeg(2));
  assert.equal(await frame(got.n), null);
  assert.equal(runs.length, 1);

  await until(() => runs[0].killed);
  const again = frame(got.n);
  assert.equal(runs.length, 2);
  runs[1].emit('exit', 1);
  await assert.rejects(again, /locked/);
});
