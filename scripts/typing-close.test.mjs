import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = ['test','key'].join('-');
process.env.ORAC_SESSION_SECRET = 's'.repeat(32);
process.env.ORAC_ADMIN_PASSWORD = 'test-password';

const state = { id: 1, selected_game: 'typing', active_session_id: 'typing-session-1', screen: 'game' };
const session = { id: 'typing-session-1', game_type: 'typing', status: 'running' };
const round = {
  id: '11111111-1111-4111-8111-111111111111',
  session_id: session.id,
  round_no: 1,
  prompt: '테스트 문장',
  status: 'open',
  starts_at: new Date(Date.now() - 5000).toISOString(),
  ends_at: new Date(Date.now() + 25000).toISOString(),
  closed_at: null,
};
const answers = [{ answer:'테스트 문장', elapsed_ms:4200, is_correct:true, participant:{ name:'참가자', department:'R&D' } }];
let failImmediateSnapshot = false;
let rpcCalls = 0;

const ok = (body, status = 200) => new Response(body == null ? '' : JSON.stringify(body), {
  status,
  headers: { 'content-type':'application/json' },
});

global.fetch = async (url, options = {}) => {
  const endpoint = String(url).split('/rest/v1/')[1] || '';
  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  if (endpoint.startsWith('rds_settings?')) return ok([]);
  if (endpoint === 'rds_game_state?select=*&id=eq.1&limit=1') return ok([state]);
  if (endpoint.startsWith('rds_sessions?select=*&id=eq.typing-session-1')) return ok([session]);
  if (endpoint.startsWith('rds_typing_rounds?select=*&id=eq.') && endpoint.includes('session_id=eq.typing-session-1')) return ok([round]);
  if (endpoint === 'rpc/rds_close_typing_round' && method === 'POST') {
    rpcCalls += 1;
    assert.deepEqual(body, { p_round_id: round.id });
    round.status = 'closed';
    round.closed_at ||= new Date().toISOString();
    return ok({ ...round, has_winner:true });
  }
  if (endpoint.startsWith('rds_typing_answers?select=answer,elapsed_ms,is_correct,participant:')) {
    if (failImmediateSnapshot) return ok({ message:'temporary result read failure' }, 503);
    return ok(answers);
  }
  throw new Error(`Unhandled mock DB request: ${method} ${endpoint}`);
};

const { handler } = await import('../netlify/functions/game.mjs?typing-close-regression');
async function call(action, { body, cookie = '' } = {}) {
  const response = await handler({
    queryStringParameters: { action },
    httpMethod: 'POST',
    headers: cookie ? { cookie } : {},
    body: JSON.stringify(body || {}),
  });
  return { ...response, json:JSON.parse(response.body) };
}
const login = await call('admin-login', { body:{ password:'test-password' } });
const cookie = login.headers['set-cookie'].split(';')[0];

test('round close is atomic and returns a result snapshot in the action response', async () => {
  failImmediateSnapshot = false;
  round.status = 'open';
  round.closed_at = null;
  const response = await call('close-typing', { body:{ roundId:round.id }, cookie });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.round.status, 'closed');
  assert.equal(response.json.typingTiming.phase, 'result');
  assert.equal(response.json.typingTiming.remainingMs, 0);
  assert.deepEqual(response.json.answers, answers);
  assert.equal(response.json.pendingResultSync, false);
  assert.equal(round.status, 'closed');
  assert.equal(rpcCalls, 1);
});

test('a post-close result read failure does not undo or report failure for the closed round', async () => {
  failImmediateSnapshot = true;
  round.status = 'open';
  round.closed_at = null;
  const originalConsoleError = console.error;
  console.error = () => {};
  let response;
  try {
    response = await call('close-typing', { body:{ roundId:round.id }, cookie });
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(response.statusCode, 200);
  assert.equal(response.json.round.status, 'closed');
  assert.equal(response.json.typingTiming.phase, 'result');
  assert.deepEqual(response.json.answers, []);
  assert.equal(response.json.pendingResultSync, true);
  assert.equal(round.status, 'closed');
  assert.equal(rpcCalls, 2);
});
