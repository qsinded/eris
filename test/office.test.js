import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createAgents } from '../lib/agents.js';
import { createChats } from '../lib/chats.js';
import { createApp } from '../server.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eris-office-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const tick = () => new Promise((r) => setTimeout(r, 10));
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;

// Turns end only when told to. Each run can use the tools it was given.
function fakeSdk() {
  const runs = [];
  return {
    runs,
    listSessions: async () => [],
    getSessionInfo: async () => undefined,
    getSessionMessages: async () => [],
    tool: (name, description, schema, handler) => ({ name, handler }),
    createSdkMcpServer: (o) => o,
    query({ prompt, options }) {
      const out = [];
      let wake;
      const run = {
        got: [],
        options,
        finish: () => (out.push({ type: 'result', subtype: 'success' }), wake?.()),
        use: (name, input) => options.mcpServers.office.tools.find((t) => t.name === name).handler(input),
      };
      runs.push(run);
      (async () => { for await (const m of prompt) run.got.push(m); })();
      const gen = (async function* () {
        for (;;) {
          while (out.length) yield out.shift();
          await new Promise((r) => (wake = r));
        }
      })();
      return Object.assign(gen, { interrupt: async () => {}, close: () => (run.closed = true) });
    },
  };
}

let n = 0;
function office() {
  const agents = createAgents(path.join(dir, `office-${n++}.json`));
  const render = agents.add({ name: 'render', job: 'Render clips' });
  const review = agents.add({ name: 'review', job: '' });
  const sdk = fakeSdk();
  const events = [];
  const chats = createChats({ sdk, cwd: dir, agents, emit: (e) => events.push(e), notify() {} });
  return { agents, render, review, sdk, chats, events };
}

test('agents are saved, and bad or repeated names are refused', () => {
  const file = path.join(dir, 'a.json');
  const agents = createAgents(file);
  const a = agents.add({ name: ' Render ', job: 'x' });
  assert.equal(a.name, 'Render');
  assert.throws(() => agents.add({ name: 'render' }), /already/);
  for (const name of ['', 'x'.repeat(25), 'a"b', 'a\nb', undefined]) assert.throws(() => agents.add({ name }), /name/i);
  assert.throws(() => agents.add({ name: 'copy', chat: a.id }), /already/);
  assert.throws(() => agents.add({ name: 'bad', chat: '../x' }), /chat/);
  assert.equal(agents.add({ name: 'old', chat: id(5) }).id, id(5));
  assert.deepEqual(createAgents(file).list().map((x) => x.name), ['Render', 'old']);
  agents.remove(a.id);
  assert.deepEqual(createAgents(file).list().map((x) => x.name), ['old']);
});

test('a message between agents arrives as an agent message, never as the owner', async () => {
  const { render, review, sdk, chats } = office();
  await chats.send(render.id, 'go');
  await tick();
  assert.equal(sdk.runs[0].got[0].origin.kind, 'human');
  assert.match(sdk.runs[0].options.systemPrompt.append, /Render clips/);
  assert.match((await sdk.runs[0].use('list_agents', {})).content[0].text, /review/);
  const sent = await sdk.runs[0].use('message_agent', { to: 'Review', message: 'check this' });
  assert.ok(!sent.isError);
  await tick();
  const got = sdk.runs[1].got[0];
  assert.deepEqual(got.origin, { kind: 'peer', from: 'render', name: 'render' });
  assert.equal(got.message.content, '[Message from agent "render"]\ncheck this');
  assert.equal((await chats.open(review.id)).items[0].text, got.message.content);
  assert.ok((await sdk.runs[0].use('message_agent', { to: 'nobody', message: 'x' })).isError);
  assert.ok((await sdk.runs[0].use('message_agent', { to: 'render', message: 'x' })).isError);
});

test('agents stop after 6 messages between them, until the owner writes again', async () => {
  const { render, sdk, chats } = office();
  await chats.send(render.id, 'go');
  await tick();
  let sent = 0;
  for (let i = 0; i < 10; i++) {
    const [me, other] = i % 2 ? [sdk.runs[1], 'render'] : [sdk.runs[0], 'review'];
    const r = await me.use('message_agent', { to: other, message: `m${i}` });
    if (r.isError) break;
    sent++;
    me.finish();
    await tick();
  }
  assert.equal(sent, 6);
  assert.match((await chats.open(render.id)).items.at(-1).text, /wait/i);
  await chats.send(render.id, 'go on');
  sdk.runs[0].finish();
  await tick();
  assert.ok(!(await sdk.runs[0].use('message_agent', { to: 'review', message: 'again' })).isError);
});

