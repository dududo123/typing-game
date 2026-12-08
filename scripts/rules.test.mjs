import test from 'node:test';
import assert from 'node:assert/strict';

function score(participants, votes, questionCount = 10) {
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
function cutoffTie(entries) {
  const ranked = [...entries].sort((a,b)=>b.score-a.score||b.tiePoints-a.tiePoints);
  if (ranked.length <= 3) return [];
  const cutoff = ranked[2];
  const tied = ranked.filter(p=>p.score===cutoff.score&&p.tiePoints===cutoff.tiePoints);
  return ranked.slice(3).some(p=>p.score===cutoff.score&&p.tiePoints===cutoff.tiePoints) ? tied.map(p=>p.id) : [];
}
function applyTieVote(candidateIds, points, votes) {
  const a=votes.filter(v=>v.choice==='A').length,b=votes.length-a;
  const scoring=a===b?new Set(['A','B']):new Set([a>b?'A':'B']);
  const candidates=new Set(candidateIds);
  for(const vote of votes) if(candidates.has(vote.id)&&scoring.has(vote.choice)) points[vote.id]=(points[vote.id]||0)+1;
  return points;
}
function quizScore(order, answers) { return answers.filter(a=>a.question!==0&&order[a.question]?.answer===a.choice).length; }
function typingPhase(round, now) {
  const starts = Date.parse(round.starts_at), ends = Date.parse(round.ends_at);
  if (round.status === 'closed') return 'result';
  if (now < starts) return 'countdown';
  if (now <= ends) return 'typing';
  return 'awaiting_close';
}

test('10-question majority scoring and non-response',()=>{
  const result=score(['p1','p2','p3'],[{id:'p1',question:0,choice:'A'},{id:'p2',question:0,choice:'A'},{id:'p3',question:0,choice:'B'}]);
  assert.deepEqual(Object.fromEntries(result),{p1:1,p2:1,p3:0});
});
test('exact tie gives both responding sides one point',()=>{
  const result=score(['p1','p2'],[{id:'p1',question:0,choice:'A'},{id:'p2',question:0,choice:'B'}],1);
  assert.deepEqual(Object.fromEntries(result),{p1:1,p2:1});
});
test('only a tie crossing the third-place cutoff starts tie-break',()=>{
  assert.deepEqual(cutoffTie([{id:'a',score:9,tiePoints:0},{id:'b',score:8,tiePoints:0},{id:'c',score:7,tiePoints:0},{id:'d',score:7,tiePoints:0}]),['c','d']);
  assert.deepEqual(cutoffTie([{id:'a',score:9,tiePoints:0},{id:'b',score:9,tiePoints:0},{id:'c',score:9,tiePoints:0},{id:'d',score:8,tiePoints:0}]),[]);
});
test('everyone can vote but only cutoff candidates get tie points',()=>{
  assert.deepEqual(applyTieVote(['c','d'],{},[{id:'a',choice:'A'},{id:'c',choice:'A'},{id:'d',choice:'B'}]),{c:1});
});
test('quiz score excludes question 1 practice answer',()=>{
  assert.equal(quizScore([{answer:'O'},{answer:'X'}],[{question:0,choice:'O'},{question:1,choice:'X'}]),1);
  assert.equal(quizScore([{answer:'O'},{answer:'X'}],[{question:0,choice:'O'},{question:1,choice:'O'}]),0);
});
test('typing round exposes the same three-second countdown and closed result phase',()=>{
  const start=Date.parse('2026-12-08T06:00:03.000Z');
  const round={status:'open',starts_at:'2026-12-08T06:00:03.000Z',ends_at:'2026-12-08T06:00:33.000Z'};
  assert.equal(typingPhase(round,start-2500),'countdown');
  assert.equal(typingPhase(round,start+10),'typing');
  assert.equal(typingPhase({...round,status:'closed'},start+1000),'result');
});
