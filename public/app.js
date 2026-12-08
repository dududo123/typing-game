const app = document.querySelector('#app');
const toastEl = document.querySelector('#toast');
const modalRoot = document.querySelector('#modal-root');
const isAdmin = new URLSearchParams(location.search).get('mode') === 'admin';
document.querySelector('#mode-link').textContent = isAdmin ? '참가자 화면' : '관리자 화면';
document.querySelector('#mode-link').href = isAdmin ? '/' : '/?mode=admin';

const API = '/.netlify/functions/game';
let participantToken = localStorage.getItem('rds_participant_token') || '';
let participantInfo = JSON.parse(localStorage.getItem('rds_participant_info') || 'null');
let participantState = null;
let participantKey = '';
let adminState = null;
let adminTab = 'game';
let pollTimer = null;
let ticking = null;
let typingDraft = '';
let typingRoundId = '';
let adminLoggedIn = false;
let practiceTimer = null;
let practiceStartedAt = 0;
const PRACTICE = '간장공장공장장은 간공장장이고 공장공장공장장은 공공장장이다.';

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;' }[char]));
const fmtMs = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(2)}초`;
const fmtClock = ms => `${Math.max(0, Math.ceil(ms / 1000))}`;
function toast(message, type = 'info') {
  toastEl.textContent = message;
  toastEl.style.background = type === 'error' ? '#9f1730' : type === 'success' ? '#087443' : '#10233f';
  toastEl.classList.add('show');
  clearTimeout(toastEl._timer); toastEl._timer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}
async function api(action, options = {}) {
  const headers = { ...(options.body ? { 'content-type':'application/json' } : {}), ...(participantToken ? { 'x-participant-token': participantToken } : {}) };
  const response = await fetch(`${API}?action=${encodeURIComponent(action)}`, { method: options.method || (options.body ? 'POST' : 'GET'), credentials:'same-origin', headers, body: options.body ? JSON.stringify(options.body) : undefined });
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) throw new Error('서버 요청에 실패했습니다.');
    return response;
  }
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || '요청에 실패했습니다.'); error.status = response.status; throw error; }
  return data;
}
function buttonBusy(button, busy, label = '처리 중…') {
  if (!button) return;
  if (busy) { button.dataset.label = button.textContent; button.textContent = label; button.disabled = true; }
  else { button.textContent = button.dataset.label || button.textContent; button.disabled = false; }
}
function showModal(html) { modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal next-round-dialog">${html}</section></div>`; }
function closeModal() { modalRoot.innerHTML = ''; }
window.closeGameModal = closeModal;

