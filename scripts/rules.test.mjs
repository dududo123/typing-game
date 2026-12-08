import test from 'node:test';
import assert from 'node:assert/strict';

function score(participants, votes, questionCount = 7) {
  const scores = new Map(participants.map(id => [id, 0]));
  for (let i = 0; i < questionCount; i++) {
    const q = votes.filter(v => v.question === i);
    const a = q.filter(v => v.choice === 'A').length;
    const b = q.length - a;
    const scoring = a === b ? new Set(['A','B']) : new Set([a > b ? 'A' : 'B']);
    q.forEach(v => { if (scoring.has(v.choice)) scores.set(v.id, scores.get(v.id) + 1); });
  }
  return scores;
}
function selectTopThree(entries, random = () => 0) {
  const groups = new Map();
  entries.forEach(e => { if (!groups.has(e.score)) groups.set(e.score, []); groups.get(e.score).push(e); });
  const winners = [];
  for (const score of [...groups.keys()].sort((a,b)=>b-a)) {
    const group = [...groups.get(score)].sort((a,b)=>random(a,b));
    winners.push(...group.slice(0, 3 - winners.length));
    if (winners.length === 3) break;
  }
  return winners;
}

test('majority earns one point and non-response earns zero', () => {
  const result = score(['p1','p2','p3','p4'], [
    {id:'p1',question:0,choice:'A'},{id:'p2',question:0,choice:'A'},{id:'p3',question:0,choice:'B'}
  ], 1);
  assert.deepEqual(Object.fromEntries(result), {p1:1,p2:1,p3:0,p4:0});
});

test('exact tie gives one point to both responding sides', () => {
  const result = score(['p1','p2','p3'], [
    {id:'p1',question:0,choice:'A'},{id:'p2',question:0,choice:'B'}
  ], 1);
  assert.deepEqual(Object.fromEntries(result), {p1:1,p2:1,p3:0});
});

test('winner selection is unique and cuts only inside tied score group', () => {
  const result = selectTopThree([
    {id:'a',score:7},{id:'b',score:6},{id:'c',score:5},{id:'d',score:5},{id:'e',score:4}
  ]);
  assert.equal(result.length, 3);
  assert.deepEqual(result.slice(0,2).map(x=>x.id), ['a','b']);
  assert.ok(['c','d'].includes(result[2].id));
  assert.equal(new Set(result.map(x=>x.id)).size, 3);
});
