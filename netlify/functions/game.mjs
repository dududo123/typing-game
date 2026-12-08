import crypto from 'node:crypto';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || '';
const SESSION_SECRET = process.env.ORAC_SESSION_SECRET || '';
const INITIAL_ADMIN_PASSWORD = process.env.ORAC_ADMIN_PASSWORD || '';
const MAX_PARTICIPANTS = 350;
const TELEPATHY_VOTE_MS = 10000;
const TELEPATHY_QUESTIONS = 7;
const TYPING_ROUND_MS = 30000;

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
function telepathyPhase(session, now = Date.now()) {
  if (!session) return { phase: 'waiting', index: -1, remainingMs: 0 };
  const index = Math.max(0, Number(session.current_question) || 0);
  if (session.status === 'finished') return { phase: 'finished', index, remainingMs: 0 };
  const starts = Date.parse(session.phase_starts_at || session.starts_at || 0);
  const ends = Date.parse(session.phase_ends_at || session.ends_at || 0);
  if (!starts || !ends) return { phase: 'waiting', index, remainingMs: 0 };
  if (now < starts) return { phase: 'countdown', index, remainingMs: starts - now };
  if (now < ends) return { phase: 'voting', index, remainingMs: ends - now };
  return { phase: 'result', index, remainingMs: 0 };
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
    return db(`rds_telepathy_winners?select=prize_no,score,participant:rds_participants(name,department)&session_id=eq.${encodeURIComponent(sessionId)}&order=prize_no.asc`);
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
  const [state, participant, registeredCount] = await Promise.all([getGameState(), getParticipant(auth.pid), participantCount()]);
  if (!participant) throw Object.assign(new Error('참가 등록 명단이 초기화되었습니다. 다시 등록해 주세요.'), { statusCode: 401 });
  const session = await getSession(state.active_session_id);
  const base = { serverNow: Date.now(), selectedGame: state.selected_game, screen: state.screen, participant, capacity: MAX_PARTICIPANTS, registeredCount };
  if (!session || session.game_type !== state.selected_game) return { ...base, phase: 'waiting' };
  if (state.selected_game === 'typing' && state.screen === 'waiting' && session.status !== 'finished') return { ...base, sessionId: session.id, phase: 'waiting' };
  if (state.selected_game === 'telepathy') {
    const timing = telepathyPhase(session);
    const questions = Array.isArray(session.question_order) ? session.question_order : [];
    const question = questions[timing.index] || null;
    let aggregate = null; let myVote = null; let voteCount = 0; let myScore = null;
    if (timing.index >= 0 && timing.phase !== 'countdown') {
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
    return { ...base, sessionId: session.id, sessionStatus: session.status, ...timing, question, questionNumber: timing.index + 1, totalQuestions: 7, aggregate, voteCount, myVote, myScore, isTieBreak: timing.index >= TELEPATHY_QUESTIONS, tieCandidateCount: session.tiebreak_state?.candidateIds?.length || 0, winners };
  }
  const rounds = await db(`rds_typing_rounds?select=*&session_id=eq.${session.id}&order=round_no.desc&limit=1`);
  const round = rounds[0] || null;
  if (!round) return { ...base, sessionId: session.id, phase: session.status === 'finished' ? 'finished' : 'waiting', winners: session.status === 'finished' ? await publicWinners(session.id, 'typing') : [] };
  const now = Date.now(); const starts = Date.parse(round.starts_at); const ends = Date.parse(round.ends_at);
  let phase = round.status === 'closed' ? 'result' : now < starts ? 'countdown' : now <= ends ? 'typing' : 'awaiting_close';
  if (session.status === 'finished') phase = 'finished';
  const mine = await db(`rds_typing_answers?select=elapsed_ms,is_correct&round_id=eq.${round.id}&participant_id=eq.${auth.pid}&limit=1`);
  return { ...base, sessionId: session.id, phase, round: { id: round.id, number: round.round_no, prompt: round.prompt, startsAt: round.starts_at, endsAt: round.ends_at }, mySubmission: mine[0] || null, winners: phase === 'finished' ? await publicWinners(session.id, 'typing') : [] };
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

async function submitTyping(event, body) {
  const auth = requireParticipant(event);
  const roundId = clean(body.roundId, 80); const answer = String(body.answer ?? '').slice(0, 500);
  const rounds = await db(`rds_typing_rounds?select=*&id=eq.${encodeURIComponent(roundId)}&limit=1`);
  const round = rounds[0]; const now = Date.now();
  if (!round || round.status !== 'open' || now < Date.parse(round.starts_at) || now > Date.parse(round.ends_at)) throw Object.assign(new Error('답안 접수 시간이 아닙니다.'), { statusCode: 409 });
  const elapsed = Math.max(0, now - Date.parse(round.starts_at));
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
  const [state, count, questions] = await Promise.all([
    getGameState(), participantCount(), db('rds_questions?select=*&order=category.asc,sort_order.asc,id.asc&limit=100'),
  ]);
  const session = await getSession(state.active_session_id);
  const result = { authenticated: true, serverNow: Date.now(), state, participantCount: count, capacity: MAX_PARTICIPANTS, questions, session };
  if (!session) return result;
  if (session.game_type === 'telepathy') {
    const timing = telepathyPhase(session);
    let aggregate = null; let voteCount = 0;
    if (timing.index >= 0 && timing.phase !== 'countdown') {
      const currentAggregate = await telepathyAggregate(session.id, timing.index);
      voteCount = currentAggregate.total;
      if (timing.phase === 'result' || timing.phase === 'finished') aggregate = currentAggregate;
    }
    const winners = session.status === 'finished' ? await publicWinners(session.id, 'telepathy') : [];
    return { ...result, timing, aggregate, voteCount, winners };
  }
  const rounds = await db(`rds_typing_rounds?select=*&session_id=eq.${session.id}&order=round_no.desc&limit=50`);
  const current = rounds[0] || null;
  let answers = [];
  if (current) {
    if (current.status === 'closed') {
      answers = await db(`rds_typing_answers?select=answer,elapsed_ms,is_correct,participant:rds_participants(name,department,employee_no)&round_id=eq.${current.id}&order=elapsed_ms.asc&limit=400`);
    } else {
      const hidden = await db(`rds_typing_answers?select=id&round_id=eq.${current.id}&limit=400`);
      answers = hidden.map(() => ({ hidden: true }));
    }
  }
  const winners = session.status === 'finished' ? await publicWinners(session.id, 'typing') : [];
  return { ...result, rounds, currentRound: current, answers, winners };
}

async function selectGame(event, body) {
  requireAdmin(event);
  const selected = body.game === 'typing' || body.game === 'telepathy' ? body.game : null;
  if (!selected) throw Object.assign(new Error('게임을 선택해 주세요.'), { statusCode: 400 });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: selected, active_session_id: null, screen: 'waiting', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, selectedGame: selected };
}

async function startTelepathy(event) {
  requireAdmin(event);
  const [preference, work] = await Promise.all([
    db('rds_questions?select=id,category,prompt,option_a,option_b&category=eq.preference&active=eq.true&order=sort_order.asc&limit=20'),
    db('rds_questions?select=id,category,prompt,option_a,option_b&category=eq.work&active=eq.true&order=sort_order.asc&limit=20'),
  ]);
  if (preference.length < 3 || work.length < 4) throw Object.assign(new Error('활성 문제는 취향 3개 이상, 업무 스타일 4개 이상이어야 합니다.'), { statusCode: 409 });
  const selectedPreference = shuffled(preference).slice(0, 3);
  const order = [...selectedPreference.slice(0, 2), ...shuffled([selectedPreference[2], ...shuffled(work).slice(0, 4)])].map(q => ({ id: q.id, category: q.category, prompt: q.prompt, optionA: q.option_a, optionB: q.option_b }));
  const starts = new Date(Date.now() + 3000);
  const ends = new Date(starts.getTime() + TELEPATHY_VOTE_MS);
  const inserted = await db('rds_sessions', { method: 'POST', body: {
    game_type: 'telepathy', status: 'running', question_order: order,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(), current_question: 0,
    phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(),
    tiebreak_state: { points: {}, rounds: [], candidateIds: [] },
  }, headers: { Prefer: 'return=representation' } });
  const session = inserted[0];
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'telepathy', active_session_id: session.id, screen: 'game', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, sessionId: session.id, startsAt: session.starts_at, order };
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
  let start = 0;
  while (start < ranked.length && start < 3) {
    const first = ranked[start];
    let end = start + 1;
    while (end < ranked.length && ranked[end].score === first.score && ranked[end].tiePoints === first.tiePoints) end++;
    if (end - start > 1) return ranked.slice(start, end).map(p => p.id);
    start = end;
  }
  return [];
}

