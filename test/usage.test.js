import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { createUsage } from '../lib/usage.js';

const fake = (answer) => {
  const sdk = { asked: 0, closed: 0, listSessions: async () => [{ sessionId: 'a', summary: 'Old title' }, { sessionId: 'b', summary: 'Clips' }] };
  sdk.query = () => ({
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => (sdk.asked++, answer()),
    close: () => sdk.closed++,
  });
  return sdk;
};
const at = '2027-01-09T06:00:00+00:00';

test('usage lists only the limits the plan has, and asks Claude once a minute', async () => {
  const sdk = fake(() => ({ rate_limits: { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 28, resets_at: at }, seven_day_opus: null, model_scoped: [{ display_name: 'Fable', utilization: 3, resets_at: at }] } }));
  const { limits } = createUsage({ sdk });
  const [a] = await Promise.all([limits(), limits()]);
  assert.deepEqual(a.map((l) => [l.name, l.percent, l.resets]), [['5-hour limit', 0, null], ['This week, all models', 28, Date.parse(at)], ['This week, Fable', 3, Date.parse(at)]]);
  assert.deepEqual([sdk.asked, sdk.closed], [1, 1]);
});

test('usage is split by chat inside each window, with agent names', async () => {
  const step = 300_000;
  const five = '2027-01-04T10:00:00+00:00';
  const when = (time) => Date.parse(time) / step;
  const id = (s) => `sha256_${crypto.createHash('sha256').update(s).digest('hex')}`;
  const sessions = [
    { session_id: id('a'), usage: [[when('2027-01-01T00:00:00Z'), 999], [when('2027-01-03T00:00:00Z'), 50], [when('2027-01-04T05:00:00Z'), 10]] },
    { session_id: id('b'), usage: [[when('2027-01-04T04:55:00Z'), 20]] },
    { session_id: id('gone'), usage: [[when('2027-01-04T09:00:00Z'), 30]] },
  ];
  const sdk = fake(() => ({
    rate_limits: { five_hour: { resets_at: five }, seven_day: { resets_at: at }, seven_day_breakdown: { rows: [{ key: 'chat', display_name: 'Chats', percent: 0 }, { key: 'claude_code', display_name: 'Claude Code', percent: 100 }] } },
    behaviors: { session_usage: { bucket_ms: step, sessions } },
  }));
  const agents = { get: (chat) => (chat === 'a' ? { name: 'story' } : undefined) };
  const parts = await createUsage({ sdk, agents }).parts();
  assert.deepEqual(parts.map((p) => [p.limit, p.rows.map((r) => [r.name, Math.round(r.percent)])]), [
    ['5-hour limit', [['story', 25], ['Other chats', 75]]],
    ['This week, all models', [['Claude Code in the terminal', 100]]],
    ['This week, all models', [['story', 55], ['Clips', 18], ['Other chats', 27]]],
  ]);
});

test('usage says so when Claude Code does not share it, and closes it', async () => {
  for (const answer of [() => ({ rate_limits: null }), () => { throw new Error('gone'); }, () => new Promise(() => {})]) {
    const sdk = fake(answer);
    const usage = createUsage({ sdk, wait: 20 });
    await assert.rejects(usage.limits(), /did not share your usage/);
    await assert.rejects(usage.parts(), /did not share what used it/);
    assert.equal(sdk.closed, 2);
  }
});