test('messages from agents wait in line behind a busy agent and keep their sender', async () => {
  const { agents, render, review, sdk, chats } = office();
  const edit = agents.add({ name: 'edit' });
  await chats.send(review.id, 'busy');
  await chats.send(render.id, 'go');
  await chats.send(edit.id, 'go');
  await tick();
  await sdk.runs[1].use('message_agent', { to: 'review', message: 'one' });
  await sdk.runs[2].use('message_agent', { to: 'review', message: 'two' });
  await tick();
  assert.equal(sdk.runs[0].got.length, 1);
  sdk.runs[0].finish();
  await tick();
  sdk.runs[0].finish();
  await tick();
  assert.deepEqual(sdk.runs[0].got.map((m) => m.origin.from), [undefined, 'render', 'edit']);
});

test('an idle agent sleeps and wakes; a working one and a plain chat do not sleep', async () => {
  const { render, review, sdk, chats } = office();
  for (const c of [render.id, review.id, id(7)]) await chats.send(c, 'go');
  await tick();
  sdk.runs[0].finish();
  sdk.runs[2].finish();
  await tick();
  chats.sleepIdle(60_000);
  assert.ok(!sdk.runs[0].closed);
  chats.sleepIdle(-1);
  assert.deepEqual(sdk.runs.map((r) => !!r.closed), [true, false, false]);
  await chats.send(render.id, 'again');
  assert.equal(sdk.runs.length, 4);
});

test('a chat that was open before it got a table gets its tools on the next message', async () => {
  const { agents, sdk, chats } = office();
  await chats.send(id(8), 'go');
  await tick();
  assert.equal(sdk.runs[0].options.mcpServers, undefined);
  sdk.runs[0].finish();
  await tick();
  agents.add({ name: 'late', chat: id(8) });
  await chats.send(id(8), 'hi');
  assert.ok(sdk.runs[0].closed);
  assert.ok(sdk.runs[1].options.mcpServers.office);
});

test('a new job is saved, and an open agent gets it on its next message when it is free', async () => {
  const { agents, render, sdk, chats } = office();
  await chats.send(render.id, 'go');
  await tick();
  agents.setJob(render.id, ' Cut trailers ');
  assert.equal(agents.get(render.id).job, 'Cut trailers');
  assert.equal(agents.get(render.id).name, 'render');
  await chats.send(render.id, 'while busy');
  assert.ok(!sdk.runs[0].closed);
  sdk.runs[0].finish();
  await tick();
  sdk.runs[0].finish();
  await tick();
  await chats.send(render.id, 'next');
  assert.ok(sdk.runs[0].closed);
  assert.match(sdk.runs[1].options.systemPrompt.append, /Cut trailers/);
  sdk.runs[1].finish();
  await tick();
  await chats.send(render.id, 'again');
  assert.equal(sdk.runs.length, 2);
  assert.throws(() => agents.setJob(id(6), 'x'), /table/);
});

test('the office window uses its key file, and a working agent cannot be removed', async () => {
  const data = path.join(dir, 'app');
  const sdk = fakeSdk();
  const app = createApp({ sdk, dir: data, cwd: dir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const key = fs.readFileSync(path.join(data, 'office-key'), 'utf8');
  const call = (method, url, body, cookie = `eris=${key}`) =>
    new Promise((resolve, reject) => {
      const req = http.request({ port, method, path: url, headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, cookie } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c)).on('end', () => resolve({ status: res.statusCode, body: text && JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  assert.equal((await call('GET', '/api/agents', null, 'eris=wrong')).status, 401);
  assert.deepEqual((await call('GET', '/api/agents')).body, []);
  const added = (await call('POST', '/api/agents', { name: 'test', job: 'Test it' })).body;
  assert.equal((await call('POST', '/api/agents', { name: 'TEST' })).status, 409);
  assert.equal((await call('POST', '/api/agents/job', { id: added.id, job: 'New' })).status, 200);
  assert.equal((await call('GET', '/api/agents')).body[0].job, 'New');
  await call('POST', '/api/send', { id: added.id, messageId: id(9), text: 'go' });
  assert.equal((await call('POST', '/api/agents/remove', { id: added.id })).status, 409);
  await tick();
  sdk.runs[0].finish();
  await tick();
  assert.equal((await call('POST', '/api/agents/remove', { id: added.id })).status, 200);
  assert.ok(sdk.runs[0].closed);
  assert.deepEqual((await call('GET', '/api/agents')).body, []);
  app.server.close();
});