async function beginTelepathyQuestion(session, index, patch = {}) {
  const starts = new Date(Date.now() + 3000);
  const ends = new Date(starts.getTime() + TELEPATHY_VOTE_MS);
  await db(`rds_sessions?id=eq.${session.id}`, { method: 'PATCH', body: {
    current_question: index, phase_starts_at: starts.toISOString(), phase_ends_at: ends.toISOString(),
    ends_at: ends.toISOString(), ...patch,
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
  if (timing.phase !== 'result') throw Object.assign(new Error('현재 문제의 10초 투표가 끝난 뒤 진행해 주세요.'), { statusCode: 409 });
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
  const starts = new Date(Date.now() + 3000); const ends = new Date(starts.getTime() + TYPING_ROUND_MS);
  const inserted = await db('rds_typing_rounds', { method: 'POST', body: { session_id: session.id, round_no: (prior[0]?.round_no || 0) + 1, prompt, starts_at: starts.toISOString(), ends_at: ends.toISOString(), status: 'open' }, headers: { Prefer: 'return=representation' } });
  await db('rds_game_state?id=eq.1', { method: 'PATCH', body: { selected_game: 'typing', active_session_id: session.id, screen: 'game', updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  return { ok: true, round: inserted[0] };
}
async function closeTypingRound(event, body) {
  requireAdmin(event);
  const roundId = clean(body.roundId, 80);
  const rounds = await db(`rds_typing_rounds?select=*&id=eq.${encodeURIComponent(roundId)}&limit=1`); const round = rounds[0];
  if (!round) throw Object.assign(new Error('라운드를 찾을 수 없습니다.'), { statusCode: 404 });
  await db(`rds_typing_rounds?id=eq.${round.id}`, { method: 'PATCH', body: { status: 'closed', closed_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
  const winner = await db(`rds_typing_answers?select=participant_id,elapsed_ms&round_id=eq.${round.id}&is_correct=eq.true&order=elapsed_ms.asc,submitted_at.asc&limit=1`);
  if (winner[0]) {
    await db('rds_typing_winners?on_conflict=round_id', { method: 'POST', body: { round_id: round.id, session_id: round.session_id, participant_id: winner[0].participant_id, elapsed_ms: winner[0].elapsed_ms }, headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' } });
  }
  return { ok: true, hasWinner: Boolean(winner[0]) };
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
    const id = Number(q.id); const category = ['preference','work','typing'].includes(q.category) ? q.category : null;
    const prompt = clean(q.prompt, 300); const optionA = category === 'typing' ? null : clean(q.optionA, 120); const optionB = category === 'typing' ? null : clean(q.optionB, 120);
    if (!id || !category || !prompt || (category !== 'typing' && (!optionA || !optionB))) throw Object.assign(new Error('문제와 선택지를 모두 입력해 주세요.'), { statusCode: 400 });
    await db(`rds_questions?id=eq.${id}`, { method: 'PATCH', body: { prompt, option_a: optionA, option_b: optionB, active: q.active !== false, updated_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } });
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

export async function handler(event) {
  try {
    assertEnvironment();
    const action = event.queryStringParameters?.action || 'health';
    const method = event.httpMethod || 'GET';
    if (method === 'OPTIONS') return { statusCode: 204, headers: { allow: 'GET, POST, OPTIONS' }, body: '' };
    const body = method === 'POST' ? parseBody(event) : {};
    if (action === 'health') return json(200, { ok: true, service: 'R&D본부 소통게임', version: '5.1.0', serverNow: Date.now() });
    if (action === 'register' && method === 'POST') return json(200, await register(body));
    if (action === 'state') return json(200, await participantState(event));
    if (action === 'vote' && method === 'POST') return json(200, await submitVote(event, body));
    if (action === 'typing-submit' && method === 'POST') return json(200, await submitTyping(event, body));
    // Await here so admin-login rejections are handled by this function's JSON error response.
    if (action === 'admin-login' && method === 'POST') return await adminLogin(body);
    if (action === 'admin-logout' && method === 'POST') return json(200, { ok: true }, { 'set-cookie': 'rds_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
    if (action === 'admin-state') return json(200, await adminState(event));
    if (action === 'select-game' && method === 'POST') return json(200, await selectGame(event, body));
    if (action === 'start-telepathy' && method === 'POST') return json(200, await startTelepathy(event));
    if ((action === 'next-telepathy' || action === 'finalize-telepathy') && method === 'POST') return json(200, await advanceTelepathy(event));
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
