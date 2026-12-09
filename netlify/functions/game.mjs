import crypto from 'node:crypto';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || '';
const SESSION_SECRET = process.env.ORAC_SESSION_SECRET || '';
const INITIAL_ADMIN_PASSWORD = process.env.ORAC_ADMIN_PASSWORD || '';
const MAX_PARTICIPANTS = 350;
const TELEPATHY_VOTE_MS = 12000;
const TELEPATHY_QUESTIONS = 10;
const QUIZ_VOTE_MS = 11000;
const QUIZ_QUESTIONS = 11;
const QUIZ_SCORED_QUESTIONS = QUIZ_QUESTIONS - 1;
const MAX_TYPING_ELAPSED_MS = 2147483647; // PostgreSQL integer safety; rounds otherwise have no time limit.

const json = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
    ...headers,
  },
  body: JSON.stringify(body),
});

const text = (statusCode, body, contentType = 'text/plain; charset=utf-8', headers = {}) => ({
  statusCode,
  headers: { 'content-type': contentType, 'cache-control': 'no-store', ...headers },
  body,
});

function assertEnvironment() {
  if (!SUPABASE_URL || !SUPABASE_KEY || !INITIAL_ADMIN_PASSWORD || SESSION_SECRET.length < 32) {
    const error = new Error('서버 환경 변수를 확인하세요.');
    error.statusCode = 503;
    throw error;
  }
}

async function db(path, { method = 'GET', body, headers = {} } = {}) {
  assertEnvironment();
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SUPABASE_KEY,
      authorization: `Bearer ${SUPABASE_KEY}`,
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  if (!response.ok) {
    const detail = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : null;
    const error = new Error(detail?.message || detail?.details || `데이터베이스 요청 실패 (${response.status})`);
    error.statusCode = response.status >= 500 ? 503 : 400;
    error.detail = detail;
    throw error;
  }
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return raw; }
}

