import crypto from 'node:crypto';

const DEFAULT_PROMPTS = [
  { key: 'year-01', text: '올해도 수고하셨습니다. 내년에는 일은 술술 풀리고 퇴근은 칼같이 하겠습니다.' },
  { key: 'year-02', text: '반짝이는 트리처럼 우리의 아이디어도 반짝반짝 빛나는 한 해였습니다.' },
  { key: 'year-03', text: '붕어빵은 머리부터, 호빵은 반으로! 따뜻하고 달콤한 연말 보내세요.' },
  { key: 'year-04', text: '함께여서 든든했고, 같이여서 즐거웠던 우리의 2026년을 기억하겠습니다.' },
  { key: 'year-05', text: '산타 할아버지도 놀랄 만큼 빠르고 정확하게 이 문장을 입력해 주세요!' },
  { key: 'year-06', text: '회의는 짧게, 칭찬은 길게, 웃음은 크게! 새해에도 잘 부탁드립니다.' },
  { key: 'year-07', text: '눈꽃처럼 특별한 순간들이 차곡차곡 쌓이는 행복한 연말 되세요.' },
  { key: 'year-08', text: '케미가 통하면 일이 즐겁고, 마음을 이으면 내일이 더 기대됩니다.' },
  { key: 'year-09', text: '다사다난했던 한 해의 마침표를 찍고, 설레는 새 출발을 준비합니다.' },
  { key: 'year-10', text: '우리의 멋진 팀워크에 박수를! 내년에도 건강하고 행복하게 함께해요.' }
];

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

function response(statusCode, body) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) };
}
function fail(statusCode, message, code = 'REQUEST_FAILED') {
  return response(statusCode, { ok: false, code, message });
}
function requireEnv(name, minLength = 1) {
  const value = process.env[name] || '';
  if (value.length < minLength) throw new Error(`서버 환경 변수 ${name}을(를) 확인하세요.`);
  return value;
}
class RestQuery {
  constructor(client, table) { this.client = client; this.table = table; this.method = 'GET'; this.params = new URLSearchParams(); this.body = undefined; this.mode = 'many'; this.head = false; this.countRequested = false; this.prefer = []; }
  select(columns = '*', options = {}) { this.params.set('select', columns); if (options.count) { this.countRequested = true; this.prefer.push(`count=${options.count}`); } if (options.head) { this.head = true; this.method = 'HEAD'; } return this; }
  insert(value) { this.method = 'POST'; this.body = value; this.prefer.push('return=representation'); return this; }
  update(value) { this.method = 'PATCH'; this.body = value; this.prefer.push('return=representation'); return this; }
  upsert(value) { this.method = 'POST'; this.body = value; this.prefer.push('resolution=merge-duplicates', 'return=representation'); return this; }
  delete() { this.method = 'DELETE'; this.prefer.push('return=representation'); return this; }
  eq(column, value) { this.params.append(column, `eq.${value}`); return this; }
  neq(column, value) { this.params.append(column, `neq.${value}`); return this; }
  lte(column, value) { this.params.append(column, `lte.${value}`); return this; }
  gte(column, value) { this.params.append(column, `gte.${value}`); return this; }
  in(column, values) { this.params.append(column, `in.(${values.map(String).join(',')})`); return this; }
  not(column, operator, value) { this.params.append(column, `not.${operator}.${value}`); return this; }
  order(column, options = {}) { this.params.set('order', `${column}.${options.ascending === false ? 'desc' : 'asc'}`); return this; }
  limit(value) { this.params.set('limit', String(value)); return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybeSingle'; this.params.set('limit', '1'); return this; }
  then(resolve, reject) { return this.execute().then(resolve, reject); }
  async execute() {
    const query = this.params.toString();
    const url = `${this.client.url}/rest/v1/${encodeURIComponent(this.table)}${query ? `?${query}` : ''}`;
    const headers = { apikey: this.client.key, Accept: 'application/json' };
    // Legacy service_role keys are JWTs and can be used as a Bearer token.
    // New-format Supabase secret keys authenticate through the apikey header and are not JWTs.
    if (this.client.key.split('.').length === 3) headers.Authorization = `Bearer ${this.client.key}`;
    if (this.body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.prefer.length) headers.Prefer = [...new Set(this.prefer)].join(',');
    try {
      const res = await fetch(url, { method: this.method, headers, body: this.body === undefined ? undefined : JSON.stringify(this.body) });
      const text = this.head ? '' : await res.text();
      const parsed = text ? JSON.parse(text) : null;
      if (!res.ok) return { data: null, error: parsed || { message: `Supabase 요청 실패 (${res.status})` }, count: null };
      let data = parsed;
      if (this.mode === 'single') {
        if (!Array.isArray(parsed) || parsed.length !== 1) return { data: null, error: { message: '요청한 데이터 한 건을 찾지 못했습니다.', code: 'PGRST116' }, count: null };
        data = parsed[0];
      } else if (this.mode === 'maybeSingle') data = Array.isArray(parsed) ? (parsed[0] || null) : parsed;
      let count = null;
      if (this.countRequested) {
        const range = res.headers.get('content-range') || '';
        const match = range.match(/\/(\d+|\*)$/);
        count = match && match[1] !== '*' ? Number(match[1]) : null;
      }
      return { data, error: null, count };
    } catch (error) { return { data: null, error: { message: error.message, code: 'FETCH_ERROR' }, count: null }; }
  }
}
function db() {
  const url = requireEnv('SUPABASE_URL').replace(/\/$/, '');
  const key = requireEnv('SUPABASE_SECRET_KEY', 20);
  return { url, key, from(table) { return new RestQuery(this, table); } };
}
function clean(value, max, label) {
  const text = String(value ?? '').trim();
  if (!text || text.length > max) throw new Error(`${label}을(를) 확인해 주세요.`);
  return text;
}
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function safeEqual(a, b) {
  const aa = Buffer.from(sha256(a));
  const bb = Buffer.from(sha256(b));
  return crypto.timingSafeEqual(aa, bb);
}
function encode(data) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}
function signSession(payload) {
  const encoded = encode(payload);
  const sig = crypto.createHmac('sha256', requireEnv('ORAC_SESSION_SECRET', 32)).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}