function registrationView(message = '') {
  clearInterval(practiceTimer);
  app.innerHTML = `<section class="card grid2">
    <div><span class="eyebrow">🎮 R&amp;D본부 모두 함께</span><h1 class="title">누구보다 빠르게<br>남들과는 다르게</h1><p class="subtitle">타이핑과 케미 텔레파시로 함께 소통하고 상품에 도전하세요.</p><img class="art" src="/assets/orac-login.webp" alt="휴대폰으로 소통게임에 참여하는 ORAC 캐릭터"></div>
    <form id="register-form" class="form-grid"><h2>참가 등록</h2>${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
      <label>부서<input name="department" maxlength="80" required autocomplete="organization" value="${escapeHtml(participantInfo?.department || '')}"></label>
      <label>사번<input name="employeeNo" maxlength="40" required inputmode="text" value="${escapeHtml(participantInfo?.employeeNo || '')}"></label>
      <label>이름<input name="name" maxlength="80" required autocomplete="name" value="${escapeHtml(participantInfo?.name || '')}"></label>
      <button class="coral wide" type="submit">게임에 참여하기</button>
      <p class="hint">이미 등록했다면 처음 등록한 부서·사번·이름을 그대로 입력해 다른 브라우저에서도 다시 접속할 수 있습니다. 참가 정원은 350명입니다.</p>
    </form>
  </section><div class="center muted" style="margin-top:28px;font-size:12px">R&amp;D본부 소통게임 · ORAC!</div>`;
  document.querySelector('#register-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = event.submitter; buttonBusy(button, true);
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget));
      const result = await api('register', { body: values });
      participantToken = result.token; participantInfo = result.participant;
      localStorage.setItem('rds_participant_token', participantToken); localStorage.setItem('rds_participant_info', JSON.stringify(participantInfo));
      participantKey = ''; await refreshParticipant(); startParticipantPolling(); toast('참가 등록이 완료되었습니다.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { buttonBusy(button, false); }
  });
}
function participantShell(content, gameName = '') {
  return `<section class="topline"><span class="pill"><span class="dot"></span>${escapeHtml(participantInfo?.department || '')} · ${escapeHtml(participantInfo?.name || '')}</span><button id="participant-logout" class="ghost">로그아웃</button></section>
  <section class="card">${gameName ? `<span class="eyebrow">${escapeHtml(gameName)}</span>` : ''}${content}</section>`;
}
function wireParticipantLogout() {
  document.querySelector('#participant-logout')?.addEventListener('click', () => {
    participantToken = ''; participantState = null; participantKey = '';
    localStorage.removeItem('rds_participant_token');
    clearTimeout(pollTimer); clearInterval(practiceTimer); registrationView();
  });
}
function waitingView(state) {
  const name = state.selectedGame === 'telepathy' ? '케미 텔레파시' : '타이핑게임';
  app.innerHTML = participantShell(`<div class="center"><span class="eyebrow"><span class="dot"></span> 참가 완료 · ${name}</span><h1 class="title">${escapeHtml(state.participant?.name || participantInfo?.name || '')}님, 잠시만 기다려 주세요!</h1><p class="subtitle">관리자가 게임을 시작하면 이 화면이 자동으로 바뀝니다.</p><img class="waiting-art" src="/assets/orac-waiting.webp" alt="벤치에서 기다리는 ORAC 캐릭터">${state.selectedGame === 'typing' ? `<div class="practice"><h2>기다리는 동안 손풀기</h2><p class="practice-text">${PRACTICE}</p><div id="practice-idle"><button id="practice-start" class="yellow">연습 게임 시작</button></div><div id="practice-play" class="hidden"><textarea id="practice-answer" placeholder="위 문장을 정확히 입력하세요"></textarea><div class="practice-actions"><span class="pill timer" id="practice-time">0.00초</span><button id="practice-done">연습 제출</button></div><div id="practice-result" class="notice hidden"></div></div></div>` : '<p class="muted">내 취향이 아니라 오늘 더 많은 사람이 선택할 쪽을 예상해 보세요.</p>'}</div>`, name);
  wireParticipantLogout(); wirePractice();
}
function wirePractice() {
  const start = document.querySelector('#practice-start');
  if (!start) return;
  start.addEventListener('click', () => {
    document.querySelector('#practice-idle').classList.add('hidden');
    document.querySelector('#practice-play').classList.remove('hidden');
    const answer = document.querySelector('#practice-answer'); answer.focus(); practiceStartedAt = performance.now();
    clearInterval(practiceTimer); practiceTimer = setInterval(() => { const el = document.querySelector('#practice-time'); if (el) el.textContent = `${((performance.now() - practiceStartedAt) / 1000).toFixed(2)}초`; }, 50);
  });
  document.querySelector('#practice-done')?.addEventListener('click', () => {
    clearInterval(practiceTimer); const took = (performance.now() - practiceStartedAt) / 1000;
    const ok = document.querySelector('#practice-answer').value === PRACTICE; const result = document.querySelector('#practice-result');
    result.classList.remove('hidden'); result.textContent = ok ? `정확해요! ${took.toFixed(2)}초가 걸렸습니다. 본게임도 준비 완료!` : `${took.toFixed(2)}초! 아직 다른 글자가 있어요. 문장부호와 띄어쓰기까지 확인해 보세요.`;
  });
}
function winnersView(state) {
  const winners = state.winners || [];
  const isTelepathy = state.selectedGame === 'telepathy';
  app.innerHTML = participantShell(`<div class="centered"><span class="eyebrow">게임 종료</span><h2 class="game-title">🎉 결과 발표</h2><p>${isTelepathy ? '7문제 합산 점수 상위 당첨자입니다.' : '각 라운드의 가장 빠른 정답자입니다.'}</p>${isTelepathy && state.myScore !== null ? `<div class="my-score-card"><span>내 다수 선택</span><strong>${state.myScore} / 7개</strong></div>` : ''}</div>
    <div class="winner-grid">${winners.length ? winners.map((winner, index) => {
      const person = winner.participant || {}; const round = winner.round;
      return `<article class="winner"><div class="medal">${['🥇','🥈','🥉'][index] || '🏆'}</div><h3>${round ? `${round.round_no}라운드` : `${winner.prize_no}번째 상품`}</h3><p><strong>${escapeHtml(person.name || '정답자 없음')}</strong></p><p class="muted">${escapeHtml(person.department || '')}</p><p>${isTelepathy ? `${winner.score} / 7개` : fmtMs(winner.elapsed_ms)}</p></article>`;
    }).join('') : '<p class="muted">확정된 당첨자가 없습니다.</p>'}</div>`, isTelepathy ? '케미 텔레파시' : '타이핑게임');
  wireParticipantLogout();
}
function telepathyView(state) {
  clearInterval(practiceTimer);
  const q = state.question;
  const label = state.isTieBreak ? `동점 결정 ${state.questionNumber - 7}` : `${state.questionNumber} / 7 · ${q?.category === 'preference' ? '취향' : '업무 스타일'}`;
  const voteStatus = `<span class="vote-count">전체 ${state.registeredCount || 0}명 중 <strong>${state.voteCount || 0}명 투표</strong></span>`;
  if (state.phase === 'countdown') {
    app.innerHTML = participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)}</span><p>문제를 준비하세요</p><div id="countdown" class="countdown">${fmtClock(state.remainingMs)}</div><p>더 많은 사람이 고를 것 같은 쪽을 선택하세요.</p></div>`, '케미 텔레파시');
  } else if (state.phase === 'voting') {
    app.innerHTML = participantShell(`<div class="topline"><span class="pill">${escapeHtml(label)}</span><span id="time-text" class="timer">${fmtClock(state.remainingMs)}초</span></div><div class="progress"><span id="time-bar" style="width:${Math.max(0,state.remainingMs/100)}%"></span></div><h2 class="question telepathy-question">${escapeHtml(q.prompt)}</h2><div class="vote-status">${voteStatus}</div><p class="muted centered">내 취향이 아니라, 오늘 더 많은 사람이 선택할 쪽을 예상해 보세요.${state.isTieBreak ? ' 전원이 투표하지만 점수는 동점자에게만 반영됩니다.' : ''}</p><div class="choices"><button class="choice a ${state.myVote==='A'?'selected':''}" data-choice="A" ${state.myVote?'disabled':''}><strong>A</strong>${escapeHtml(q.optionA)}</button><button class="choice b ${state.myVote==='B'?'selected':''}" data-choice="B" ${state.myVote?'disabled':''}><strong>B</strong>${escapeHtml(q.optionB)}</button></div>${state.myVote ? '<p class="success centered">한 표가 접수되었습니다. 결과 화면까지 기다려 주세요.</p>' : ''}`, '케미 텔레파시');
    document.querySelectorAll('[data-choice]').forEach(button => button.addEventListener('click', async () => {
      document.querySelectorAll('[data-choice]').forEach(x => x.disabled = true); buttonBusy(button, true, '접수 중…');
      try { await api('vote', { body: { questionIndex: state.questionNumber - 1, choice: button.dataset.choice } }); participantKey = ''; await refreshParticipant(); toast('한 표가 접수되었습니다.', 'success'); }
      catch (error) { toast(error.message, 'error'); participantKey = ''; await refreshParticipant(); }
    }));
  } else if (state.phase === 'result') {
    const a = state.aggregate?.aPct || 0, b = state.aggregate?.bPct || 0;
    const majority = state.aggregate?.majority;
    const resultClass = choice => majority === 'TIE' ? 'majority' : majority === choice ? 'majority' : 'minority';
    const scoreSummary = state.myScore !== null ? `<div class="my-score-card"><span>내 다수 선택</span><strong>${state.myScore} / 7개</strong></div>` : '';
    app.innerHTML = participantShell(`<div class="topline"><span class="pill">${escapeHtml(label)} 결과</span>${voteStatus}</div><h2 class="question telepathy-question">${escapeHtml(q.prompt)}</h2><div class="result-choices"><article class="result-choice a ${resultClass('A')}"><strong>A</strong><h3>${escapeHtml(q.optionA)}</h3><p>${state.aggregate?.a || 0}명 · ${a}%</p></article><article class="result-choice b ${resultClass('B')}"><strong>B</strong><h3>${escapeHtml(q.optionB)}</h3><p>${state.aggregate?.b || 0}명 · ${b}%</p></article></div><p class="result-message"><strong>${majority === 'TIE' ? '동률 — 양쪽 선택 모두 다수 선택으로 인정' : `다수 선택은 ${majority}`}</strong></p>${scoreSummary}<p class="muted centered">개인의 선택은 공개되지 않습니다. 관리자가 다음 문제를 누르면 화면이 전환됩니다.${state.isTieBreak ? ' 이 문제의 점수는 현재 동점자에게만 반영됩니다.' : ''}</p>`, '케미 텔레파시');
  } else if (state.phase === 'finished') return winnersView(state);
  else return waitingView(state);
  wireParticipantLogout();
}
function typingView(state) {
  clearInterval(practiceTimer);
  if (state.round?.id && state.round.id !== typingRoundId) { typingRoundId = state.round.id; typingDraft = ''; }
  if (state.phase === 'finished') return winnersView(state);
  if (state.phase === 'countdown') {
    app.innerHTML = participantShell(`<div class="centered"><p>${state.round.number}라운드 시작</p><div id="countdown" class="countdown">3</div><p>문제는 0초에 공개됩니다.</p></div>`, '타이핑게임');
  } else if (state.phase === 'typing') {
    const submitted = state.mySubmission;
    app.innerHTML = participantShell(`<div class="topline"><span class="pill">${state.round.number}라운드</span><span id="typing-time" class="timer">0.00초</span></div><div class="typing-prompt">${escapeHtml(state.round.prompt)}</div>${submitted ? `<div class="submitted centered"><h3>제출 완료</h3><p>내 소요 시간 <strong>${fmtMs(submitted.elapsed_ms)}</strong></p></div>` : `<form id="typing-form"><input class="typing-input" id="typing-answer" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="문장을 그대로 입력하세요" value="${escapeHtml(typingDraft)}"><button class="coral" style="width:100%;margin-top:12px" type="submit">완료</button></form>`}<p class="muted centered">순위·접수 인원·정오답은 참가자 화면에 공개되지 않습니다.</p>`, '타이핑게임');
    const input = document.querySelector('#typing-answer'); if (input) { input.focus(); input.addEventListener('input', () => typingDraft = input.value); }
    document.querySelector('#typing-form')?.addEventListener('submit', async event => {
      event.preventDefault(); const button = event.submitter; const answer = input.value; const pressedMs = Date.now() - Date.parse(state.round.startsAt); buttonBusy(button, true, '제출 중…');
      const timer = document.querySelector('#typing-time'); if (timer) timer.textContent = fmtMs(pressedMs);
      try { const result = await api('typing-submit', { body: { roundId: state.round.id, answer } }); typingDraft = ''; participantKey = ''; await refreshParticipant(); toast(`접수 완료 · ${fmtMs(result.elapsedMs)}`, 'success'); }
      catch (error) { toast(error.message, 'error'); buttonBusy(button, false); }
    });
  } else if (state.phase === 'awaiting_close') {
    app.innerHTML = participantShell('<div class="centered"><h2>접수가 마감되었습니다</h2><p>관리자가 라운드 결과를 확인하고 있습니다.</p></div>', '타이핑게임');
  } else if (state.phase === 'result') {
    app.innerHTML = participantShell(`<div class="centered"><h2>${state.round.number}라운드 종료</h2><p>다음 라운드를 기다려 주세요.</p>${state.mySubmission ? `<p>내 소요 시간 <strong>${fmtMs(state.mySubmission.elapsed_ms)}</strong></p>` : '<p class="muted">이 라운드에 제출하지 않았습니다.</p>'}</div>`, '타이핑게임');
  } else return waitingView(state);
  wireParticipantLogout();
}
function participantStateKey(state) {
  return [state.selectedGame,state.phase,state.sessionId,state.questionNumber,state.round?.id,state.myVote,state.mySubmission?.elapsed_ms,state.aggregate?.a,state.aggregate?.b,state.voteCount,state.myScore,state.winners?.length].join('|');
}
async function refreshParticipant() {
  if (!participantToken) return registrationView();
  try {
    const state = await api('state'); participantState = state;
    const key = participantStateKey(state);
    if (key !== participantKey) { participantKey = key; state.selectedGame === 'telepathy' ? telepathyView(state) : typingView(state); }
  } catch (error) {
    if (error.status === 401) { participantToken = ''; localStorage.removeItem('rds_participant_token'); registrationView(error.message); clearTimeout(pollTimer); }
    else toast(error.message, 'error');
  }
}
function updateParticipantClock() {
  if (!participantState) return;
  const offset = Date.now() - participantState.serverNow;
  const remain = Math.max(0, (participantState.remainingMs || 0) - offset);
  const timeText = document.querySelector('#time-text'); if (timeText) timeText.textContent = `${fmtClock(remain)}초`;
  const bar = document.querySelector('#time-bar'); if (bar) bar.style.width = `${Math.min(100, remain / 100)}%`;
  const countdown = document.querySelector('#countdown'); if (countdown) countdown.textContent = fmtClock(remain);
  const typingTime = document.querySelector('#typing-time');
  if (typingTime && participantState.phase === 'typing' && !participantState.mySubmission) typingTime.textContent = fmtMs(Date.now() - Date.parse(participantState.round.startsAt) - (participantState.serverNow - Date.now() + offset));
}
function startParticipantPolling() {
  clearTimeout(pollTimer); clearInterval(ticking); ticking = setInterval(updateParticipantClock, 100);
  const loop = async () => { await refreshParticipant(); const active = ['voting','result','typing','countdown','awaiting_close'].includes(participantState?.phase); pollTimer = setTimeout(loop, active ? 900 : 1800); };
  loop();
}

function adminLoginView(message = '') {
  app.innerHTML = `<section class="card centered"><span class="eyebrow">ADMIN</span><h1 style="font-size:2.5rem">관리자 입장</h1>${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}<form id="admin-login" class="form-grid"><label>관리자 비밀번호<input type="password" name="password" required autofocus></label><button class="primary">로그인</button></form></section>`;
  document.querySelector('#admin-login').addEventListener('submit', async event => { event.preventDefault(); const button=event.submitter;buttonBusy(button,true);try{await api('admin-login',{body:Object.fromEntries(new FormData(event.currentTarget))});adminLoggedIn=true;await refreshAdmin();startAdminPolling();}catch(error){toast(error.message,'error');}finally{buttonBusy(button,false);}});
}
function adminLayout(content) {
  return `<div class="admin-shell"><aside class="sidebar card"><button data-tab="game" class="${adminTab==='game'?'active':''}">🎮 게임</button><button data-tab="manage" class="${adminTab==='manage'?'active':''}">⚙️ 관리</button><button id="admin-logout" class="ghost">로그아웃</button></aside><section id="admin-content">${content}</section></div>`;
}
function renderAdmin() {
  if (!adminState) return;
  const telepathyLive = adminState.state.selected_game === 'telepathy' && adminState.session?.game_type === 'telepathy' && adminState.session?.status === 'running';
  document.body.classList.toggle('telepathy-admin-live', telepathyLive);
  if (telepathyLive) {
    app.innerHTML = adminTelepathyLiveView(adminState);
    wireAdmin();
    return;
  }
  const content = adminTab === 'game' ? adminGameView(adminState) : adminManageView(adminState);
  app.innerHTML = adminLayout(content); wireAdmin();
}
function adminTelepathyLiveView(state) {
  const timing = state.timing || {};
  const q = state.session?.question_order?.[timing.index];
  const isTie = timing.index >= 7;
  const label = isTie ? `동점 결정 ${timing.index - 6}` : `${timing.index + 1} / 7 · ${q?.category === 'preference' ? '취향' : '업무 스타일'}`;
  const total = state.participantCount || 0;
  const voted = state.voteCount || 0;
  if (!q) return '<section class="telepathy-stage"><h1>문제를 불러오고 있습니다.</h1></section>';
  if (timing.phase === 'countdown') return `<section class="telepathy-stage"><div class="stage-top"><span class="eyebrow">${escapeHtml(label)}</span><span class="vote-count">전체 ${total}명 중 0명 투표</span></div><div class="stage-center"><p>다음 문제를 준비하세요</p><div id="countdown" class="countdown">${fmtClock(timing.remainingMs)}</div></div></section>`;
  if (timing.phase === 'voting') return `<section class="telepathy-stage"><div class="stage-top"><span class="eyebrow">${escapeHtml(label)}</span><span class="vote-count">전체 ${total}명 중 <strong>${voted}명 투표</strong></span></div><div class="progress"><span id="time-bar" style="width:${Math.max(0,timing.remainingMs/100)}%"></span></div><div class="stage-center"><span id="time-text" class="stage-timer">${fmtClock(timing.remainingMs)}초</span><h1 class="stage-question">${escapeHtml(q.prompt)}</h1><div class="stage-choices"><article class="stage-choice a"><strong>A</strong><span>${escapeHtml(q.optionA)}</span></article><article class="stage-choice b"><strong>B</strong><span>${escapeHtml(q.optionB)}</span></article></div><p>${isTie ? `전원이 투표합니다 · 현재 동점자 ${state.session.tiebreak_state?.candidateIds?.length || 0}명에게만 점수 반영` : '참가자들의 선택을 기다리고 있습니다.'}</p></div></section>`;
  const aggregate = state.aggregate || {};
  const resultClass = choice => aggregate.majority === 'TIE' ? 'majority' : aggregate.majority === choice ? 'majority' : 'minority';
  const buttonText = timing.index < 6 ? '다음 문제' : isTie ? '동점 결과 반영' : '결과 확인 · 동점 결정';
  return `<section class="telepathy-stage result"><div class="stage-top"><span class="eyebrow">${escapeHtml(label)} 결과</span><span class="vote-count">전체 ${total}명 중 <strong>${voted}명 투표</strong></span></div><div class="stage-center"><h1 class="stage-question">${escapeHtml(q.prompt)}</h1><div class="stage-choices"><article class="stage-choice a ${resultClass('A')}"><strong>A</strong><span>${escapeHtml(q.optionA)}</span><em>${aggregate.a || 0}명 · ${aggregate.aPct || 0}%</em></article><article class="stage-choice b ${resultClass('B')}"><strong>B</strong><span>${escapeHtml(q.optionB)}</span><em>${aggregate.b || 0}명 · ${aggregate.bPct || 0}%</em></article></div><h2>${aggregate.majority === 'TIE' ? '동률 — 양쪽 선택 모두 인정' : `다수 선택 ${aggregate.majority}`}</h2><div class="stage-actions"><button id="next-telepathy" class="coral">${buttonText}</button><button id="reset-rounds" class="ghost">게임 초기화</button></div></div></section>`;
}
function adminGameView(state) {
  const selected = state.state.selected_game; const session = state.session;
  let live = '<p class="muted">선택한 게임을 시작하면 참가자 화면이 자동으로 전환됩니다.</p>';
  if (selected === 'telepathy' && session) {
    const timing = state.timing || {};
    const q = session.question_order?.[timing.index];
    live = session.status === 'finished' ? adminWinnersView(state.winners, true) : `<div class="card"><p>케미 텔레파시 전체 화면으로 전환 중입니다.</p></div>`;
  }
  if (selected === 'typing' && session) {
    const waiting = state.state.screen === 'waiting';
    const round = waiting ? null : state.currentRound;
    if (session.status === 'finished') {
      live = adminWinnersView(state.winners, false);
    } else if (waiting) {
      live = `<div class="card center soft"><span class="eyebrow"><span class="dot"></span> 다음 문제 대기</span><h1>다음 문제를 준비합니다.</h1><p class="subtitle">버튼을 누르면 사용하지 않은 문제 중 하나가 무작위로 시작됩니다.</p><div class="admin-actions" style="justify-content:center;margin-top:20px"><button id="start-typing" class="coral">타이핑게임 시작</button><button id="end-typing" class="danger">게임 종료</button><button id="reset-rounds" class="danger">전체 라운드 초기화</button></div></div>`;
    } else {
      live = `<div class="card"><div class="topline"><div><span class="eyebrow">타이핑게임</span><h2>${round ? `${round.round_no}라운드` : '라운드 대기'}</h2></div><span class="pill"><span class="dot" style="background:${round?.status==='open'?'#4caa7d':'#687387'}"></span>${round?.status==='open'?'LIVE':'CLOSED'}</span></div>${round ? `<p class="typing-prompt">${escapeHtml(round.prompt)}</p><p>접수 ${state.answers?.length || 0}건 ${round.status==='open'?'· 참가자/판정 비공개':'· 마감 후 공개'}</p>` : ''}<div class="admin-actions">${round?.status==='open'?'<button id="close-typing" class="yellow">라운드 마감</button>':'<button id="start-typing">다음 문제</button>'}<button id="end-typing" class="coral">게임 종료</button>${round?'<button id="reset-current-typing" class="danger">현재 라운드 초기화</button>':''}<button id="reset-rounds" class="danger">전체 라운드 초기화</button></div>${round?.status==='closed'?answersTable(state.answers):''}</div>`;
    }
  }
  const startCard = `<section class="start-card"><div class="card center qr-card"><h2>참가 QR</h2><p class="muted">휴대폰 카메라로 스캔하세요. 같은 등록을 두 게임에서 함께 사용합니다.</p><div class="qrbox"><img src="/qr.svg" alt="참가 QR"></div><p class="muted">${escapeHtml(location.origin + location.pathname)}</p></div><div class="start-panel"><img src="/assets/orac-start.webp" alt="빨간 버튼을 함께 누르는 ORAC 캐릭터"><button id="${selected==='typing'?'start-typing':'start-telepathy'}">${selected==='typing'?'타이핑게임':'케미 텔레파시'} 시작!</button></div></section>`;
  return `<div class="stack"><section class="grid-2"><article class="card game-selector ${selected==='typing'?'active':''}" data-game="typing"><span class="eyebrow">GAME 1</span><h2>⌨️ 타이핑게임</h2><p>정확한 문장을 가장 빠르게 제출한 참가자가 라운드 우승.</p></article><article class="card game-selector ${selected==='telepathy'?'active':''}" data-game="telepathy"><span class="eyebrow">GAME 2</span><h2>🧠 케미 텔레파시</h2><p>다수 선택을 예측해 7문제 점수를 합산하고 3명을 선정.</p></article></section><section class="grid-3"><article class="kpi"><span class="muted">참가 등록</span><div class="big-number">${state.participantCount}<small>/350</small></div></article><article class="kpi"><span class="muted">선택 게임</span><div class="big-number" style="font-size:1.6rem">${selected==='typing'?'타이핑':'텔레파시'}</div></article><article class="kpi"><span class="muted">서버 연결</span><div class="big-number" style="font-size:1.6rem;color:#087443">정상</div></article></section>${!session ? startCard : live}</div>`;
}
function adminWinnersView(winners = [], isTelepathy = false) {
  return `<section class="card"><div class="topline"><div><span class="eyebrow">🎉 GAME OVER</span><h1>${isTelepathy?'케미 텔레파시 당첨자':'라운드별 타자왕'}</h1></div><button id="reset-rounds" class="danger">게임 기록 초기화</button></div><div class="winner-grid">${winners.length ? winners.map((winner,index)=>{const person=winner.participant||{};return `<article class="winner"><div class="medal">${['🥇','🥈','🥉'][index]||'🏆'}</div><h3>${isTelepathy?`${winner.prize_no}번째 상품`:`${winner.round?.round_no||index+1}라운드`}</h3><p><strong>${escapeHtml(person.name||'정답자 없음')}</strong></p><p class="muted">${escapeHtml(person.department||'')}</p><p>${isTelepathy?`${winner.score}점`:fmtMs(winner.elapsed_ms)}</p></article>`;}).join('') : '<p class="muted">확정된 당첨자가 없습니다.</p>'}</div></section>`;
}
function answersTable(answers=[]) {
  return `<div class="table-wrap" style="margin-top:18px"><table><thead><tr><th>부서</th><th>이름</th><th>답안</th><th>판정</th><th>소요 시간</th></tr></thead><tbody>${answers.length?answers.map(a=>`<tr><td>${escapeHtml(a.participant?.department||'')}</td><td>${escapeHtml(a.participant?.name||'')}</td><td class="answer-cell">${escapeHtml(a.answer||'')}</td><td class="${a.is_correct?'success':'error'}">${a.is_correct?'정답':'오답'}</td><td>${fmtMs(a.elapsed_ms)}</td></tr>`).join(''):'<tr><td colspan="5">접수된 답안이 없습니다.</td></tr>'}</tbody></table></div>`;
}
function adminManageView(state) {
  const prefs = state.questions.filter(q=>q.category==='preference'), works=state.questions.filter(q=>q.category==='work'), typings=state.questions.filter(q=>q.category==='typing');
  const editRows = list => list.map(q=>`<div class="question-edit ${q.category==='typing'?'typing':''}" data-question-id="${q.id}" data-category="${q.category}"><strong>${q.category==='preference'?'취향':q.category==='work'?'업무':'타이핑'} ${q.sort_order}</strong><input data-field="prompt" value="${escapeHtml(q.prompt)}" aria-label="질문">${q.category!=='typing'?`<input data-field="optionA" value="${escapeHtml(q.option_a)}" aria-label="선택 A"><input data-field="optionB" value="${escapeHtml(q.option_b)}" aria-label="선택 B">`:''}<label><input type="checkbox" data-field="active" ${q.active?'checked':''}> 사용</label></div>`).join('');
  return `<div class="stack"><section class="grid-2"><article class="card"><h2>참가 등록 관리</h2><p><strong>${state.participantCount} / 350명</strong></p><div class="admin-actions"><a class="button primary" href="${API}?action=export-participants">Excel 다운로드</a><button id="load-participants">명단 보기</button><button id="clear-participants" class="danger">명단 초기화</button></div><div id="participant-list"></div></article><article class="card"><h2>관리자 비밀번호 변경</h2><form id="password-form" class="form-grid"><label>새 비밀번호<input type="password" name="password" required></label><p class="hint">길이 제한은 없지만 행사 운영용으로 추측하기 어려운 값을 권장합니다.</p><button class="primary">변경</button></form></article></section><section class="card"><h2>문제 관리</h2><p class="muted">텔레파시는 취향 10개 중 3개, 업무 스타일 10개 중 4개를 무작위로 사용하며 첫 2문제는 반드시 취향 문제입니다. 3위 이내 동점이 남으면 사용하지 않은 문제를 추가 선택 문제로 사용합니다.</p><div id="question-editor">${editRows([...prefs,...works,...typings])}</div><button id="save-questions" class="primary" style="margin-top:16px">문제 저장</button></section><section class="card"><h2>행사 전 리허설 체크</h2><ul class="rule-list"><li>휴대폰·PC를 합쳐 동시 접속을 단계적으로 늘려 350명 규모를 점검합니다.</li><li>10초 마감 직전 여러 기기에서 제출해 접수/거절 경계를 확인합니다.</li><li>투표 중에는 선택별 득표율을 숨기고, 총 등록·투표 인원만 보이는지 확인합니다.</li><li>각 결과에서 다수 선택은 선명하게, 소수 선택은 연하게 보이는지 확인합니다.</li><li>3위 이내 동점 시 전원이 추가 문제에 참여하고 동점자에게만 점수가 반영되는지 확인합니다.</li><li>리허설 후 게임 기록과 참가 명단을 각각 초기화합니다.</li></ul></section></div>`;
}
function wireAdmin() {
  document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{adminTab=b.dataset.tab;renderAdmin();}));
  document.querySelector('#admin-logout')?.addEventListener('click',async()=>{await api('admin-logout',{body:{}});adminLoggedIn=false;clearTimeout(pollTimer);document.body.classList.remove('telepathy-admin-live');adminLoginView();});
  document.querySelectorAll('[data-game]').forEach(card=>card.addEventListener('click',async()=>{if(card.dataset.game===adminState.state.selected_game)return; if(!confirm('참가자 화면의 게임을 전환할까요? 진행 중인 세션은 화면에서 분리됩니다.'))return;try{await api('select-game',{body:{game:card.dataset.game}});await refreshAdmin();toast('참가자 화면의 게임이 전환되었습니다.','success');}catch(e){toast(e.message,'error');}}));
  document.querySelector('#start-telepathy')?.addEventListener('click',async e=>{if(!confirm('7문제 게임을 시작할까요? 각 문제는 10초이며 다음 문제는 관리자가 직접 진행합니다.'))return;buttonBusy(e.currentTarget,true);try{try{await document.documentElement.requestFullscreen?.();}catch{}await api('start-telepathy',{body:{}});await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});
  document.querySelector('#next-telepathy')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'진행 중…');try{const result=await api('next-telepathy',{body:{}});await refreshAdmin();if(result.phase==='tie-break')toast(`동점자 ${result.candidateCount}명의 추가 문제를 시작합니다.`,'success');}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});
  document.querySelectorAll('#start-typing').forEach(b=>b.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'무작위 문제 준비 중…');try{await api('start-typing',{body:{}});await refreshAdmin();toast('무작위 문제를 시작했습니다.','success');}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}}));
  document.querySelector('#close-typing')?.addEventListener('click',async()=>{try{await api('close-typing',{body:{roundId:adminState.currentRound.id}});await refreshAdmin();}catch(e){toast(e.message,'error');}});
  document.querySelector('#end-typing')?.addEventListener('click',async()=>{if(!confirm('타이핑게임을 종료하고 라운드별 우승자를 공개할까요?'))return;try{await api('end-typing',{body:{}});await refreshAdmin();}catch(e){toast(e.message,'error');}});
  document.querySelector('#reset-current-typing')?.addEventListener('click',async()=>{if(!confirm('현재 라운드와 답안을 삭제할까요? 이 문제는 다시 출제할 수 있습니다.'))return;try{await api('reset-current-typing',{body:{roundId:adminState.currentRound.id}});await refreshAdmin();toast('현재 라운드를 초기화했습니다.','success');}catch(e){toast(e.message,'error');}});
  document.querySelector('#reset-rounds')?.addEventListener('click',async()=>{const word=prompt('현재 게임 기록을 삭제합니다. “게임 초기화”를 입력하세요.');if(word!=='게임 초기화')return;try{await api('reset-rounds',{body:{}});await refreshAdmin();toast('게임 기록을 초기화했습니다.','success');}catch(e){toast(e.message,'error');}});
  document.querySelector('#load-participants')?.addEventListener('click',loadParticipants);
  document.querySelector('#clear-participants')?.addEventListener('click',async()=>{const word=prompt('참가 명단과 연결된 답안 기록을 삭제합니다. “명단 초기화”를 입력하세요.');if(word!=='명단 초기화')return;try{await api('clear-participants',{body:{confirm:word}});await refreshAdmin();toast('참가 명단을 초기화했습니다.','success');}catch(e){toast(e.message,'error');}});
  document.querySelector('#password-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = event.submitter || form.querySelector('button');
    if (form.dataset.saving === 'true') return;
    form.dataset.saving = 'true';
    buttonBusy(button, true);
    try {
      await api('change-password', { body: Object.fromEntries(new FormData(form)) });
      form.reset();
      toast('관리자 비밀번호를 변경했습니다.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      delete form.dataset.saving;
      buttonBusy(button, false);
    }
  });
  document.querySelector('#save-questions')?.addEventListener('click',saveQuestions);
}
async function loadParticipants(){try{const rows=await api('participants');document.querySelector('#participant-list').innerHTML=`<div class="table-wrap" style="margin-top:16px"><table><thead><tr><th>#</th><th>부서</th><th>사번</th><th>이름</th></tr></thead><tbody>${rows.map((p,i)=>`<tr><td>${i+1}</td><td>${escapeHtml(p.department)}</td><td>${escapeHtml(p.employee_no)}</td><td>${escapeHtml(p.name)}</td></tr>`).join('')}</tbody></table></div>`;}catch(e){toast(e.message,'error');}}
async function saveQuestions(){const rows=[...document.querySelectorAll('[data-question-id]')].map(row=>({id:Number(row.dataset.questionId),category:row.dataset.category,prompt:row.querySelector('[data-field="prompt"]').value,optionA:row.querySelector('[data-field="optionA"]')?.value,optionB:row.querySelector('[data-field="optionB"]')?.value,active:row.querySelector('[data-field="active"]').checked}));try{await api('save-questions',{body:{questions:rows}});toast('문제를 저장했습니다.','success');await refreshAdmin();}catch(e){toast(e.message,'error');}}
async function refreshAdmin(){try{adminState=await api('admin-state');adminLoggedIn=true;renderAdmin();}catch(error){if(error.status===401){adminLoggedIn=false;adminLoginView();clearTimeout(pollTimer);}else toast(error.message,'error');}}
function startAdminPolling(){clearTimeout(pollTimer);const loop=async()=>{if(adminLoggedIn){if(adminTab==='game')await refreshAdmin();pollTimer=setTimeout(loop,1000);}};loop();}

if(isAdmin){adminLoginView();refreshAdmin().then(()=>{if(adminLoggedIn)startAdminPolling();});}
else if(!participantToken)registrationView();
else startParticipantPolling();
