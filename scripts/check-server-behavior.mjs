import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { handler } from '../netlify/functions/game.mjs';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'local-test-placeholder-not-a-real-key';
process.env.ORAC_ADMIN_PASSWORD = 'initial-password';
process.env.ORAC_SESSION_SECRET = 'local-test-placeholder-value-not-secret';

const state = { id: 1, phase: 'waiting', current_round_id: null, updated_at: new Date().toISOString() };
const settings = new Map();
const participants = [];
const sessions = [];
const rounds = [];
const submissions = [];
let participantSeq = 0;
let submissionSeq = 0;

const filtered = (rows, params) => rows.filter(row => {
  for (const [key, raw] of params) {
    if (key === 'select' || key === 'order' || key === 'limit') continue;
    if (raw.startsWith('eq.') && String(row[key]) !== raw.slice(3)) return false;
  }
  return true;
});

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

global.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const table = decodeURIComponent(url.pathname.split('/').pop());
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  const params = url.searchParams;

  if (table === 'orac_settings') {
    if (method === 'GET') {
      const key = (params.get('key') || '').replace(/^eq\./, '');
      return jsonResponse(settings.has(key) ? [{ value: settings.get(key) }] : []);
    }
    if (method === 'POST') {
      settings.set(body.key, body.value);
      return jsonResponse([body]);
    }
  }
  if (table === 'orac_game_state') return jsonResponse([state]);
  if (table === 'orac_participants') {
    if (method === 'HEAD') { const rows = filtered(participants, params); return new Response(null, { status: 200, headers: { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` } }); }
    if (method === 'GET') return jsonResponse(filtered(participants, params));
    if (method === 'POST') {
      const row = { id: `person-${++participantSeq}`, created_at: new Date().toISOString(), ...body };
      participants.push(row);
      return jsonResponse([row]);
    }
  }
  if (table === 'orac_participant_sessions' && method === 'POST') {
    sessions.push(body);
    return jsonResponse([body]);
  }
  if (table === 'orac_participant_sessions' && method === 'GET') return jsonResponse(filtered(sessions, params));
  if (table === 'orac_rounds' && method === 'GET') return jsonResponse(filtered(rounds, params));
  if (table === 'orac_submissions' && method === 'HEAD') { const rows = filtered(submissions, params); return new Response(null, { status: 200, headers: { 'Content-Range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` } }); }
  if (table === 'orac_submissions' && method === 'GET') return jsonResponse(filtered(submissions, params));
  if (table === 'orac_submissions' && method === 'POST') {
    const row = { id: ++submissionSeq, created_at: new Date().toISOString(), ...body };
    submissions.push(row);
    return jsonResponse([row]);
  }
  throw new Error(`Unhandled mock request: ${method} ${table} ${url.search}`);
};

async function call(action, payload = {}) {
  const result = await handler({ httpMethod: 'POST', body: JSON.stringify({ action, ...payload }) });
  const body = JSON.parse(result.body);
  assert.equal(result.statusCode, 200, `${action}: ${result.body}`);
  assert.equal(body.ok, true, `${action}: ${result.body}`);
  return body;
}

const login = await call('adminLogin', { password: 'initial-password' });
const questions = Array.from({ length: 10 }, (_, index) => `${index + 1}번 새 문제`);
const updated = await call('updateQuestions', { adminToken: login.adminToken, questions });
assert.deepEqual(updated.prompts, questions);
assert.deepEqual(JSON.parse(settings.get('game_prompts')), questions);

const changed = await call('changePassword', {
  adminToken: login.adminToken,
  currentPassword: 'initial-password',
  newPassword: 'x'
});
assert.ok(changed.adminToken, '한 글자 비밀번호 변경도 규칙 없이 허용되어야 합니다.');

// Use the new admin session for any later request; the password version changed above.
const registration = await call('register', { department: '테스트부서', employeeNo: 'TEST-01', name: '오락' });
const person = participants[0];
assert.equal(person.token_hash, crypto.createHash('sha256').update(registration.participantToken).digest('hex'));
state.phase = 'active';
state.current_round_id = 'round-1';
rounds.push({ id: 'round-1', round_no: 1, prompt_text: questions[0], started_at: new Date(Date.now() - 4321).toISOString(), status: 'active' });
const status = await call('status');
assert.equal(status.phase, 'active');
assert.equal(status.round.id, 'round-1');
assert.equal('prompt' in status.round, false, '경량 상태 확인은 라운드 상세를 다시 조회하지 않아야 합니다.');
const submitted = await call('submit', {
  participantToken: registration.participantToken,
  roundId: 'round-1',
  answer: questions[0],
  clientElapsedMs: 2600
});
assert.equal(submitted.elapsedMs, 2600, '네트워크 대기 시간이 아니라 제출 버튼을 누른 순간을 기록해야 합니다.');
const publicState = await call('state', { participantToken: registration.participantToken });
assert.deepEqual(publicState.mine, { elapsedMs: 2600 });
assert.equal('feed' in publicState, false, '참가자 상태에는 전체 접수 현황이 없어야 합니다.');
assert.equal('rank' in publicState.mine, false, '참가자 상태에는 접수 순위가 없어야 합니다.');
const pulse = await call('adminPulse', { adminToken: changed.adminToken });
assert.equal(pulse.participantCount, 1);
assert.equal(pulse.submissionCount, 1);
assert.equal(pulse.currentRoundId, 'round-1');

console.log('server behavior checks passed');
