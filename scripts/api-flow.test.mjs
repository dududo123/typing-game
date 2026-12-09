import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SECRET_KEY = ['test','key'].join('-');
process.env.ORAC_SESSION_SECRET = 's'.repeat(32);
process.env.ORAC_ADMIN_PASSWORD = 'test-password';

const state = { id: 1, selected_game: 'quiz', active_session_id: null, screen: 'waiting' };
const sessions = new Map();
const questions = Array.from({ length: 11 }, (_, index) => ({
  id: index + 1,
  prompt: index === 0 ? 'R&D본부의 점심시간은 12:30~13:31이다.' : `문제 ${index + 1}`,
  answer: index === 0 ? 'X' : 'O',
  explanation: index === 0 ? '연습문제 해설' : `문제 ${index + 1} 해설`,
  media_url: index === 1 ? '/assets/quiz-face-parts-v5-4.webp' : null,
  sort_order: index + 1,
}));
let insertedSession = null;

const ok = (body, status = 200) => new Response(body === null ? '' : JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

global.fetch = async (url, options = {}) => {
  const endpoint = String(url).split('/rest/v1/')[1] || '';
  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;

  if (endpoint.startsWith('rds_settings?')) return ok([]);
  if (endpoint.startsWith('rds_questions?') && endpoint.includes('category=eq.quiz')) return ok(questions);
  if (endpoint === 'rds_sessions' && method === 'POST') {
    insertedSession = { id: 'quiz-session-1', ...body };
    sessions.set(insertedSession.id, insertedSession);
    return ok([insertedSession]);
  }
  if (endpoint.startsWith('rds_sessions?select=') && endpoint.includes('id=eq.')) {
    const id = decodeURIComponent(endpoint.match(/id=eq\.([^&]+)/)?.[1] || '');
    return ok(sessions.has(id) ? [sessions.get(id)] : []);
  }
  if (endpoint.startsWith('rds_sessions?id=eq.') && method === 'PATCH') {
    const id = decodeURIComponent(endpoint.match(/id=eq\.([^&]+)/)?.[1] || '');
    sessions.set(id, { ...sessions.get(id), ...body });
    return ok(null);
  }
  if (endpoint.startsWith('rds_game_state?select=')) return ok([{ ...state }]);
  if (endpoint.startsWith('rds_game_state?id=eq.1') && method === 'PATCH') {
    Object.assign(state, body);
    return ok(null);
  }
  if (endpoint.startsWith('rds_participants?select=id,name,department,created_at')) return ok([]);
  if (endpoint.startsWith('rds_quiz_answers?select=participant_id,question_index,choice')) return ok([]);
  throw new Error(`Unhandled mock DB request: ${method} ${endpoint}`);
};

const { handler } = await import('../netlify/functions/game.mjs');

async function call(action, { method = 'GET', body, cookie = '' } = {}) {
  const response = await handler({
    queryStringParameters: { action },
    httpMethod: method,
    headers: cookie ? { cookie } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { ...response, json: JSON.parse(response.body) };
}

test('selected quiz start route creates and connects a quiz session, never a typing session', async () => {
  const login = await call('admin-login', { method: 'POST', body: { password: 'test-password' } });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'].split(';')[0];

  const started = await call('start-game', { method: 'POST', body: { game: 'quiz' }, cookie });
  assert.equal(started.statusCode, 200);
  assert.equal(insertedSession.game_type, 'quiz');
  assert.equal(state.selected_game, 'quiz');
  assert.equal(state.active_session_id, insertedSession.id);
  assert.equal(state.screen, 'game');
  assert.equal(insertedSession.question_order[0].prompt, 'R&D본부의 점심시간은 12:30~13:31이다.');
  assert.equal(insertedSession.question_order[0].answer, 'X');
  assert.equal(insertedSession.question_order[0].isPractice, true);
  assert.equal(insertedSession.question_order[0].explanation, '연습문제 해설');
  assert.equal(insertedSession.question_order.length, 11);

  const ended = await call('end-quiz', { method: 'POST', body: {}, cookie });
  assert.equal(ended.statusCode, 200);
  assert.equal(sessions.get(insertedSession.id).status, 'finished');
  assert.equal(state.screen, 'results');
  assert.deepEqual(ended.json.leaderboard, []);
});
