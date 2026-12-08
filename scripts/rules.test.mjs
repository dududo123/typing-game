import test from 'node:test';
import assert from 'node:assert/strict';

function score(participants, votes, questionCount = 7) {
  const scores = new Map(participants.map(id => [id, 0]));
  for (let i = 0; i < questionCount; i++) {
    const q = votes.filter(v => v.question === i);
    const a = q.filter(v => v.choice === 'A').length;
    const b = q.length - a;
    const scoring = a === b ? new Set(['A', 'B']) : new Set([a > b ? 'A' : 'B']);
    q.forEach(v => { if (scoring.has(v.choice)) scores.set(v.id, scores.get(v.id) + 1); });
  }
  return scores;
}

function unresolvedTopThreeTie(entries) {
  const ranked = [...entries].sort((a, b) => b.score - a.score || b.tiePoints - a.tiePoints);
  let start = 0;
  while (start < ranked.length && start < 3) {
    let end = start + 1;
    while (end < ranked.length && ranked[end].score === ranked[start].score && ranked[end].tiePoints === ranked[start].tiePoints) end++;
    if (end - start > 1) return ranked.slice(start, end).map(x => x.id);
    start = end;
  }
  return [];
}

function applyTieVote(candidateIds, points, votes) {
  const a = votes.filter(v => v.choice === 'A').length;
  const b = votes.length - a;
  const scoring = a === b ? new Set(['A', 'B']) : new Set([a > b ? 'A' : 'B']);
  const candidates = new Set(candidateIds);
  for (const vote of votes) if (candidates.has(vote.id) && scoring.has(vote.choice)) points[vote.id] = (points[vote.id] || 0) + 1;
  return points;
}

test('majority earns one point and non-response earns zero', () => {
  const result = score(['p1', 'p2', 'p3', 'p4'], [
    { id: 'p1', question: 0, choice: 'A' }, { id: 'p2', question: 0, choice: 'A' }, { id: 'p3', question: 0, choice: 'B' },
  ], 1);
  assert.deepEqual(Object.fromEntries(result), { p1: 1, p2: 1, p3: 0, p4: 0 });
});

test('exact tie gives one point to both responding sides', () => {
  const result = score(['p1', 'p2', 'p3'], [
    { id: 'p1', question: 0, choice: 'A' }, { id: 'p2', question: 0, choice: 'B' },
  ], 1);
  assert.deepEqual(Object.fromEntries(result), { p1: 1, p2: 1, p3: 0 });
});

test('a tie anywhere inside the top three requests an extra question', () => {
  assert.deepEqual(unresolvedTopThreeTie([
    { id: 'a', score: 7, tiePoints: 0 }, { id: 'b', score: 6, tiePoints: 0 },
    { id: 'c', score: 5, tiePoints: 0 }, { id: 'd', score: 5, tiePoints: 0 }, { id: 'e', score: 4, tiePoints: 0 },
  ]), ['c', 'd']);
  assert.deepEqual(unresolvedTopThreeTie([
    { id: 'a', score: 7, tiePoints: 0 }, { id: 'b', score: 7, tiePoints: 0 }, { id: 'c', score: 6, tiePoints: 0 },
  ]), ['a', 'b']);
});

test('everyone votes but only current tied candidates receive tie points', () => {
  const points = applyTieVote(['c', 'd'], {}, [
    { id: 'a', choice: 'A' }, { id: 'b', choice: 'A' }, { id: 'c', choice: 'A' }, { id: 'd', choice: 'B' },
  ]);
  assert.deepEqual(points, { c: 1 });
});

test('tie points resolve the top-three order without random selection', () => {
  assert.deepEqual(unresolvedTopThreeTie([
    { id: 'a', score: 7, tiePoints: 0 }, { id: 'b', score: 6, tiePoints: 0 },
    { id: 'c', score: 5, tiePoints: 1 }, { id: 'd', score: 5, tiePoints: 0 },
  ]), []);
});