function clean(value, max = 300) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}
function normalizeAnswer(value) {
  return String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
}
function parseBody(event) {
  if (!event.body) return {};
  try { return JSON.parse(event.body); } catch {
    const error = new Error('요청 형식이 올바르지 않습니다.'); error.statusCode = 400; throw error;
  }
}
function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(v => v.trim()).filter(Boolean).map(v => {
    const idx = v.indexOf('='); return [decodeURIComponent(v.slice(0, idx)), decodeURIComponent(v.slice(idx + 1))];
  }));
}
function b64url(input) { return Buffer.from(input).toString('base64url'); }
function signToken(payload) {
  const encoded = b64url(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}
function verifyToken(token, expectedType) {
  if (!token || !token.includes('.')) return null;
  const [encoded, signature] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(signature); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.type !== expectedType || payload.exp < Date.now()) return null;
    return payload;
  } catch { return null; }
}
function participantFrom(event) {
  const token = event.headers['x-participant-token'] || event.headers['X-Participant-Token'];
  return verifyToken(token, 'participant');
}
function requireParticipant(event) {
  const participant = participantFrom(event);
  if (!participant) { const e = new Error('참가 정보를 다시 입력해 주세요.'); e.statusCode = 401; throw e; }
  return participant;
}
function adminFrom(event) {
  const cookies = parseCookies(event.headers.cookie || event.headers.Cookie || '');
  return verifyToken(cookies.rds_admin, 'admin');
}
function requireAdmin(event) {
  const admin = adminFrom(event);
  if (!admin) { const e = new Error('관리자 로그인이 필요합니다.'); e.statusCode = 401; throw e; }
  return admin;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
async function getGameState() {
  const rows = await db('rds_game_state?select=*&id=eq.1&limit=1');
  if (!rows[0]) throw Object.assign(new Error('게임 상태가 설치되지 않았습니다. setup_v5.sql을 실행해 주세요.'), { statusCode: 503 });
  return rows[0];
}
async function getSession(id) {
  if (!id) return null;
  const rows = await db(`rds_sessions?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
  return rows[0] || null;
}
async function getParticipant(id) {
  const rows = await db(`rds_participants?select=id,department,employee_no,name&id=eq.${encodeURIComponent(id)}&limit=1`);
  return rows[0] || null;
}
async function participantCount() {
  const rows = await db('rds_participants?select=id&limit=351');
  return rows.length;
}
function timedChoicePhase(session, now = Date.now()) {
  if (!session) return { phase: 'waiting', index: -1, remainingMs: 0, startsAt: null, endsAt: null };
  const index = Math.max(0, Number(session.current_question) || 0);
  const startsAt = session.phase_starts_at || session.starts_at || null;
  const endsAt = session.phase_ends_at || session.ends_at || null;
  if (session.status === 'finished') return { phase: 'finished', index, remainingMs: 0, startsAt, endsAt };
  const starts = Date.parse(startsAt || 0);
  const ends = Date.parse(endsAt || 0);
  if (!starts || !ends) return { phase: 'waiting', index, remainingMs: 0, startsAt, endsAt };
  if (now < starts) return { phase: 'countdown', index, remainingMs: starts - now, startsAt, endsAt };
  if (now < ends) return { phase: 'voting', index, remainingMs: ends - now, startsAt, endsAt };
  if (!session.result_revealed) return { phase: 'awaiting_result', index, remainingMs: 0, startsAt, endsAt };
  return { phase: 'result', index, remainingMs: 0, startsAt, endsAt };
}
const telepathyPhase = timedChoicePhase;
function typingRoundPhase(round, now = Date.now()) {
  if (!round) return 'waiting';
  if (round.status === 'closed') return 'result';
  return now < Date.parse(round.starts_at) ? 'countdown' : 'typing';
}
function typingElapsedMs(round, now = Date.now()) {
  return Math.min(MAX_TYPING_ELAPSED_MS, Math.max(0, now - Date.parse(round?.starts_at || 0)));
}
async function telepathyAggregate(sessionId, index) {
  const votes = await db(`rds_telepathy_votes?select=choice&session_id=eq.${encodeURIComponent(sessionId)}&question_index=eq.${index}&limit=400`);
  const a = votes.filter(v => v.choice === 'A').length;
  const b = votes.filter(v => v.choice === 'B').length;
  const total = a + b;
  return { a, b, total, aPct: total ? Math.round(a * 1000 / total) / 10 : 0, bPct: total ? Math.round(b * 1000 / total) / 10 : 0, majority: a === b ? 'TIE' : a > b ? 'A' : 'B' };
}
async function publicWinners(sessionId, type) {
  if (!sessionId) return [];
  if (type === 'telepathy') {
    return db(`rds_telepathy_winners?select=participant_id,prize_no,score,participant:rds_participants(name,department)&session_id=eq.${encodeURIComponent(sessionId)}&order=prize_no.asc`);
  }
  return db(`rds_typing_winners?select=elapsed_ms,round:rds_typing_rounds(round_no,prompt),participant:rds_participants(name,department)&session_id=eq.${encodeURIComponent(sessionId)}&order=created_at.asc`);
}

async function participantTelepathyScore(sessionId, participantId) {
  const value = await db('rpc/rds_participant_telepathy_score', {
    method: 'POST',
    body: { p_session_id: sessionId, p_participant_id: participantId },
  });
  return Number(Array.isArray(value) ? value[0] : value) || 0;
}

async function register(body) {
  const department = clean(body.department, 80);
  const employeeNo = clean(body.employeeNo, 40);
  const name = clean(body.name, 80);
  if (!department || !employeeNo || !name) throw Object.assign(new Error('부서, 사번, 이름을 모두 입력해 주세요.'), { statusCode: 400 });
  const existing = await db(`rds_participants?select=*&employee_no=eq.${encodeURIComponent(employeeNo)}&limit=1`);
  let participant = existing[0];
  if (participant) {
    if (participant.department !== department || participant.name !== name) {
      throw Object.assign(new Error('이미 등록된 사번입니다. 처음 등록한 부서와 이름을 동일하게 입력해 주세요.'), { statusCode: 409 });
    }
    const updated = await db(`rds_participants?id=eq.${participant.id}`, { method: 'PATCH', body: { last_seen_at: new Date().toISOString() }, headers: { Prefer: 'return=representation' } });
    participant = updated[0] || participant;
  } else {
    try {
      const inserted = await db('rds_participants', { method: 'POST', body: { department, employee_no: employeeNo, name }, headers: { Prefer: 'return=representation' } });
      participant = inserted[0];
    } catch (error) {
       if (String(error.message).includes('PARTICIPANT_CAPACITY_REACHED')) throw Object.assign(new Error('참가 정원 350명이 모두 등록되었습니다.'), { statusCode: 409 });
      throw error;
    }
  }
  return {
    participant: { id: participant.id, department: participant.department, employeeNo: participant.employee_no, name: participant.name },
    token: signToken({ type: 'participant', pid: participant.id, exp: Date.now() + 1000 * 60 * 60 * 24 }),
  };
}

async function participantState(event) {
  const auth = requireParticipant(event);
  const [state, participant] = await Promise.all([getGameState(), getParticipant(auth.pid)]);
  if (!participant) throw Object.assign(new Error('참가 등록 명단이 초기화되었습니다. 다시 등록해 주세요.'), { statusCode: 401 });
  const session = await getSession(state.active_session_id);
  // 참가자 350명이 짧은 간격으로 상태를 확인하므로 매 요청마다 전체 명단을 세지 않습니다.
  const base = { serverNow: Date.now(), selectedGame: state.selected_game, screen: state.screen, participant, capacity: MAX_PARTICIPANTS, registeredCount: null };
  if (!session || session.game_type !== state.selected_game) return { ...base, phase: 'waiting' };
  if (state.selected_game === 'typing' && state.screen === 'waiting' && session.status !== 'finished') return { ...base, sessionId: session.id, phase: 'waiting' };

  if (state.selected_game === 'telepathy') {
    const timing = telepathyPhase(session);
    const questions = Array.isArray(session.question_order) ? session.question_order : [];
    const question = questions[timing.index] || null;
    let aggregate = null; let myVote = null; let voteCount = 0; let myScore = null;
    if (timing.index >= 0 && ['awaiting_result','result','finished'].includes(timing.phase)) {
      const currentAggregate = await telepathyAggregate(session.id, timing.index);
      voteCount = currentAggregate.total;
      if (timing.phase === 'result' || timing.phase === 'finished') aggregate = currentAggregate;
    }
    if (timing.index >= 0) {
      const mine = await db(`rds_telepathy_votes?select=choice&session_id=eq.${session.id}&question_index=eq.${timing.index}&participant_id=eq.${auth.pid}&limit=1`);
      myVote = mine[0]?.choice || null;
    }
    if ((timing.index >= TELEPATHY_QUESTIONS - 1 && timing.phase === 'result') || timing.index >= TELEPATHY_QUESTIONS || timing.phase === 'finished') {
      myScore = await participantTelepathyScore(session.id, auth.pid);
    }
    const winners = timing.phase === 'finished' ? await publicWinners(session.id, 'telepathy') : [];
    return { ...base, serverNow: Date.now(), sessionId: session.id, sessionStatus: session.status, ...timing, question, questionNumber: timing.index + 1, totalQuestions: TELEPATHY_QUESTIONS, aggregate, voteCount, myVote, myScore, isTieBreak: timing.index >= TELEPATHY_QUESTIONS, tieCandidateCount: session.tiebreak_state?.candidateIds?.length || 0, winners, isWinner: winners.some(w => w.participant_id === auth.pid) };
  }

  if (state.selected_game === 'quiz') {
    const timing = timedChoicePhase(session);
    const order = Array.isArray(session.question_order) ? session.question_order : [];
    const source = order[timing.index] || null;
    const question = source ? {
      id: source.id,
      prompt: source.prompt,
      mediaUrl: source.mediaUrl || null,
      explanation: source.explanation || '',
      isPractice: timing.index === 0 || source.isPractice === true,
    } : null;
    let aggregate = null; let myAnswer = null; let myScore = null;
    if (timing.index >= 0) {
      const mine = await db(`rds_quiz_answers?select=choice&session_id=eq.${session.id}&question_index=eq.${timing.index}&participant_id=eq.${auth.pid}&limit=1`);
      myAnswer = mine[0]?.choice || null;
    }
    if (timing.index >= 0 && ['awaiting_result','result','finished'].includes(timing.phase)) {
      const current = await quizAggregate(session.id, timing.index);
      if (timing.phase === 'result' || timing.phase === 'finished') aggregate = current;
    }
    let leaderboard = []; let tieCandidates = []; let tieSlots = 0;
    if (timing.phase === 'finished') {
      myScore = await participantQuizScore(session, auth.pid);
      const outcome = await quizOutcome(session);
      leaderboard = outcome.winners; tieCandidates = outcome.tieCandidates; tieSlots = outcome.tieSlots;
    }
    return { ...base, serverNow: Date.now(), sessionId: session.id, ...timing, question, questionNumber: timing.index + 1, totalQuestions: QUIZ_QUESTIONS, scoredQuestions: QUIZ_SCORED_QUESTIONS, isPractice: timing.index === 0, aggregate, correctAnswer: timing.phase === 'result' || timing.phase === 'finished' ? source?.answer : null, explanation: timing.phase === 'result' || timing.phase === 'finished' ? source?.explanation || '' : '', myAnswer, myScore, leaderboard, tieCandidates, tieSlots, isTieCandidate: tieCandidates.some(row => row.id === auth.pid) };
  }

  const rounds = await db(`rds_typing_rounds?select=*&session_id=eq.${session.id}&order=round_no.desc&limit=1`);
  const round = rounds[0] || null;
  if (!round) return { ...base, sessionId: session.id, phase: session.status === 'finished' ? 'finished' : 'waiting', winners: session.status === 'finished' ? await publicWinners(session.id, 'typing') : [] };
  const now = Date.now(); const starts = Date.parse(round.starts_at);
  // 타이핑 라운드는 관리자가 마감할 때까지 계속 열려 있습니다.
  let phase = typingRoundPhase(round, now);
  if (session.status === 'finished') phase = 'finished';
  const mine = await db(`rds_typing_answers?select=elapsed_ms,is_correct&round_id=eq.${round.id}&participant_id=eq.${auth.pid}&limit=1`);
  const remainingMs = phase === 'countdown' ? Math.max(0, starts - Date.now()) : 0;
  return { ...base, serverNow: Date.now(), sessionId: session.id, phase, remainingMs, round: { id: round.id, number: round.round_no, prompt: round.prompt, startsAt: round.starts_at, endsAt: round.ends_at }, mySubmission: mine[0] || null, winners: phase === 'finished' ? await publicWinners(session.id, 'typing') : [] };
}

async function submitVote(event, body) {
  const auth = requireParticipant(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || state.selected_game !== 'telepathy' || session.game_type !== 'telepathy') throw Object.assign(new Error('현재 케미 텔레파시 게임이 진행 중이 아닙니다.'), { statusCode: 409 });
  const timing = telepathyPhase(session);
  const index = Number(body.questionIndex);
  const choice = body.choice === 'A' || body.choice === 'B' ? body.choice : null;
  if (timing.phase !== 'voting' || timing.index !== index || !choice) throw Object.assign(new Error('투표 시간이 끝났거나 잘못된 선택입니다.'), { statusCode: 409 });
  try {
    await db('rds_telepathy_votes', { method: 'POST', body: { session_id: session.id, question_index: index, participant_id: auth.pid, choice }, headers: { Prefer: 'return=minimal' } });
  } catch (error) {
    if (String(error.message).toLowerCase().includes('duplicate')) throw Object.assign(new Error('이 문제에는 이미 한 표를 제출했습니다.'), { statusCode: 409 });
    throw error;
  }
  return { accepted: true, choice };
}

async function quizAggregate(sessionId, index) {
  const answers = await db(`rds_quiz_answers?select=choice&session_id=eq.${encodeURIComponent(sessionId)}&question_index=eq.${index}&limit=400`);
  const o = answers.filter(a => a.choice === 'O').length;
  const x = answers.length - o;
  return { o, x, total: answers.length, oPct: answers.length ? Math.round(o * 1000 / answers.length) / 10 : 0, xPct: answers.length ? Math.round(x * 1000 / answers.length) / 10 : 0 };
}

async function submitQuiz(event, body) {
  const auth = requireParticipant(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || state.selected_game !== 'quiz' || session.game_type !== 'quiz') throw Object.assign(new Error('현재 R&D 퀴즈가 진행 중이 아닙니다.'), { statusCode: 409 });
  const timing = timedChoicePhase(session);
  const index = Number(body.questionIndex);
  const choice = body.choice === 'O' || body.choice === 'X' ? body.choice : null;
  if (timing.phase !== 'voting' || timing.index !== index || !choice) throw Object.assign(new Error('답변 시간이 끝났거나 잘못된 선택입니다.'), { statusCode: 409 });
  try {
    await db('rds_quiz_answers', { method: 'POST', body: { session_id: session.id, question_index: index, participant_id: auth.pid, choice }, headers: { Prefer: 'return=minimal' } });
  } catch (error) {
    if (String(error.message).toLowerCase().includes('duplicate')) throw Object.assign(new Error('이 문제에는 이미 답변했습니다.'), { statusCode: 409 });
    throw error;
  }
  return { accepted: true, choice };
}

async function participantQuizScore(session, participantId) {
  const answers = await db(`rds_quiz_answers?select=question_index,choice&session_id=eq.${session.id}&participant_id=eq.${participantId}&limit=20`);
  const order = Array.isArray(session.question_order) ? session.question_order : [];
  return answers.reduce((score, answer) => {
    const index = Number(answer.question_index);
    if (index === 0) return score;
    return score + (order[index]?.answer === answer.choice ? 1 : 0);
  }, 0);
}

async function quizLeaderboard(session) {
  const [participants, answers] = await Promise.all([
    db('rds_participants?select=id,name,department,created_at&order=created_at.asc&limit=400'),
    db(`rds_quiz_answers?select=participant_id,question_index,choice&session_id=eq.${session.id}&limit=5000`),
  ]);
  const order = Array.isArray(session.question_order) ? session.question_order : [];
  const scores = new Map(participants.map(p => [p.id, 0]));
  for (const answer of answers) {
    const index = Number(answer.question_index);
    if (index === 0) continue;
    if (order[index]?.answer === answer.choice) scores.set(answer.participant_id, (scores.get(answer.participant_id) || 0) + 1);
  }
  const answeredIds = new Set(answers.map(answer => answer.participant_id));
  return participants.filter(p => answeredIds.has(p.id))
    .map(p => ({ id: p.id, name: p.name, department: p.department, score: scores.get(p.id) || 0, createdAt: p.created_at }))
    .sort((a, b) => b.score - a.score || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function quizOutcomeFromLeaderboard(rows) {
  if (!rows.length) return { winners: [], tieCandidates: [], tieSlots: 0 };
  if (rows.length <= 2) return { winners: rows.slice(0, 2), tieCandidates: [], tieSlots: 0 };
  const cutoffScore = rows[1].score;
  const confirmed = rows.filter(row => row.score > cutoffScore).slice(0, 2);
  const cutoffGroup = rows.filter(row => row.score === cutoffScore);
  const tieSlots = Math.max(0, 2 - confirmed.length);
  if (cutoffGroup.length > tieSlots) return { winners: confirmed, tieCandidates: cutoffGroup, tieSlots };
  return { winners: rows.slice(0, 2), tieCandidates: [], tieSlots: 0 };
}
async function quizOutcome(session) {
  return quizOutcomeFromLeaderboard(await quizLeaderboard(session));
}

async function submitTyping(event, body) {
  const auth = requireParticipant(event);
  const roundId = clean(body.roundId, 80); const answer = String(body.answer ?? '').slice(0, 500);
  const rounds = await db(`rds_typing_rounds?select=*&id=eq.${encodeURIComponent(roundId)}&limit=1`);
  const round = rounds[0]; const now = Date.now();
  const startsAt = Date.parse(round?.starts_at || 0);
  if (!round || round.status !== 'open' || now < startsAt) throw Object.assign(new Error('답안 접수 시간이 아닙니다.'), { statusCode: 409 });
  // 관리자가 마감하기 전까지 제한 없이 접수하며 DB 정수 범위만 안전하게 보호합니다.
  const elapsed = typingElapsedMs(round, now);
  const correct = normalizeAnswer(answer) === normalizeAnswer(round.prompt);
  try {
    await db('rds_typing_answers', { method: 'POST', body: { round_id: round.id, participant_id: auth.pid, answer, elapsed_ms: elapsed, is_correct: correct }, headers: { Prefer: 'return=minimal' } });
  } catch (error) {
    if (String(error.message).toLowerCase().includes('duplicate')) {
      const previous = await db(`rds_typing_answers?select=elapsed_ms,is_correct&round_id=eq.${round.id}&participant_id=eq.${auth.pid}&limit=1`);
      return { accepted: true, duplicate: true, elapsedMs: previous[0]?.elapsed_ms, correct: previous[0]?.is_correct };
    }
    throw error;
  }
  return { accepted: true, elapsedMs: elapsed, correct };
}

async function adminLogin(body) {
  const password = String(body.password ?? '');
  const setting = await db('rds_settings?select=value&key=eq.admin_password_hash&limit=1');
  const valid = setting[0]?.value?.hash ? verifyPassword(password, setting[0].value.hash) : password === INITIAL_ADMIN_PASSWORD;
  if (!valid) throw Object.assign(new Error('관리자 비밀번호가 올바르지 않습니다.'), { statusCode: 401 });
  const token = signToken({ type: 'admin', exp: Date.now() + 1000 * 60 * 60 * 8 });
  return json(200, { ok: true }, { 'set-cookie': `rds_admin=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800` });
}

async function adminState(event) {
  requireAdmin(event);
  const includeQuestions = event.queryStringParameters?.includeQuestions !== '0';
  const [state, count] = await Promise.all([getGameState(), participantCount()]);
  const [session, questions] = await Promise.all([
    getSession(state.active_session_id),
    includeQuestions ? db('rds_questions?select=*&order=category.asc,sort_order.asc,id.asc&limit=150') : Promise.resolve([]),
  ]);
  const result = { authenticated: true, serverNow: Date.now(), state, participantCount: count, capacity: MAX_PARTICIPANTS, questions, session };
  if (!session) return result;
  if (session.game_type === 'telepathy') {
    const timing = telepathyPhase(session);
    let aggregate = null; let voteCount = 0; let rankingPreview = []; let tiePreviewCandidateIds = [];
    if (timing.index >= 0 && timing.phase !== 'countdown') {
      const currentAggregate = await telepathyAggregate(session.id, timing.index);
      voteCount = currentAggregate.total;
      if (timing.phase === 'result' || timing.phase === 'finished') aggregate = currentAggregate;
    }
    if (timing.phase === 'result' && timing.index >= TELEPATHY_QUESTIONS - 1) {
      const { ranked } = await telepathyScoreData(session);
      rankingPreview = ranked.slice(0, 12);
      tiePreviewCandidateIds = unresolvedTopThreeTie(ranked);
    }
    const winners = session.status === 'finished' ? await publicWinners(session.id, 'telepathy') : [];
    return { ...result, serverNow: Date.now(), timing, aggregate, voteCount, rankingPreview, tiePreviewCandidateIds, winners };
  }
  if (session.game_type === 'quiz') {
    const timing = timedChoicePhase(session);
    const order = Array.isArray(session.question_order) ? session.question_order : [];
    const question = order[timing.index] || null;
    let aggregate = null; let answerCount = 0; let leaderboard = []; let quizTieCandidates = []; let quizTieSlots = 0;
    if (timing.index >= 0 && timing.phase !== 'countdown') {
      const current = await quizAggregate(session.id, timing.index);
      answerCount = current.total;
      if (timing.phase === 'result' || timing.phase === 'finished') aggregate = current;
    }
    if (timing.phase === 'finished') {
      const outcome = await quizOutcome(session);
      leaderboard = outcome.winners; quizTieCandidates = outcome.tieCandidates; quizTieSlots = outcome.tieSlots;
    }
    return { ...result, serverNow: Date.now(), timing, question, aggregate, answerCount, leaderboard, quizTieCandidates, quizTieSlots };
  }
  const rounds = await db(`rds_typing_rounds?select=*&session_id=eq.${session.id}&order=round_no.desc&limit=50`);
  const current = rounds[0] || null;
  let answers = [];
  let typingTiming = { phase: 'waiting', remainingMs: 0 };
  if (current) {
    const now = Date.now();
    const startsAt = Date.parse(current.starts_at);
    const phase = typingRoundPhase(current, now);
    typingTiming = {
      phase,
      remainingMs: phase === 'countdown' ? Math.max(0, startsAt - now) : 0,
      startsAt: current.starts_at,
      endsAt: current.ends_at,
    };
    if (current.status === 'closed') answers = await db(`rds_typing_answers?select=answer,elapsed_ms,is_correct,participant:rds_participants(name,department,employee_no)&round_id=eq.${current.id}&order=elapsed_ms.asc&limit=400`);
    else {
      const hidden = await db(`rds_typing_answers?select=id&round_id=eq.${current.id}&limit=400`);
      answers = hidden.map(() => ({ hidden: true }));
    }
  }
  const winners = session.status === 'finished' ? await publicWinners(session.id, 'typing') : [];
  return { ...result, serverNow: Date.now(), rounds, currentRound: current, typingTiming, answers, winners };
}

async function selectGame(event, body) {
  requireAdmin(event);
  const selected = ['typing', 'telepathy', 'quiz'].includes(body.game) ? body.game : null;
  if (!selected) throw Object.assign(new Error('게임을 선택해 주세요.'), { statusCode: 400 });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: selected, active_session_id: null, screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, selectedGame: selected };
}

async function startTelepathy(event) {
  requireAdmin(event);
  const [preference, work] = await Promise.all([
    db('rds_questions?select=id,category,prompt,option_a,option_b&category=eq.preference&active=eq.true&order=sort_order.asc&limit=30'),
    db('rds_questions?select=id,category,prompt,option_a,option_b&category=eq.work&active=eq.true&order=sort_order.asc&limit=30'),
  ]);
  if (preference.length < 5 || work.length < 5) throw Object.assign(new Error('활성 문제는 취향 5개 이상, 업무 스타일 5개 이상이어야 합니다.'), { statusCode: 409 });
  const selectedPreference = shuffled(preference).slice(0, 5);
  const selectedWork = shuffled(work).slice(0, 5);
  const order = [...selectedPreference.slice(0, 2), ...shuffled([...selectedPreference.slice(2), ...selectedWork])]
    .map(q => ({ id: q.id, category: q.category, prompt: q.prompt, optionA: q.option_a, optionB: q.option_b }));
  const starts = new Date(Date.now() + 3000);
  const ends = new Date(starts.getTime() + TELEPATHY_VOTE_MS);
  const inserted = await db('rds_sessions', { method: 'POST', body: {
    game_type: 'telepathy', status: 'running', question_order: order,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(), current_question: 0,
    phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(), result_revealed: false,
    tiebreak_state: { points: {}, rounds: [], candidateIds: [] },
  }, headers: { Prefer: 'return=representation' } });
  const session = inserted[0];
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'telepathy', active_session_id: session.id, screen: 'game', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, sessionId: session.id, startsAt: session.starts_at, order };
}

async function revealTelepathyResult(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'telepathy' || session.status !== 'running') throw Object.assign(new Error('진행 중인 케미 텔레파시 게임이 없습니다.'), { statusCode: 409 });
  const timing = telepathyPhase(session);
  if (timing.phase !== 'awaiting_result') throw Object.assign(new Error('투표 시간이 끝난 뒤 결과를 확인해 주세요.'), { statusCode: 409 });
  await db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { result_revealed: true }, headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}

async function telepathyScoreData(session, tieState = session.tiebreak_state || {}) {
  const [participants, votes] = await Promise.all([
    db('rds_participants?select=id,name,department,created_at&order=created_at.asc&limit=400'),
    db(`rds_telepathy_votes?select=participant_id,question_index,choice&session_id=eq.${session.id}&limit=10000`),
  ]);
  const scores = new Map(participants.map(p => [p.id, 0]));
  for (let i = 0; i < TELEPATHY_QUESTIONS; i++) {
    const qVotes = votes.filter(v => Number(v.question_index) === i);
    const a = qVotes.filter(v => v.choice === 'A').length;
    const b = qVotes.length - a;
    const scoring = a === b ? new Set(['A', 'B']) : new Set([a > b ? 'A' : 'B']);
    for (const vote of qVotes) if (scoring.has(vote.choice)) scores.set(vote.participant_id, (scores.get(vote.participant_id) || 0) + 1);
  }
  const points = tieState?.points || {};
  const ranked = participants.map(p => ({ ...p, score: scores.get(p.id) || 0, tiePoints: Number(points[p.id]) || 0 }))
    .sort((a, b) => b.score - a.score || b.tiePoints - a.tiePoints || String(a.created_at).localeCompare(String(b.created_at)));
  return { participants, votes, ranked };
}

function unresolvedTopThreeTie(ranked) {
  if (ranked.length <= 3) return [];
  const cutoff = ranked[2];
  const tied = ranked.filter(p => p.score === cutoff.score && p.tiePoints === cutoff.tiePoints);
  const crossesCutoff = ranked.slice(3).some(p => p.score === cutoff.score && p.tiePoints === cutoff.tiePoints);
  return crossesCutoff ? tied.map(p => p.id) : [];
}

async function beginTelepathyQuestion(session, index, patch = {}) {
  const starts = new Date(Date.now() + 3000);
  const ends = new Date(starts.getTime() + TELEPATHY_VOTE_MS);
  await db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: {
    current_question: index, phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(),
    ends_at: ends.toISOString(), result_revealed: false, ...patch,
  }, headers: { Prefer: 'return=minimal' } });
  return { startsAt: starts.toISOString(), endsAt: ends.toISOString() };
}

async function finalizeTelepathySession(session, tieState) {
  const existing = await publicWinners(session.id, 'telepathy');
  if (existing.length) return existing;
  const { ranked } = await telepathyScoreData(session, tieState);
  const unresolved = unresolvedTopThreeTie(ranked);
  if (unresolved.length) throw Object.assign(new Error('3위 이내 동점자가 남아 있어 추가 선택 문제가 필요합니다.'), { statusCode: 409 });
  const chosen = ranked.slice(0, 3);
  if (chosen.length) {
    await db('rds_telepathy_winners', { method: 'POST', body: chosen.map((p, index) => ({ session_id: session.id, participant_id: p.id, prize_no: index + 1, score: p.score })), headers: { Prefer: 'return=minimal' } });
  }
  await Promise.all([
    db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { status: 'finished', finished_at: new Date().toISOString(), tiebreak_state: tieState }, headers: { Prefer: 'return=minimal' } }),
    db('rds_game_state?id=eq.1', { method: 'PATCH', body: { screen: 'results', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
  ]);
  return publicWinners(session.id, 'telepathy');
}

async function nextTieQuestion(session, tieState, candidateIds) {
  const pool = await db('rds_questions?select=id,category,prompt,option_a,option_b&category=in.(preference,work)&active=eq.true&order=sort_order.asc&limit=100');
  if (!pool.length) throw Object.assign(new Error('추가 선택 문제로 사용할 활성 문제가 없습니다.'), { statusCode: 409 });
  const order = Array.isArray(session.question_order) ? [...session.question_order] : [];
  const used = new Set(order.map(q => Number(q.id)));
  const available = pool.filter(q => !used.has(Number(q.id)));
  const source = available.length ? available : pool;
  const q = source[crypto.randomInt(source.length)];
  const question = { id: q.id, category: q.category, prompt: q.prompt, optionA: q.option_a, optionB: q.option_b, tieBreak: true };
  order.push(question);
  const nextState = { ...tieState, candidateIds, points: tieState.points || {}, rounds: tieState.rounds || [] };
  await beginTelepathyQuestion(session, order.length - 1, { question_order: order, tiebreak_state: nextState });
  return { questionIndex: order.length - 1, candidateCount: candidateIds.length };
}

async function advanceTelepathy(event) {
  requireAdmin(event);
  const gameState = await getGameState();
  const session = await getSession(gameState.active_session_id);
  if (!session || session.game_type !== 'telepathy' || session.status !== 'running') throw Object.assign(new Error('진행 중인 케미 텔레파시 게임이 없습니다.'), { statusCode: 409 });
  const timing = telepathyPhase(session);
  if (timing.phase !== 'result') throw Object.assign(new Error('현재 문제 결과를 먼저 확인한 뒤 진행해 주세요.'), { statusCode: 409 });
  if (timing.index < TELEPATHY_QUESTIONS - 1) {
    const next = await beginTelepathyQuestion(session, timing.index + 1);
    return { ok: true, phase: 'next-question', questionIndex: timing.index + 1, ...next };
  }

  let tieState = session.tiebreak_state && typeof session.tiebreak_state === 'object'
    ? { ...session.tiebreak_state, points: { ...(session.tiebreak_state.points || {}) }, rounds: [...(session.tiebreak_state.rounds || [])] }
    : { points: {}, rounds: [], candidateIds: [] };

  if (timing.index >= TELEPATHY_QUESTIONS && !tieState.rounds.some(round => Number(round.questionIndex) === timing.index)) {
    const currentCandidates = new Set(tieState.candidateIds || []);
    const votes = await db(`rds_telepathy_votes?select=participant_id,choice&session_id=eq.${session.id}&question_index=eq.${timing.index}&limit=400`);
    const a = votes.filter(v => v.choice === 'A').length;
    const b = votes.length - a;
    const scoring = a === b ? new Set(['A', 'B']) : new Set([a > b ? 'A' : 'B']);
    for (const vote of votes) {
      if (currentCandidates.has(vote.participant_id) && scoring.has(vote.choice)) tieState.points[vote.participant_id] = (Number(tieState.points[vote.participant_id]) || 0) + 1;
    }
    tieState.rounds.push({ questionIndex: timing.index, candidateIds: [...currentCandidates], majority: a === b ? 'TIE' : a > b ? 'A' : 'B' });
  }

  const { ranked } = await telepathyScoreData(session, tieState);
  const candidates = unresolvedTopThreeTie(ranked);
  if (!candidates.length) {
    const winners = await finalizeTelepathySession(session, tieState);
    return { ok: true, phase: 'finished', winners };
  }
  const next = await nextTieQuestion(session, tieState, candidates);
  return { ok: true, phase: 'tie-break', ...next };
}

async function startQuiz(event) {
  requireAdmin(event);
  const questions = await db('rds_questions?select=id,prompt,answer,explanation,media_url,sort_order&category=eq.quiz&active=eq.true&order=sort_order.asc&limit=20');
  if (questions.length < QUIZ_QUESTIONS) throw Object.assign(new Error('활성 R&D 퀴즈 문제는 11개여야 합니다.'), { statusCode: 409 });
  const order = questions.slice(0, QUIZ_QUESTIONS).map((q, index) => ({ id: q.id, prompt: q.prompt, answer: q.answer, explanation: q.explanation || '', mediaUrl: q.media_url || null, isPractice: index === 0 }));
  if (order.some(q => q.answer !== 'O' && q.answer !== 'X')) throw Object.assign(new Error('모든 R&D 퀴즈 문제의 정답을 O 또는 X로 설정해 주세요.'), { statusCode: 409 });
  if (order.some(q => !q.explanation.trim())) throw Object.assign(new Error('모든 R&D 퀴즈 문제의 해설을 입력해 주세요.'), { statusCode: 409 });
  const starts = new Date(Date.now() + 3000); const ends = new Date(starts.getTime() + QUIZ_VOTE_MS);
  const inserted = await db('rds_sessions', { method: 'POST', body: { game_type: 'quiz', status: 'running', question_order: order, current_question: 0, starts_at: starts.toISOString(), ends_at: ends.toISOString(), phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(), result_revealed: false }, headers: { Prefer: 'return=representation' } });
  const session = inserted[0];
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'quiz', active_session_id: session.id, screen: 'game', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, sessionId: session.id };
}

async function endQuiz(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'quiz' || session.status !== 'running') throw Object.assign(new Error('종료할 R&D 퀴즈가 없습니다.'), { statusCode: 409 });
  await Promise.all([
    db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { status: 'finished', finished_at: new Date().toISOString(), result_revealed: true }, headers: { Prefer: 'return=minimal' } }),
    db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'quiz', screen: 'results', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
  ]);
  const outcome = await quizOutcome(session);
  return { ok: true, phase: 'finished', leaderboard: outcome.winners, tieCandidates: outcome.tieCandidates, tieSlots: outcome.tieSlots };
}

async function startSelectedGame(event, body) {
  requireAdmin(event);
  const game = ['typing', 'telepathy', 'quiz'].includes(body.game) ? body.game : null;
  if (!game) throw Object.assign(new Error('시작할 게임을 선택해 주세요.'), { statusCode: 400 });
  if (game === 'telepathy') return startTelepathy(event);
  if (game === 'quiz') return startQuiz(event);
  return startTypingRound(event, body);
}

async function revealQuizResult(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'quiz' || session.status !== 'running') throw Object.assign(new Error('진행 중인 R&D 퀴즈가 없습니다.'), { statusCode: 409 });
  const timing = timedChoicePhase(session);
  if (timing.phase !== 'awaiting_result') throw Object.assign(new Error('답변 시간이 끝난 뒤 정답을 공개해 주세요.'), { statusCode: 409 });
  await db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { result_revealed: true }, headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}

async function advanceQuiz(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'quiz' || session.status !== 'running') throw Object.assign(new Error('진행 중인 R&D 퀴즈가 없습니다.'), { statusCode: 409 });
  const timing = timedChoicePhase(session);
  if (timing.phase !== 'result') throw Object.assign(new Error('현재 문제의 정답을 먼저 공개해 주세요.'), { statusCode: 409 });
  if (timing.index < QUIZ_QUESTIONS - 1) {
    const starts = new Date(Date.now() + 3000); const ends = new Date(starts.getTime() + QUIZ_VOTE_MS);
    await db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { current_question: timing.index + 1, phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(), ends_at: ends.toISOString(), result_revealed: false }, headers: { Prefer: 'return=minimal' } });
    return { ok: true, phase: 'next-question' };
  }
  await Promise.all([
    db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { status: 'finished', finished_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
    db('rds_game_state?id=eq.1', { method: 'PATCH', body: { screen: 'results', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
  ]);
  const outcome = await quizOutcome(session);
  return { ok: true, phase: 'finished', leaderboard: outcome.winners, tieCandidates: outcome.tieCandidates, tieSlots: outcome.tieSlots };
}

async function ensureTypingSession() {
  const state = await getGameState();
  let session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'typing' || session.status === 'finished') {
    const inserted = await db('rds_sessions', { method: 'POST', body: { game_type: 'typing', status: 'running', question_order: [] }, headers: { Prefer: 'return=representation' } });
    session = inserted[0];
    await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'typing', active_session_id: session.id, screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  }
  return session;
}
async function startTypingRound(event, body) {
  requireAdmin(event);
  const session = await ensureTypingSession();
  const open = await db(`rds_typing_rounds?select=id,status&session_id=eq.${session.id}&status=eq.open&limit=1`);
  if (open.length) throw Object.assign(new Error('진행 중인 라운드를 먼저 마감해 주세요.'), { statusCode: 409 });
  let prompt = clean(body.prompt, 300);
  const usedRows = await db(`rds_typing_rounds?select=prompt&session_id=eq.${session.id}&limit=100`);
  const usedPrompts = new Set(usedRows.map(row => row.prompt));
  if (!prompt) {
    const questions = await db('rds_questions?select=prompt&category=eq.typing&active=eq.true&limit=100');
    if (!questions.length) throw Object.assign(new Error('활성 타이핑 문제가 없습니다.'), { statusCode: 409 });
    const available = questions.filter(question => !usedPrompts.has(question.prompt));
    if (!available.length) throw Object.assign(new Error('사용 가능한 타이핑 문제를 모두 출제했습니다. 전체 라운드를 초기화하거나 문제를 추가해 주세요.'), { statusCode: 409 });
    prompt = available[crypto.randomInt(available.length)].prompt;
  } else if (usedPrompts.has(prompt)) {
    throw Object.assign(new Error('이미 사용한 문제입니다. 다른 문제를 선택하거나 전체 라운드를 초기화해 주세요.'), { statusCode: 409 });
  }
  const prior = await db(`rds_typing_rounds?select=round_no&session_id=eq.${session.id}&order=round_no.desc&limit=1`);
  const starts = new Date(Date.now() + 3000);
  // ends_at은 기존 스키마 호환용 값이며, 실제 마감은 관리자 버튼만 수행합니다.
  const ends = new Date(starts);
  const inserted = await db('rds_typing_rounds', { method: 'POST', body: { session_id: session.id, round_no: (prior[0]?.round_no || 0) + 1, prompt, starts_at: starts.toISOString(), ends_at: ends.toISOString(), status: 'open' }, headers: { Prefer: 'return=representation' } });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'typing', active_session_id: session.id, screen: 'game', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, round: inserted[0] };
}
async function closeTypingRound(event, body) {
  requireAdmin(event);
  const roundId = clean(body.roundId, 80);
  const state = await getGameState();
  const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'typing' || session.status === 'finished') throw Object.assign(new Error('진행 중인 타이핑게임이 없습니다.'), { statusCode: 409 });
  const rounds = await db(`rds_typing_rounds?select=*&id=eq.${encodeURIComponent(roundId)}&session_id=eq.${encodeURIComponent(session.id)}&limit=1`);
  const round = rounds[0];
  if (!round) throw Object.assign(new Error('현재 타이핑 라운드를 찾을 수 없습니다.'), { statusCode: 404 });

  // 라운드 상태 변경과 우승자 확정을 DB 트랜잭션 하나로 처리합니다.
  // v5.4.0은 상태를 먼저 닫은 뒤 우승자 저장이 실패하면 API만 실패하여
  // 관리자 화면이 열린 라운드로 남는 부분 성공 상태가 될 수 있었습니다.
  const rpcResult = await db('rpc/rds_close_typing_round', { method: 'POST', body: { p_round_id: round.id }, headers: { Prefer: 'return=representation' } });
  const closed = Array.isArray(rpcResult) ? rpcResult[0] : rpcResult;
  const closedRound = {
    ...round,
    id: closed?.id || round.id,
    session_id: closed?.session_id || round.session_id,
    round_no: closed?.round_no ?? round.round_no,
    prompt: closed?.prompt || round.prompt,
    status: 'closed',
    starts_at: closed?.starts_at || round.starts_at,
    ends_at: closed?.ends_at || round.ends_at,
    closed_at: closed?.closed_at || round.closed_at || new Date().toISOString(),
  };

  let answers = [];
  let pendingResultSync = false;
  try {
    answers = await db(`rds_typing_answers?select=answer,elapsed_ms,is_correct,participant:rds_participants(name,department,employee_no)&round_id=eq.${round.id}&order=elapsed_ms.asc&limit=400`);
  } catch (error) {
    // 마감 자체는 이미 원자적으로 완료되었습니다. 결과 조회만 다음 상태 갱신에서 재시도합니다.
    pendingResultSync = true;
    console.error('Typing round closed, but the immediate result snapshot failed.', error);
  }

  return {
    ok: true,
    round: closedRound,
    typingTiming: { phase: 'result', remainingMs: 0, startsAt: closedRound.starts_at, endsAt: closedRound.ends_at },
    answers,
    hasWinner: Boolean(closed?.has_winner),
    pendingResultSync,
  };
}
async function nextTypingWait(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'typing' || session.status === 'finished') throw Object.assign(new Error('대기 상태로 전환할 타이핑게임이 없습니다.'), { statusCode: 409 });
  const open = await db(`rds_typing_rounds?select=id&session_id=eq.${session.id}&status=eq.open&limit=1`);
  if (open.length) throw Object.assign(new Error('진행 중인 라운드를 먼저 마감해 주세요.'), { statusCode: 409 });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}
async function resetCurrentTypingRound(event, body) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  const roundId = clean(body.roundId, 80);
  if (!session || session.game_type !== 'typing' || !roundId) throw Object.assign(new Error('초기화할 타이핑 라운드가 없습니다.'), { statusCode: 409 });
  const rounds = await db(`rds_typing_rounds?select=id,session_id&session_id=eq.${session.id}&id=eq.${encodeURIComponent(roundId)}&limit=1`);
  if (!rounds.length) throw Object.assign(new Error('현재 라운드를 찾을 수 없습니다.'), { statusCode: 404 });
  await db(`rds_typing_rounds?id=eq.${roundId}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}
async function endTyping(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session || session.game_type !== 'typing') throw Object.assign(new Error('종료할 타이핑 게임이 없습니다.'), { statusCode: 409 });
  const open = await db(`rds_typing_rounds?select=id&session_id=eq.${session.id}&status=eq.open&limit=10`);
  for (const round of open) await closeTypingRound(event, { roundId: round.id });
  await Promise.all([
    db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: { status: 'finished', finished_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
    db('rds_game_state?id=eq.1', { method: 'PATCH', body: { screen: 'results', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } }),
  ]);
  return { ok: true, winners: await publicWinners(session.id, 'typing') };
}

async function resetRounds(event) {
  requireAdmin(event);
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (!session) return { ok: true };
  await db(`rds_sessions?id=eq.${session.id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { active_session_id: null, screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}
async function listParticipants(event) {
  requireAdmin(event);
  return db('rds_participants?select=id,department,employee_no,name,created_at,last_seen_at&order=created_at.asc&limit=400');
}
async function clearParticipants(event, body) {
  requireAdmin(event);
  if (body.confirm !== '명단 초기화') throw Object.assign(new Error('확인 문구에 “명단 초기화”를 입력해 주세요.'), { statusCode: 400 });
  const state = await getGameState(); const session = await getSession(state.active_session_id);
  if (session?.status === 'running') throw Object.assign(new Error('진행 중인 게임을 종료하거나 라운드 기록을 초기화한 뒤 명단을 초기화해 주세요.'), { statusCode: 409 });
  await db('rds_participants?id=not.is.null', { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  return { ok: true };
}
async function saveQuestions(event, body) {
  requireAdmin(event);
  const questions = Array.isArray(body.questions) ? body.questions : [];
  if (!questions.length || questions.length > 100) throw Object.assign(new Error('저장할 문제를 확인해 주세요.'), { statusCode: 400 });
  for (const q of questions) {
    const id = Number(q.id); const category = ['preference','work','typing','quiz'].includes(q.category) ? q.category : null;
    const prompt = clean(q.prompt, 300); const optionA = category === 'preference' || category === 'work' ? clean(q.optionA, 120) : null; const optionB = category === 'preference' || category === 'work' ? clean(q.optionB, 120) : null;
    const answer = category === 'quiz' && (q.answer === 'O' || q.answer === 'X') ? q.answer : null;
    const explanation = category === 'quiz' ? clean(q.explanation, 1000) : null;
    if (!id || !category || !prompt || ((category === 'preference' || category === 'work') && (!optionA || !optionB)) || (category === 'quiz' && (!answer || !explanation))) throw Object.assign(new Error('문제, 선택지, 정답, 해설을 모두 확인해 주세요.'), { statusCode: 400 });
    await db(`rds_questions?id=eq.${id}`, { method: 'PATCH', body: { prompt, option_a: optionA, option_b: optionB, answer, explanation, active: q.active !== false, updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  }
  return { ok: true };
}
async function changePassword(event, body) {
  requireAdmin(event);
  const password = String(body.password ?? '');
  if (!password.trim()) throw Object.assign(new Error('새 비밀번호를 입력해 주세요.'), { statusCode: 400 });
  const hash = hashPassword(password);
  await db('rds_settings?on_conflict=key', { method: 'POST', body: { key: 'admin_password_hash', value: { hash }, updated_at: new Date().toISOString() }, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
  return { ok: true };
}
async function exportParticipants(event) {
  requireAdmin(event);
  const rows = await listParticipants(event);
  const xmlEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[char]));
  const rowXml = values => `<Row>${values.map(value => `<Cell><Data ss:Type="String">${xmlEscape(value)}</Data></Cell>`).join('')}</Row>`;
  const sheetRows = [rowXml(['번호','부서','사번','이름','등록시각']), ...rows.map((p, index) => rowXml([index + 1, p.department, p.employee_no, p.name, new Date(p.created_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })]))].join('');
  const workbook = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="참가명단"><Table>${sheetRows}</Table></Worksheet></Workbook>`;
  const buffer = Buffer.from(`\ufeff${workbook}`, 'utf8');
  return { statusCode: 200, isBase64Encoded: true, headers: { 'content-type': 'application/vnd.ms-excel; charset=utf-8', 'content-disposition': 'attachment; filename="r-and-d-game-participants.xls"', 'cache-control': 'no-store' }, body: buffer.toString('base64') };
}

export { quizOutcomeFromLeaderboard, typingRoundPhase, typingElapsedMs };

export async function handler(event) {
  try {
    assertEnvironment();
    const action = event.queryStringParameters?.action || 'health';
    const method = event.httpMethod || 'GET';
    if (method === 'OPTIONS') return { statusCode: 204, headers: { allow: 'GET, POST, OPTIONS' }, body: '' };
    const body = method === 'POST' ? parseBody(event) : {};
    if (action === 'health') return json(200, { ok: true, service: 'R&D본부 소통게임', version: '5.5.0', serverNow: Date.now() });
    if (action === 'register' && method === 'POST') return json(200, await register(body));
    if (action === 'state') return json(200, await participantState(event));
    if (action === 'vote' && method === 'POST') return json(200, await submitVote(event, body));
    if (action === 'quiz-answer' && method === 'POST') return json(200, await submitQuiz(event, body));
    if (action === 'typing-submit' && method === 'POST') return json(200, await submitTyping(event, body));
    // Await here so admin-login rejections are handled by this function's JSON error response.
    if (action === 'admin-login' && method === 'POST') return await adminLogin(body);
    if (action === 'admin-logout' && method === 'POST') return json(200, { ok: true }, { 'set-cookie': 'rds_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    if (action === 'admin-state') return json(200, await adminState(event));
    if (action === 'select-game' && method === 'POST') return json(200, await selectGame(event, body));
    if (action === 'start-game' && method === 'POST') return json(200, await startSelectedGame(event, body));
    if (action === 'start-telepathy' && method === 'POST') return json(200, await startTelepathy(event));
    if (action === 'reveal-telepathy' && method === 'POST') return json(200, await revealTelepathyResult(event));
    if ((action === 'next-telepathy' || action === 'finalize-telepathy') && method === 'POST') return json(200, await advanceTelepathy(event));
    if (action === 'start-quiz' && method === 'POST') return json(200, await startQuiz(event));
    if (action === 'reveal-quiz' && method === 'POST') return json(200, await revealQuizResult(event));
    if (action === 'next-quiz' && method === 'POST') return json(200, await advanceQuiz(event));
    if (action === 'end-quiz' && method === 'POST') return json(200, await endQuiz(event));
    if (action === 'start-typing' && method === 'POST') return json(200, await startTypingRound(event, body));
    if (action === 'close-typing' && method === 'POST') return json(200, await closeTypingRound(event, body));
    if (action === 'next-typing-wait' && method === 'POST') return json(200, await nextTypingWait(event));
    if (action === 'reset-current-typing' && method === 'POST') return json(200, await resetCurrentTypingRound(event, body));
    if (action === 'end-typing' && method === 'POST') return json(200, await endTyping(event));
    if (action === 'reset-rounds' && method === 'POST') return json(200, await resetRounds(event));
    if (action === 'participants') return json(200, await listParticipants(event));
    if (action === 'clear-participants' && method === 'POST') return json(200, await clearParticipants(event, body));
    if (action === 'save-questions' && method === 'POST') return json(200, await saveQuestions(event, body));
    if (action === 'change-password' && method === 'POST') return json(200, await changePassword(event, body));
    if (action === 'export-participants') return exportParticipants(event);
    return json(404, { error: '요청한 기능을 찾을 수 없습니다.' });
  } catch (error) {
    console.error(error);
    const status = error.statusCode || 500;
    return json(status, { error: status >= 500 && !error.message ? '서버 오류가 발생했습니다.' : error.message });
  }
}