function readSession(token) {
  try {
    const [encoded, sig] = String(token || '').split('.');
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac('sha256', requireEnv('ORAC_SESSION_SECRET', 32)).update(encoded).digest('base64url');
    if (!safeEqual(sig, expected)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.role !== 'admin' || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch { return null; }
}
function passwordHash(password) {
  const salt = crypto.randomBytes(18);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}
function verifyPassword(password, encoded) {
  try {
    const [kind, saltText, hashText] = String(encoded || '').split('$');
    if (kind !== 'scrypt' || !saltText || !hashText) return false;
    const actual = crypto.scryptSync(password, Buffer.from(saltText, 'base64url'), 64);
    const expected = Buffer.from(hashText, 'base64url');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
async function setting(client, key) {
  const { data, error } = await client.from('orac_settings').select('value').eq('key', key).maybeSingle();
  if (error) throw error;
  return data?.value ?? null;
}
async function setSetting(client, key, value) {
  const { error } = await client.from('orac_settings').upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw error;
}
async function promptCatalog(client) {
  const raw = await setting(client, 'game_prompts');
  if (!raw) return DEFAULT_PROMPTS;
  try {
    const values = JSON.parse(raw);
    if (!Array.isArray(values) || values.length !== DEFAULT_PROMPTS.length || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 300)) return DEFAULT_PROMPTS;
    return values.map((text, index) => ({ key: DEFAULT_PROMPTS[index].key, text: text.trim() }));
  } catch { return DEFAULT_PROMPTS; }
}
async function adminVersion(client) {
  return Number((await setting(client, 'admin_password_version')) || 0);
}
async function assertAdmin(client, token) {
  const session = readSession(token);
  if (!session) throw Object.assign(new Error('관리자 로그인이 필요합니다.'), { statusCode: 401 });
  const version = await adminVersion(client);
  if (Number(session.version) !== version) throw Object.assign(new Error('비밀번호가 변경되어 다시 로그인해야 합니다.'), { statusCode: 401 });
  return session;
}
function newAdminSession(version) {
  return signSession({ role: 'admin', version, exp: Date.now() + 8 * 60 * 60 * 1000 });
}
async function gameState(client) {
  const { data, error } = await client.from('orac_game_state').select('*').eq('id', 1).single();
  if (error) throw error;
  return data;
}
async function currentRound(client, id) {
  if (!id) return null;
  const { data, error } = await client.from('orac_rounds').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}
async function participantFromToken(client, token) {
  if (!token) return null;
  const tokenHash = sha256(token);

  // 기존 v4 토큰과 v4.1+ 세션을 동시에 확인해 인증 대기 시간을 줄입니다.
  const [legacyResult, sessionResult] = await Promise.all([
    client.from('orac_participants').select('*').eq('token_hash', tokenHash).maybeSingle(),
    client.from('orac_participant_sessions').select('participant_id').eq('token_hash', tokenHash).maybeSingle()
  ]);
  if (legacyResult.error) throw legacyResult.error;
  if (sessionResult.error) throw sessionResult.error;
  if (legacyResult.data) return legacyResult.data;
  if (!sessionResult.data) return null;

  const { data: participant, error } = await client.from('orac_participants').select('*').eq('id', sessionResult.data.participant_id).maybeSingle();
  if (error) throw error;
  return participant;
}
async function summaries(client) {
  const { data, error } = await client.from('orac_rounds')
    .select('id,round_no,prompt_text,status,started_at,ended_at,winner_department,winner_name,winner_elapsed_ms')
    .eq('status', 'completed').order('round_no', { ascending: true });
  if (error) throw error;
  return data || [];
}
async function publicStatus(client) {
  const state = await gameState(client);
  return {
    ok: true,
    phase: state.phase,
    round: state.current_round_id ? { id: state.current_round_id } : null,
    updatedAt: state.updated_at || null
  };
}

async function publicState(client, participantToken) {
  const [state, participant] = await Promise.all([
    gameState(client),
    participantFromToken(client, participantToken)
  ]);
  const round = await currentRound(client, state.current_round_id);
  let mine = null;
  if (round && participant) {
    const { data: row, error } = await client.from('orac_submissions')
      .select('elapsed_ms').eq('round_id', round.id).eq('participant_id', participant.id).maybeSingle();
    if (error) throw error;
    if (row) mine = { elapsedMs: row.elapsed_ms };
  }
  return {
    ok: true,
    phase: state.phase,
    participant: participant ? { department: participant.department, employeeNo: participant.employee_no, name: participant.name } : null,
    round: round ? { id: round.id, roundNo: round.round_no, prompt: state.phase === 'active' ? round.prompt_text : null, startedAt: round.started_at } : null,
    mine,
    summaries: state.phase === 'ended' ? await summaries(client) : []
  };
}
async function finalizeRound(client, round) {
  if (!round || round.status === 'completed') return round;
  const { data: winnerRows, error: winnerError } = await client.from('orac_submissions')
    .select('id,participant_id,elapsed_ms').eq('round_id', round.id).eq('is_correct', true).order('id', { ascending: true }).limit(1);
  if (winnerError) throw winnerError;
  const winner = winnerRows?.[0] || null;
  let patch = { status: 'completed', ended_at: new Date().toISOString(), winner_submission_id: null, winner_department: null, winner_employee_no: null, winner_name: null, winner_elapsed_ms: null };
  if (winner) {
    const { data: person, error } = await client.from('orac_participants').select('department,employee_no,name').eq('id', winner.participant_id).single();
    if (error) throw error;
    patch = { ...patch, winner_submission_id: winner.id, winner_department: person.department, winner_employee_no: person.employee_no, winner_name: person.name, winner_elapsed_ms: winner.elapsed_ms };
  }
  const { data, error } = await client.from('orac_rounds').update(patch).eq('id', round.id).select('*').single();
  if (error) throw error;
  return data;
}
async function adminPulse(client) {
  const [state, participantResult] = await Promise.all([
    gameState(client),
    client.from('orac_participants').select('id', { count: 'exact', head: true })
  ]);
  if (participantResult.error) throw participantResult.error;
  let submissionCount = 0;
  if (state.current_round_id) {
    const result = await client.from('orac_submissions').select('id', { count: 'exact', head: true }).eq('round_id', state.current_round_id);
    if (result.error) throw result.error;
    submissionCount = result.count || 0;
  }
  return {
    ok: true,
    phase: state.phase,
    currentRoundId: state.current_round_id,
    participantCount: participantResult.count || 0,
    submissionCount,
    updatedAt: state.updated_at || null
  };
}

async function adminDashboard(client) {
  // 서로 독립적인 조회는 병렬 실행하고, 현재 라운드는 이미 가져온 라운드 목록에서 찾습니다.
  const [state, participantResult, roundResult, prompts] = await Promise.all([
    gameState(client),
    client.from('orac_participants').select('id,department,employee_no,name,created_at').order('created_at', { ascending: true }),
    client.from('orac_rounds').select('*').neq('status', 'reset').order('round_no', { ascending: true }),
    promptCatalog(client)
  ]);
  if (participantResult.error) throw participantResult.error;
  if (roundResult.error) throw roundResult.error;
  const participants = participantResult.data || [];
  const rounds = roundResult.data || [];
  const round = state.current_round_id ? rounds.find(item => item.id === state.current_round_id) || await currentRound(client, state.current_round_id) : null;
  let submissions = [];
  if (round) {
    const { data, error } = await client.from('orac_submissions')
      .select('id,participant_id,answer,is_correct,elapsed_ms,created_at').eq('round_id', round.id).order('id', { ascending: true });
    if (error) throw error;
    const people = new Map(participants.map(person => [person.id, person]));
    submissions = (data || []).map((row, index) => ({ ...row, order: index + 1, participant: people.get(row.participant_id) || null }));
  }
  return { ok: true, phase: state.phase, stateUpdatedAt: state.updated_at || null, round, participants, submissions, rounds, prompts: prompts.map(item => item.text), promptCount: prompts.length };
}

async function dispatch(body) {
  const client = db();
  const action = String(body.action || 'state');

  if (action === 'health') {
    await gameState(client);
    return { ok: true, service: 'chemiieum-minigame-v4.3.1' };
  }
  if (action === 'status') return publicStatus(client);
  if (action === 'state') return publicState(client, body.participantToken);

  if (action === 'register') {
    const department = clean(body.department, 60, '부서');
    const employeeNo = clean(body.employeeNo, 40, '사번');
    const name = clean(body.name, 40, '이름');
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(token);
    const { data: existing, error: findError } = await client.from('orac_participants').select('id,department,employee_no,name').eq('employee_no', employeeNo).maybeSingle();
    if (findError) throw findError;
    let participant = existing;
    let reconnected = false;

    if (existing) {
      if (existing.department !== department || existing.name !== name) {
        throw Object.assign(new Error('이미 등록된 사번입니다. 처음 등록한 부서와 이름을 동일하게 입력해 주세요.'), { statusCode: 409, code: 'IDENTITY_MISMATCH' });
      }
      reconnected = true;
    } else {
      const { data, error } = await client.from('orac_participants').insert({ department, employee_no: employeeNo, name, token_hash: tokenHash }).select('id,department,employee_no,name').single();
      if (error) throw error;
      participant = data;
    }

    // 같은 참가자가 여러 브라우저에서 동시에 접속할 수 있도록 토큰을
    // 참가자 행에 덮어쓰지 않고 세션 행으로 추가합니다.
    const { error: sessionError } = await client.from('orac_participant_sessions').insert({ participant_id: participant.id, token_hash: tokenHash });
    if (sessionError) throw sessionError;
    return {
      ok: true,
      participantToken: token,
      reconnected,
      participant: { department: participant.department, employeeNo: participant.employee_no, name: participant.name }
    };
  }

  if (action === 'submit') {
    const answer = String(body.answer ?? '');
    if (!answer || answer.length > 1000) throw new Error('답안을 확인해 주세요.');
    const requestedRoundId = String(body.roundId || '');
    // 참가자 인증, 게임 상태, 현재 라운드 조회를 동시에 시작해 제출 대기 시간을 줄입니다.
    const [participant, state, requestedRound] = await Promise.all([
      participantFromToken(client, body.participantToken),
      gameState(client),
      requestedRoundId ? currentRound(client, requestedRoundId) : Promise.resolve(null)
    ]);
    if (!participant) throw Object.assign(new Error('참가자 등록을 다시 해 주세요.'), { statusCode: 401 });
    if (state.phase !== 'active' || !state.current_round_id) throw new Error('현재 답안을 접수하는 라운드가 아닙니다.');
    const round = requestedRound?.id === state.current_round_id ? requestedRound : await currentRound(client, state.current_round_id);
    if (!round || round.status !== 'active') throw new Error('현재 답안을 접수하는 라운드가 아닙니다.');
    const serverElapsedMs = Math.max(0, Date.now() - new Date(round.started_at).getTime());
    const clickedElapsedMs = Number(body.clientElapsedMs);
    // 버튼을 누른 순간의 화면 타이머를 저장하되, 서버 시간과 5초 이상 차이나면 서버 값을 사용합니다.
    // 우승자는 기존과 동일하게 서버에 먼저 접수된 정답 순서로 결정됩니다.
    const clientTimingIsPlausible = Number.isFinite(clickedElapsedMs)
      && clickedElapsedMs >= 0
      && clickedElapsedMs <= serverElapsedMs + 1500
      && Math.abs(serverElapsedMs - clickedElapsedMs) <= 5000;
    const elapsedMs = Math.round(clientTimingIsPlausible ? clickedElapsedMs : serverElapsedMs);
    const { data, error } = await client.from('orac_submissions').insert({
      round_id: round.id,
      participant_id: participant.id,
      answer,
      is_correct: answer === round.prompt_text,
      elapsed_ms: elapsedMs
    }).select('id,elapsed_ms,created_at').single();
    if (error) {
      if (error.code === '23505') throw new Error('이 라운드에는 이미 답안을 제출했습니다.');
      throw error;
    }
    return { ok: true, elapsedMs: data.elapsed_ms };
  }

  if (action === 'adminLogin') {
    const password = String(body.password || '');
    const storedHash = await setting(client, 'admin_password_hash');
    const valid = storedHash ? verifyPassword(password, storedHash) : safeEqual(password, requireEnv('ORAC_ADMIN_PASSWORD', 8));
    if (!valid) throw Object.assign(new Error('관리자 비밀번호가 올바르지 않습니다.'), { statusCode: 401 });
    const version = await adminVersion(client);
    return { ok: true, adminToken: newAdminSession(version), expiresInHours: 8 };
  }

  // 자주 호출되는 관리자 동기화는 인증과 데이터 조회를 병렬 처리합니다.
  // 인증이 실패하면 조회 결과는 외부로 반환되지 않습니다.
  if (action === 'adminPulse') {
    const [, pulse] = await Promise.all([assertAdmin(client, body.adminToken), adminPulse(client)]);
    return pulse;
  }
  if (action === 'adminState') {
    const [, dashboard] = await Promise.all([assertAdmin(client, body.adminToken), adminDashboard(client)]);
    return dashboard;
  }

  await assertAdmin(client, body.adminToken);

  if (action === 'updateQuestions') {
    if (!Array.isArray(body.questions) || body.questions.length !== DEFAULT_PROMPTS.length) throw new Error('10개 문제를 모두 입력해 주세요.');
    const questions = body.questions.map((value, index) => clean(value, 300, `${index + 1}번 문제`));
    if (new Set(questions).size !== questions.length) throw new Error('같은 문장을 중복으로 저장할 수 없습니다.');
    await setSetting(client, 'game_prompts', JSON.stringify(questions));
    return { ok: true, prompts: questions };
  }

  if (action === 'startRound') {
    const state = await gameState(client);
    if (state.phase === 'active') throw new Error('이미 진행 중인 라운드가 있습니다.');
    if (state.phase === 'ended') throw new Error('게임이 종료되었습니다. 전체 라운드 초기화 후 새 게임을 시작해 주세요.');
    if (state.phase === 'closed') throw new Error('먼저 다음 라운드 대기 버튼을 눌러 주세요.');
    const [usedResult, prompts, lastResult] = await Promise.all([
      client.from('orac_rounds').select('prompt_key').in('status', ['active', 'completed']),
      promptCatalog(client),
      client.from('orac_rounds').select('round_no').order('round_no', { ascending: false }).limit(1)
    ]);
    const { data: usedRows, error: usedError } = usedResult;
    if (usedError) throw usedError;
    const used = new Set((usedRows || []).map(row => row.prompt_key));
    const available = prompts.filter(item => !used.has(item.key));
    if (!available.length) throw new Error(`준비된 ${prompts.length}개 문제를 모두 사용했습니다. 게임을 종료하거나 전체 라운드를 초기화해 주세요.`);
    const prompt = available[crypto.randomInt(available.length)];
    const { data: lastRound, error: lastError } = lastResult;
    if (lastError) throw lastError;
    const roundNo = (lastRound?.[0]?.round_no || 0) + 1;
    const { data: round, error } = await client.from('orac_rounds').insert({ round_no: roundNo, prompt_key: prompt.key, prompt_text: prompt.text, status: 'active', started_at: new Date().toISOString() }).select('*').single();
    if (error) throw error;
    const { error: stateError } = await client.from('orac_game_state').update({ phase: 'active', current_round_id: round.id, updated_at: new Date().toISOString() }).eq('id', 1);
    if (stateError) throw stateError;
    return { ok: true, round };
  }

  if (action === 'closeRound') {
    const state = await gameState(client);
    const round = await currentRound(client, state.current_round_id);
    if (!round) throw new Error('마감할 라운드가 없습니다.');
    const closed = await finalizeRound(client, round);
    const { error } = await client.from('orac_game_state').update({ phase: 'closed', updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) throw error;
    return { ok: true, round: closed };
  }

  if (action === 'nextRoundWait') {
    const state = await gameState(client);
    const round = await currentRound(client, state.current_round_id);
    if (round?.status === 'active') await finalizeRound(client, round);
    const { error } = await client.from('orac_game_state').update({ phase: 'waiting', current_round_id: null, updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) throw error;
    return { ok: true };
  }

  if (action === 'resetCurrentRound') {
    const state = await gameState(client);
    if (!state.current_round_id) throw new Error('초기화할 현재 라운드가 없습니다.');
    const { error: stateError } = await client.from('orac_game_state').update({ phase: 'waiting', current_round_id: null, updated_at: new Date().toISOString() }).eq('id', 1);
    if (stateError) throw stateError;
    const { error } = await client.from('orac_rounds').delete().eq('id', state.current_round_id);
    if (error) throw error;
    return { ok: true };
  }

  if (action === 'resetAllRounds') {
    const { error: stateError } = await client.from('orac_game_state').update({ phase: 'waiting', current_round_id: null, updated_at: new Date().toISOString() }).eq('id', 1);
    if (stateError) throw stateError;
    const { error } = await client.from('orac_rounds').delete().gte('round_no', 1);
    if (error) throw error;
    return { ok: true };
  }

  if (action === 'endGame') {
    const state = await gameState(client);
    const round = await currentRound(client, state.current_round_id);
    if (round?.status === 'active') await finalizeRound(client, round);
    const { error } = await client.from('orac_game_state').update({ phase: 'ended', updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) throw error;
    return { ok: true, summaries: await summaries(client) };
  }

  if (action === 'resetParticipants') {
    const { error } = await client.from('orac_participants').delete().not('id', 'is', null);
    if (error) throw error;
    return { ok: true };
  }

  if (action === 'changePassword') {
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!newPassword || newPassword.length > 128) throw new Error('새 비밀번호를 입력해 주세요.');
    if (safeEqual(currentPassword, newPassword)) throw new Error('현재 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
    const storedHash = await setting(client, 'admin_password_hash');
    const valid = storedHash ? verifyPassword(currentPassword, storedHash) : safeEqual(currentPassword, requireEnv('ORAC_ADMIN_PASSWORD', 8));
    if (!valid) throw Object.assign(new Error('현재 관리자 비밀번호가 올바르지 않습니다.'), { statusCode: 401 });
    const version = (await adminVersion(client)) + 1;
    await setSetting(client, 'admin_password_hash', passwordHash(newPassword));
    await setSetting(client, 'admin_password_version', String(version));
    return { ok: true, adminToken: newAdminSession(version) };
  }

  throw Object.assign(new Error('지원하지 않는 요청입니다.'), { statusCode: 404 });
}

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') return response(204, {});
  if (event.httpMethod !== 'POST') return fail(405, 'POST 요청만 사용할 수 있습니다.', 'METHOD_NOT_ALLOWED');
  try {
    const body = JSON.parse(event.body || '{}');
    return response(200, await dispatch(body));
  } catch (error) {
    console.error('game function error', { message: error?.message, code: error?.code, details: error?.details });
    const status = Number(error?.statusCode) || 400;
    const setupHint = ['42P01', 'PGRST205'].includes(error?.code) ? ' 기존 v4 사이트는 Supabase에서 migration_v4_1.sql을, 새 설치는 setup.sql을 실행했는지 확인해 주세요.' : '';
    return fail(status, `${error?.message || '요청을 처리하지 못했습니다.'}${setupHint}`, error?.code || 'REQUEST_FAILED');
  }
}
