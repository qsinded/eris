import assert from 'node:assert/strict';
import test from 'node:test';
import { dictate } from '../public/mic.js';

function setup() {
  const s = { text: 'typed', visible: true, starts: 0, ended: [] };
  const rec = { start: () => s.starts++, stop: () => rec.onend(), abort: () => rec.onend() };
  const mic = dictate(rec, { read: () => s.text, write: (t) => (s.text = t), visible: () => s.visible, done: (e) => s.ended.push(e) });
  const say = (t) => rec.onresult?.({ results: [[{ transcript: t }]] });
  return { s, rec, mic, say };
}

test('pauses keep the mic on and keep every sentence until it is tapped off', () => {
  const { s, rec, mic, say } = setup();
  say('first thought');
  rec.onend();
  rec.onerror({ error: 'no-speech' });
  rec.onend();
  say('second');
  say('second thought');
  assert.equal(s.text, 'typed first thought second thought');
  assert.equal(s.starts, 3);
  assert.deepEqual(s.ended, []);
  mic.stop();
  assert.equal(s.starts, 3);
  assert.deepEqual(s.ended, [undefined]);
});

test('a real failure, a hidden app and sending all end it', () => {
  const a = setup();
  a.rec.onerror({ error: 'not-allowed' });
  a.rec.onend();
  assert.deepEqual(a.s.ended, ['not-allowed']);
  const b = setup();
  b.s.visible = false;
  b.rec.onend();
  assert.equal(b.s.ended.length, 1);
  const c = setup();
  c.mic.cancel();
  c.say('late words');
  assert.equal(c.s.text, 'typed');
  assert.equal(c.s.ended.length, 1);
});
