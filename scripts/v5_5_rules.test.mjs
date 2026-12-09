import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'test-key';
process.env.ORAC_SESSION_SECRET = 's'.repeat(32);
process.env.ORAC_ADMIN_PASSWORD = 'test-password';

const { quizOutcomeFromLeaderboard, typingRoundPhase, typingElapsedMs } = await import('../netlify/functions/game.mjs?v5-5-rules');

test('an open typing round remains active after the former 30-second limit', () => {
  const round = { status:'open', starts_at:'2026-12-08T00:00:00.000Z', ends_at:'2026-12-08T00:00:30.000Z' };
  const now = Date.parse('2026-12-08T02:00:00.000Z');
  assert.equal(typingRoundPhase(round, now), 'typing');
  assert.equal(typingElapsedMs(round, now), 7_200_000);
  assert.equal(typingRoundPhase({ ...round, status:'closed' }, now), 'result');
});

test('quiz awards only two places when the top two are resolved', () => {
  const rows = [
    { id:'a', name:'A', score:10 },
    { id:'b', name:'B', score:10 },
    { id:'c', name:'C', score:9 },
  ];
  const outcome = quizOutcomeFromLeaderboard(rows);
  assert.deepEqual(outcome.winners.map(row => row.id), ['a','b']);
  assert.deepEqual(outcome.tieCandidates, []);
  assert.equal(outcome.tieSlots, 0);
});

test('a tie crossing the second-place cutoff is left for rock-paper-scissors', () => {
  const rows = [
    { id:'a', name:'A', score:10 },
    { id:'b', name:'B', score:9 },
    { id:'c', name:'C', score:9 },
    { id:'d', name:'D', score:8 },
  ];
  const outcome = quizOutcomeFromLeaderboard(rows);
  assert.deepEqual(outcome.winners.map(row => row.id), ['a']);
  assert.deepEqual(outcome.tieCandidates.map(row => row.id), ['b','c']);
  assert.equal(outcome.tieSlots, 1);
});

test('a three-way tie for both prize places calls all tied participants forward', () => {
  const rows = [
    { id:'a', name:'A', score:10 },
    { id:'b', name:'B', score:10 },
    { id:'c', name:'C', score:10 },
  ];
  const outcome = quizOutcomeFromLeaderboard(rows);
  assert.deepEqual(outcome.winners, []);
  assert.deepEqual(outcome.tieCandidates.map(row => row.id), ['a','b','c']);
  assert.equal(outcome.tieSlots, 2);
});
