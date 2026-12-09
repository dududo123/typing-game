const app = document.querySelector('#app');
const toastEl = document.querySelector('#toast');
const isAdmin = new URLSearchParams(location.search).get('mode') === 'admin';
document.querySelector('#mode-link').textContent = isAdmin ? '참가자 화면' : '관리자 화면';
document.querySelector('#mode-link').href = isAdmin ? '/' : '/?mode=admin';

const API = '/.netlify/functions/game';
const TOTAL_TELEPATHY = 10;
const TOTAL_QUIZ = 11;
const TELEPATHY_VOTE_MS = 12000;
const QUIZ_VOTE_MS = 11000;
const QUIZ_SCORED_QUESTIONS = TOTAL_QUIZ - 1;
let participantToken = localStorage.getItem('rds_participant_token') || '';
let participantInfo = JSON.parse(localStorage.getItem('rds_participant_info') || 'null');
let participantState = null;
let participantKey = '';
let adminState = null;
let adminKey = '';
let adminTab = 'game';
let pollTimer = null;
let animationFrame = null;
let clockSync = null;
let typingDraft = '';
let typingRoundId = '';
let adminLoggedIn = false;
let participantRefreshSeq = 0;
let adminRefreshSeq = 0;
let practiceTimer = null;
let practiceStartedAt = 0;
const PRACTICE = '간장공장공장장은 간공장장이고 공장공장공장장은 공공장장이다.';

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;' }[char]));
const fmtMs = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(2)}초`;
const fmtStopwatch = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}초`;
const fmtCountdown = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}초`;
const assetUrl = value => { const url=String(value||''); if(!url.startsWith('/assets/'))return url; return `${url}${url.includes('?')?'&':'?'}v=5.5.0`; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function toast(message, type = 'info') {
  toastEl.textContent = message;
  toastEl.style.background = type === 'error' ? '#9f1730' : type === 'success' ? '#087443' : '#10233f';
  toastEl.classList.add('show');
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}
async function api(action, options = {}) {
  const headers = { ...(options.body ? { 'content-type':'application/json' } : {}), ...(participantToken ? { 'x-participant-token': participantToken } : {}) };
  const query = new URLSearchParams({ action, ...(options.query || {}) });
  const response = await fetch(`${API}?${query}`, { method: options.method || (options.body ? 'POST' : 'GET'), credentials:'same-origin', headers, body: options.body ? JSON.stringify(options.body) : undefined });
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) throw new Error('서버 요청에 실패했습니다.');
    return response;
  }
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || '요청에 실패했습니다.'); error.status = response.status; throw error; }
  return data;
}
async function submitTypingWithRetry(body) {
  let lastError;
  for (let attempt=0; attempt<2; attempt++) {
    try { return await api('typing-submit',{body}); }
    catch (error) { lastError=error; if (error.status && error.status < 500) throw error; if (attempt===0) await sleep(250); }
  }
  throw lastError;
}
function buttonBusy(button, busy, label = '처리 중…') {
  if (!button) return;
  if (busy) { button.dataset.label = button.textContent; button.textContent = label; button.disabled = true; }
  else { button.textContent = button.dataset.label || button.textContent; button.disabled = false; }
}
function syncClock(state) {
  const key = [state?.sessionId || state?.session?.id, state?.selectedGame || state?.session?.game_type, state?.phase || state?.timing?.phase || state?.typingTiming?.phase, state?.questionNumber || state?.timing?.index, state?.round?.id || state?.currentRound?.id].join('|');
  const remaining = Number(state?.remainingMs ?? state?.timing?.remainingMs ?? state?.typingTiming?.remainingMs ?? 0);
  const now = performance.now();
  const candidate = now + Math.max(0, remaining);
  if (!clockSync || clockSync.key !== key || Math.abs(clockSync.deadline - candidate) > 350) clockSync = { key, deadline:candidate };
  const startsAt = state?.round?.startsAt || state?.currentRound?.starts_at;
  if (startsAt) {
    const elapsed = Math.max(0, Number(state.serverNow || Date.now()) - Date.parse(startsAt));
    const start = now - elapsed;
    if (!clockSync.typingStart || Math.abs(clockSync.typingStart - start) > 350) clockSync.typingStart = start;
  }
}
function runClock() {
  cancelAnimationFrame(animationFrame);
  const frame = () => {
    const remain = clockSync ? Math.max(0, clockSync.deadline - performance.now()) : 0;
    document.querySelectorAll('[data-countdown]').forEach(el => el.textContent = fmtCountdown(remain));
    document.querySelectorAll('[data-stopwatch]').forEach(el => el.textContent = fmtStopwatch(remain));
    document.querySelectorAll('[data-time-bar]').forEach(el => { const duration = Math.max(1, Number(el.dataset.duration) || 15000); el.style.width = `${Math.min(100, remain / duration * 100)}%`; });
    document.querySelectorAll('[data-typing-clock]').forEach(el => { if (clockSync?.typingStart) el.textContent = fmtMs(performance.now() - clockSync.typingStart); });
    animationFrame = requestAnimationFrame(frame);
  };
  animationFrame = requestAnimationFrame(frame);
}
function updateLiveNumbers(state) {
  const count = state.voteCount ?? state.answerCount ?? state.answers?.length ?? 0;
  document.querySelectorAll('[data-live-count]').forEach(el => el.textContent = String(count));
  const total = state.registeredCount ?? state.participantCount ?? 0;
  document.querySelectorAll('[data-live-total]').forEach(el => el.textContent = String(total));
}

function fitAdaptiveText() {
  requestAnimationFrame(() => {
    document.querySelectorAll('[data-fit-text]').forEach(el => {
      el.style.removeProperty('font-size');
      let size = Number.parseFloat(getComputedStyle(el).fontSize) || 64;
      const min = Number(el.dataset.fitMin) || 20;
      const box = el.closest('[data-fit-box]');
      const overflows = () => el.scrollHeight > el.clientHeight + 1 || (box && box.scrollHeight > box.clientHeight + 1);
      for (let tries = 0; tries < 80 && size > min && overflows(); tries += 1) {
        size = Math.max(min, size - 2);
        el.style.fontSize = `${size}px`;
      }
    });
  });
}
function quizTieModal(rows = [], slots = 0, participantMode = false) {
  if (!rows.length || slots < 1) return '';
  const list = rows.map(row => `<li><strong>${escapeHtml(row.name)}</strong><span>${escapeHtml(row.department || '')} · ${row.score}점</span></li>`).join('');
  const title = participantMode ? '동점자 가위바위보 안내' : '가위바위보 대상자는 앞으로 나와 주세요';
  const lead = participantMode ? '최종 당첨자 결정을 위해 현장 앞으로 이동해 주세요.' : `상위 2명 중 남은 ${slots}자리를 가위바위보로 결정합니다.`;
  return `<div class="modal-backdrop quiz-tie-modal" role="dialog" aria-modal="true" aria-labelledby="quiz-tie-title"><section class="modal"><button class="modal-close quiz-tie-close" aria-label="닫기">×</button><span class="eyebrow">동점 발생</span><h2 id="quiz-tie-title">${title}</h2><p class="tie-callout">${lead}</p><ul class="tie-candidate-list">${list}</ul><p class="muted">사회자 안내에 따라 가위바위보를 진행해 주세요.</p></section></div>`;
}
function wireQuizTieModal() {
  document.querySelector('.quiz-tie-close')?.addEventListener('click', event => event.currentTarget.closest('.quiz-tie-modal')?.remove());
}

function registrationView(message = '') {
  clearInterval(practiceTimer);
  app.innerHTML = `<section class="card grid2">
    <div><span class="eyebrow">🎮 R&amp;D본부 모두 함께</span><h1 class="title">누구보다 빠르게<br>남들과는 다르게</h1><p class="subtitle">타이핑, 케미 텔레파시, R&amp;D O/X 퀴즈로 함께 소통하고 상품에 도전하세요.</p><img class="art" src="/assets/orac-login.webp" alt="휴대폰으로 소통게임에 참여하는 ORAC 캐릭터"></div>
    <form id="register-form" class="form-grid"><h2>참가 등록</h2>${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
      <label>부서<input name="department" maxlength="80" required autocomplete="organization" value="${escapeHtml(participantInfo?.department || '')}"></label>
      <label>사번<input name="employeeNo" maxlength="40" required value="${escapeHtml(participantInfo?.employeeNo || '')}"></label>
      <label>이름<input name="name" maxlength="80" required autocomplete="name" value="${escapeHtml(participantInfo?.name || '')}"></label>
      <button class="coral wide" type="submit">게임에 참여하기</button>
      <p class="hint">이미 등록했다면 처음 등록한 정보를 그대로 입력해 다시 접속할 수 있습니다. 참가 정원은 350명입니다.</p>
    </form></section>`;
  document.querySelector('#register-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = event.submitter; buttonBusy(button, true);
    try {
      const result = await api('register', { body:Object.fromEntries(new FormData(event.currentTarget)) });
      participantToken = result.token; participantInfo = result.participant;
      localStorage.setItem('rds_participant_token', participantToken); localStorage.setItem('rds_participant_info', JSON.stringify(participantInfo));
      participantKey = ''; await refreshParticipant(); startParticipantPolling(); toast('참가 등록이 완료되었습니다.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { buttonBusy(button, false); }
  });
}
function participantShell(content, gameName = '') {
  return `<section class="topline"><span class="pill"><span class="dot"></span>${escapeHtml(participantInfo?.department || '')} · ${escapeHtml(participantInfo?.name || '')}</span><button id="participant-logout" class="ghost">로그아웃</button></section><section class="card">${gameName ? `<span class="eyebrow">${escapeHtml(gameName)}</span>` : ''}${content}</section>`;
}
function wireParticipantLogout() {
  document.querySelector('#participant-logout')?.addEventListener('click', () => {
    participantToken = ''; participantState = null; participantKey = '';
    localStorage.removeItem('rds_participant_token'); clearTimeout(pollTimer); clearInterval(practiceTimer); registrationView();
  });
}
function gameLabel(game) { return game === 'telepathy' ? '케미 텔레파시' : game === 'quiz' ? 'R&D본부, 어디까지 알고 있니?' : '타이핑게임'; }
function waitingView(state) {
  const name = gameLabel(state.selectedGame);
  const guide = state.selectedGame === 'telepathy' ? '내 취향이 아니라 오늘 더 많은 사람이 선택할 쪽을 예상해 보세요.' : state.selectedGame === 'quiz' ? '문장을 읽고 O 또는 X를 선택하세요.' : '';
  app.innerHTML = participantShell(`<div class="center"><span class="eyebrow"><span class="dot"></span> 참가 완료 · ${escapeHtml(name)}</span><h1 class="title">${escapeHtml(state.participant?.name || participantInfo?.name || '')}님, 잠시만 기다려 주세요!</h1><p class="subtitle">관리자가 게임을 시작하면 이 화면이 자동으로 바뀝니다.</p><img class="waiting-art" src="/assets/orac-waiting.webp" alt="벤치에서 기다리는 ORAC 캐릭터">${state.selectedGame === 'typing' ? `<div class="practice"><h2>기다리는 동안 손풀기</h2><p class="practice-text">${PRACTICE}</p><div id="practice-idle"><button id="practice-start" class="yellow">연습 게임 시작</button></div><div id="practice-play" class="hidden"><textarea id="practice-answer" placeholder="위 문장을 정확히 입력하세요"></textarea><div class="practice-actions"><span class="pill timer" id="practice-time">0.00초</span><button id="practice-done">연습 제출</button></div><div id="practice-result" class="notice hidden"></div></div></div>` : `<p class="muted">${escapeHtml(guide)}</p>`}</div>`, name);
  wireParticipantLogout(); wirePractice();
}
function wirePractice() {
  const start = document.querySelector('#practice-start'); if (!start) return;
  start.addEventListener('click', () => {
    document.querySelector('#practice-idle').classList.add('hidden'); document.querySelector('#practice-play').classList.remove('hidden');
    const answer = document.querySelector('#practice-answer'); answer.focus(); practiceStartedAt = performance.now();
    clearInterval(practiceTimer); practiceTimer = setInterval(() => { const el = document.querySelector('#practice-time'); if (el) el.textContent = `${((performance.now() - practiceStartedAt) / 1000).toFixed(2)}초`; }, 50);
  });
  document.querySelector('#practice-done')?.addEventListener('click', () => {
    clearInterval(practiceTimer); const took = (performance.now() - practiceStartedAt) / 1000; const ok = document.querySelector('#practice-answer').value === PRACTICE; const result = document.querySelector('#practice-result');
    result.classList.remove('hidden'); result.textContent = ok ? `정확해요! ${took.toFixed(2)}초가 걸렸습니다.` : `${took.toFixed(2)}초! 다른 글자가 있어요. 문장부호와 띄어쓰기를 확인하세요.`;
  });
}
function winnersView(state) {
  const winners = state.winners || []; const telepathy = state.selectedGame === 'telepathy';
  const personal = telepathy ? (state.isWinner ? '<div class="personal-result winner-message">🎉 축하합니다! 당첨입니다.</div>' : '<div class="personal-result next-message">아쉽지만 다음게임을 기약해주세요.</div>') : '';
  app.innerHTML = participantShell(`<div class="centered"><span class="eyebrow">게임 종료</span><h2 class="game-title">🎉 결과 발표</h2>${personal}${telepathy && state.myScore !== null ? `<div class="my-score-card"><span>내 다수 선택</span><strong>${state.myScore} / ${TOTAL_TELEPATHY}개</strong></div>` : ''}</div>
    <div class="winner-grid">${winners.length ? winners.slice(0,3).map((winner, index) => { const person=winner.participant||{}; const round=winner.round; return `<article class="winner"><div class="medal">${['🥇','🥈','🥉'][index] || '🏆'}</div><h3>${telepathy ? '당첨' : `${round?.round_no || index+1}라운드`}</h3><p><strong>${escapeHtml(person.name || '정답자 없음')}</strong></p><p class="muted">${escapeHtml(person.department || '')}</p><p>${telepathy ? `${winner.score} / ${TOTAL_TELEPATHY}개` : fmtMs(winner.elapsed_ms)}</p></article>`; }).join('') : '<p class="muted">확정된 당첨자가 없습니다.</p>'}</div>`, gameLabel(state.selectedGame));
  wireParticipantLogout();
}
function telepathyView(state) {
  clearInterval(practiceTimer); const q=state.question; const tie=state.isTieBreak; const label=tie?`동점 결정 ${state.questionNumber-TOTAL_TELEPATHY}`:`${state.questionNumber} / ${TOTAL_TELEPATHY} · ${q?.category==='preference'?'취향':'업무 스타일'}`;
  const count = state.registeredCount == null ? `<span class="vote-count"><strong><span data-live-count>${state.voteCount||0}</span>명 투표</strong></span>` : `<span class="vote-count">전체 <span data-live-total>${state.registeredCount}</span>명 중 <strong><span data-live-count>${state.voteCount||0}</span>명 투표</strong></span>`;
  if (state.phase === 'countdown') app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)}</span><p>문제를 준비하세요</p><div class="countdown"><span data-countdown>${fmtCountdown(state.remainingMs)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p></div>`,'케미 텔레파시');
  else if (state.phase === 'voting') {
    app.innerHTML=participantShell(`<div class="topline"><span class="pill">${escapeHtml(label)}</span><span class="timer" data-stopwatch>${fmtStopwatch(state.remainingMs)}</span></div><div class="progress"><span data-time-bar data-duration="${TELEPATHY_VOTE_MS}" style="width:${Math.max(0,state.remainingMs/TELEPATHY_VOTE_MS*100)}%"></span></div><h2 class="question telepathy-question adaptive-question" data-fit-text data-fit-min="20">${escapeHtml(q.prompt)}</h2><div class="vote-status">${count}</div><p class="muted centered">더 많은 사람이 선택할 쪽을 예상하세요.${tie?' 전원이 투표하지만 현재 3등 커트라인 동점자에게만 점수가 반영됩니다.':''}</p><div class="choices"><button class="choice a ${state.myVote==='A'?'selected':''}" data-choice="A" ${state.myVote?'disabled':''}><strong>A</strong>${escapeHtml(q.optionA)}</button><button class="choice b ${state.myVote==='B'?'selected':''}" data-choice="B" ${state.myVote?'disabled':''}><strong>B</strong>${escapeHtml(q.optionB)}</button></div>${state.myVote?'<p class="success centered">한 표가 접수되었습니다.</p>':''}`,'케미 텔레파시');
    document.querySelectorAll('[data-choice]').forEach(button=>button.addEventListener('click',async()=>{ document.querySelectorAll('[data-choice]').forEach(x=>x.disabled=true); try{await api('vote',{body:{questionIndex:state.questionNumber-1,choice:button.dataset.choice}}); participantRefreshSeq++;participantState={...participantState,myVote:button.dataset.choice}; participantKey=''; renderParticipant(); toast('한 표가 접수되었습니다.','success');}catch(error){toast(error.message,'error');participantKey='';await refreshParticipant();} }));
  } else if (state.phase === 'awaiting_result') app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)}</span><h2 class="game-title">투표가 마감되었습니다</h2>${count}<p>관리자가 <strong>게임결과 확인</strong>을 누르면 결과가 공개됩니다.</p></div>`,'케미 텔레파시');
  else if (state.phase === 'result') {
    const a=state.aggregate?.aPct||0,b=state.aggregate?.bPct||0,majority=state.aggregate?.majority; const cls=c=>majority==='TIE'||majority===c?'majority':'minority';
    app.innerHTML=participantShell(`<div class="topline"><span class="pill">${escapeHtml(label)} 결과</span>${count}</div><h2 class="question telepathy-question adaptive-question" data-fit-text data-fit-min="20">${escapeHtml(q.prompt)}</h2><div class="result-choices"><article class="result-choice a ${cls('A')}"><strong>A</strong><h3>${escapeHtml(q.optionA)}</h3><p>${state.aggregate?.a||0}명 · ${a}%</p></article><article class="result-choice b ${cls('B')}"><strong>B</strong><h3>${escapeHtml(q.optionB)}</h3><p>${state.aggregate?.b||0}명 · ${b}%</p></article></div><p class="result-message"><strong>${majority==='TIE'?'동률 — 양쪽 모두 인정':`다수 선택은 ${majority}`}</strong></p>${state.myScore!==null?`<div class="my-score-card"><span>내 다수 선택</span><strong>${state.myScore} / ${TOTAL_TELEPATHY}개</strong></div>`:''}<p class="muted centered">관리자가 다음 문제를 누르면 화면이 전환됩니다.${tie?' 이 문제는 현재 동점자에게만 점수가 반영됩니다.':''}</p>`,'케미 텔레파시');
  } else if (state.phase === 'finished') return winnersView(state); else return waitingView(state);
  wireParticipantLogout(); syncClock(state); updateLiveNumbers(state);
}
function quizView(state) {
  clearInterval(practiceTimer);
  const q=state.question;
  const practice=Boolean(state.isPractice||q?.isPractice||state.questionNumber===1);
  const label=practice?`연습문제 · ${state.questionNumber} / ${TOTAL_QUIZ}`:`${state.questionNumber} / ${TOTAL_QUIZ}`;
  const scoreTotal=state.scoredQuestions||QUIZ_SCORED_QUESTIONS;
  const practiceNotice=practice?'<div class="practice-badge">연습문제 · 점수에 반영되지 않습니다</div>':'';
  if(state.phase==='countdown') app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)}</span>${practiceNotice}<p>문제를 준비하세요</p><div class="countdown"><span data-countdown>${fmtCountdown(state.remainingMs)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p></div>`,'R&D본부, 어디까지 알고 있니?');
  else if(state.phase==='voting'){
    app.innerHTML=participantShell(`<div class="topline"><span class="pill">${escapeHtml(label)}</span><span class="timer" data-stopwatch>${fmtStopwatch(state.remainingMs)}</span></div>${practiceNotice}<div class="progress"><span data-time-bar data-duration="${QUIZ_VOTE_MS}" style="width:${Math.max(0,state.remainingMs/QUIZ_VOTE_MS*100)}%"></span></div>${q.mediaUrl?`<img class="quiz-image" src="${escapeHtml(assetUrl(q.mediaUrl))}" alt="인물의 눈, 코, 입을 분리해 배치한 연습문제 이미지">`:''}<h2 class="question telepathy-question adaptive-question" data-fit-text data-fit-min="20">${escapeHtml(q.prompt)}</h2><div class="ox-choices"><button class="ox-choice o ${state.myAnswer==='O'?'selected':''}" data-quiz-choice="O" ${state.myAnswer?'disabled':''}>O</button><button class="ox-choice x ${state.myAnswer==='X'?'selected':''}" data-quiz-choice="X" ${state.myAnswer?'disabled':''}>X</button></div>${state.myAnswer?'<p class="success centered">답변이 접수되었습니다.</p>':''}`,'R&D본부, 어디까지 알고 있니?');
    document.querySelectorAll('[data-quiz-choice]').forEach(button=>button.addEventListener('click',async()=>{document.querySelectorAll('[data-quiz-choice]').forEach(x=>x.disabled=true);try{await api('quiz-answer',{body:{questionIndex:state.questionNumber-1,choice:button.dataset.quizChoice}});participantRefreshSeq++;participantState={...participantState,myAnswer:button.dataset.quizChoice};participantKey='';renderParticipant();toast('답변이 접수되었습니다.','success');}catch(error){toast(error.message,'error');participantKey='';await refreshParticipant();}}));
  } else if(state.phase==='awaiting_result') app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)}</span>${practiceNotice}<h2 class="game-title">답변이 마감되었습니다</h2><p>관리자가 정답을 공개할 때까지 기다려 주세요.</p></div>`,'R&D본부, 어디까지 알고 있니?');
  else if(state.phase==='result') app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">${escapeHtml(label)} 정답</span>${practiceNotice}${q.mediaUrl?`<img class="quiz-image" src="${escapeHtml(assetUrl(q.mediaUrl))}" alt="연습문제 이미지">`:''}<h2 class="question telepathy-question adaptive-question" data-fit-text data-fit-min="20">${escapeHtml(q.prompt)}</h2><div class="correct-answer">정답 ${escapeHtml(state.correctAnswer)}</div><div class="quiz-explanation"><strong>해설</strong><p>${escapeHtml(state.explanation||q.explanation||'')}</p></div><p>O ${state.aggregate?.o||0}명 · X ${state.aggregate?.x||0}명</p><p>${state.myAnswer===state.correctAnswer?'✅ 정답입니다!':'다음 문제에 도전해 보세요.'}${practice?' (연습문제는 점수 미반영)':''}</p></div>`,'R&D본부, 어디까지 알고 있니?');
  else if(state.phase==='finished'){
    const podium=state.leaderboard||[];
    const tiePopup=state.isTieCandidate?quizTieModal(state.tieCandidates||[],state.tieSlots||0,true):'';
    app.innerHTML=participantShell(`<div class="centered"><span class="eyebrow">퀴즈 종료</span><h2 class="game-title">수고하셨습니다!</h2><div class="my-score-card"><span>내 정답 수</span><strong>${state.myScore??0} / ${scoreTotal}개</strong></div><p class="muted">1번 연습문제는 점수에서 제외되었습니다.</p><h3>최종 당첨자 · 상위 2명</h3><div class="winner-grid quiz-winner-grid">${podium.map((r,i)=>`<article class="winner"><div class="medal">${['🥇','🥈'][i]||'🏆'}</div><h3>당첨</h3><p><strong>${escapeHtml(r.name)}</strong></p><p class="muted">${escapeHtml(r.department)}</p><p>${r.score} / ${scoreTotal}개</p></article>`).join('')||'<p class="muted">가위바위보 결과를 기다리고 있습니다.</p>'}</div></div>${tiePopup}`,'R&D본부, 어디까지 알고 있니?');
  } else return waitingView(state);
  wireParticipantLogout(); wireQuizTieModal(); syncClock(state); fitAdaptiveText();
}
function typingView(state) {
  clearInterval(practiceTimer); if(state.round?.id&&state.round.id!==typingRoundId){typingRoundId=state.round.id;typingDraft='';}
  if(state.phase==='finished')return winnersView(state);
  if(state.phase==='countdown')app.innerHTML=participantShell(`<div class="centered"><p>${state.round.number}라운드 시작</p><div class="countdown"><span data-countdown>${fmtCountdown(state.remainingMs||0)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p></div>`,'타이핑게임');
  else if(state.phase==='typing'){
    const submitted=state.mySubmission; const clock=submitted?`<span class="timer">${fmtMs(submitted.elapsed_ms)}</span>`:`<span class="timer" data-typing-clock>0.00초</span>`; app.innerHTML=participantShell(`<div class="topline"><span class="pill">${state.round.number}라운드</span>${clock}</div><div class="typing-prompt">${escapeHtml(state.round.prompt)}</div>${submitted?`<div class="submitted centered"><h3>제출 완료 · 타이머 종료</h3><p>내 소요 시간 <strong>${fmtMs(submitted.elapsed_ms)}</strong></p></div>`:`<form id="typing-form"><input class="typing-input" id="typing-answer" autocomplete="off" spellcheck="false" placeholder="문장을 그대로 입력하세요" value="${escapeHtml(typingDraft)}"><button class="coral" style="width:100%;margin-top:12px">완료</button></form>`}`,'타이핑게임');
    const input=document.querySelector('#typing-answer');if(input){input.focus();input.addEventListener('input',()=>typingDraft=input.value);}document.querySelector('#typing-form')?.addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;const answer=input.value;const clockEl=document.querySelector('[data-typing-clock]');if(clockEl){clockEl.textContent=fmtMs(clockSync?.typingStart?performance.now()-clockSync.typingStart:0);clockEl.removeAttribute('data-typing-clock');}buttonBusy(button,true,'제출 중…');try{const result=await submitTypingWithRetry({roundId:state.round.id,answer});typingDraft='';participantRefreshSeq++;participantState={...participantState,mySubmission:{elapsed_ms:result.elapsedMs,is_correct:result.correct}};participantKey='';renderParticipant();toast(`접수 완료 · ${fmtMs(result.elapsedMs)}`,'success');}catch(error){if(clockEl)clockEl.setAttribute('data-typing-clock','');toast(error.message,'error');buttonBusy(button,false);}});
  } else if(state.phase==='result')app.innerHTML=participantShell(`<div class="centered"><h2>${state.round.number}라운드 종료</h2><p>다음 문제를 기다려 주세요.</p>${state.mySubmission?`<p>내 소요 시간 <strong>${fmtMs(state.mySubmission.elapsed_ms)}</strong></p>`:''}</div>`,'타이핑게임'); else return waitingView(state);
  wireParticipantLogout();syncClock(state);
}
function participantStateKey(state){return[state.selectedGame,state.phase,state.sessionId,state.questionNumber,state.round?.id,state.myVote,state.myAnswer,state.mySubmission?.elapsed_ms,state.aggregate?.a,state.aggregate?.b,state.aggregate?.o,state.aggregate?.x,state.myScore,state.winners?.length,state.isWinner,state.tieCandidates?.length,state.tieSlots,state.isTieCandidate].join('|');}
function renderParticipant(){if(!participantState)return;participantKey=participantStateKey(participantState);participantState.selectedGame==='telepathy'?telepathyView(participantState):participantState.selectedGame==='quiz'?quizView(participantState):typingView(participantState);fitAdaptiveText();}
async function refreshParticipant(){if(!participantToken)return registrationView();const seq=++participantRefreshSeq;try{const state=await api('state');if(seq!==participantRefreshSeq)return;participantState=state;syncClock(state);const key=participantStateKey(state);if(key!==participantKey)renderParticipant();else updateLiveNumbers(state);}catch(error){if(seq!==participantRefreshSeq)return;if(error.status===401){participantToken='';localStorage.removeItem('rds_participant_token');registrationView(error.message);clearTimeout(pollTimer);}else toast(error.message,'error');}}
function startParticipantPolling(){clearTimeout(pollTimer);runClock();const loop=async()=>{await refreshParticipant();const fast=['voting','typing','countdown','awaiting_result'].includes(participantState?.phase);pollTimer=setTimeout(loop,fast?850:1800);};loop();}

function adminLoginView(message=''){app.innerHTML=`<section class="card centered"><span class="eyebrow">ADMIN</span><h1 style="font-size:2.5rem">관리자 입장</h1>${message?`<p class="error">${escapeHtml(message)}</p>`:''}<form id="admin-login" class="form-grid"><label>관리자 비밀번호<input type="password" name="password" required autofocus></label><button class="primary">로그인</button></form></section>`;document.querySelector('#admin-login').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;buttonBusy(button,true);try{await api('admin-login',{body:Object.fromEntries(new FormData(event.currentTarget))});adminLoggedIn=true;adminKey='';await refreshAdmin();startAdminPolling();}catch(error){toast(error.message,'error');}finally{buttonBusy(button,false);}});}
function adminLayout(content){return`<div class="admin-shell"><aside class="sidebar card"><button data-tab="game" class="${adminTab==='game'?'active':''}">🎮 게임</button><button data-tab="manage" class="${adminTab==='manage'?'active':''}">⚙️ 관리</button><button id="admin-logout" class="ghost">로그아웃</button></aside><section id="admin-content">${content}</section></div>`;}
function adminStateKeyOf(state){return[state.state.selected_game,state.state.screen,state.session?.id,state.session?.status,state.timing?.phase,state.timing?.index,state.currentRound?.id,state.currentRound?.status,state.typingTiming?.phase,state.answers?.length,state.aggregate?.a,state.aggregate?.b,state.aggregate?.o,state.aggregate?.x,state.winners?.length,state.leaderboard?.length,state.quizTieCandidates?.length,state.quizTieSlots,adminTab].join('|');}
function renderAdmin(){if(!adminState)return;const type=adminState.state.selected_game;const running=adminState.session?.status==='running';const live=running&&adminState.state.screen==='game';document.body.classList.toggle('telepathy-admin-live',live&&type==='telepathy');document.body.classList.toggle('typing-admin-live',live&&type==='typing');document.body.classList.toggle('quiz-admin-live',live&&type==='quiz');if(live&&type==='telepathy')app.innerHTML=adminTelepathyLiveView(adminState);else if(live&&type==='typing')app.innerHTML=adminTypingLiveView(adminState);else if(live&&type==='quiz')app.innerHTML=adminQuizLiveView(adminState);else app.innerHTML=adminLayout(adminTab==='game'?adminGameView(adminState):adminManageView(adminState));adminKey=adminStateKeyOf(adminState);wireAdmin();wireQuizTieModal();syncClock(adminState);updateLiveNumbers(adminState);fitAdaptiveText();}
function adminTelepathyLiveView(state){
  const t=state.timing||{},q=state.session?.question_order?.[t.index],tie=t.index>=TOTAL_TELEPATHY,label=tie?`동점 결정 ${t.index-TOTAL_TELEPATHY+1}`:`${t.index+1} / ${TOTAL_TELEPATHY} · ${q?.category==='preference'?'취향':'업무 스타일'}`,total=state.participantCount||0,voted=state.voteCount||0;
  if(!q)return'<section class="telepathy-stage"><h1>문제를 불러오고 있습니다.</h1></section>';
  const top=`<div class="stage-top"><span class="eyebrow">${escapeHtml(label)}</span><span class="vote-count">전체 <span data-live-total>${total}</span>명 중 <strong><span data-live-count>${voted}</span>명 투표</strong></span></div>`;
  if(t.phase==='countdown')return`<section class="telepathy-stage">${top}<div class="stage-center" data-fit-box><p>문제를 준비하세요</p><div class="countdown"><span data-countdown>${fmtCountdown(t.remainingMs)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p></div></section>`;
  if(t.phase==='voting')return`<section class="telepathy-stage">${top}<div class="progress"><span data-time-bar data-duration="${TELEPATHY_VOTE_MS}"></span></div><div class="stage-center" data-fit-box><span class="stage-timer" data-stopwatch>${fmtStopwatch(t.remainingMs)}</span><h1 class="stage-question adaptive-stage-question" data-fit-text data-fit-min="24">${escapeHtml(q.prompt)}</h1><div class="stage-choices"><article class="stage-choice a"><strong>A</strong><span class="adaptive-option" data-fit-text data-fit-min="18">${escapeHtml(q.optionA)}</span></article><article class="stage-choice b"><strong>B</strong><span class="adaptive-option" data-fit-text data-fit-min="18">${escapeHtml(q.optionB)}</span></article></div><p class="stage-note">${tie?`전원이 투표 · 3등 커트라인 동점자 ${state.session.tiebreak_state?.candidateIds?.length||0}명에게만 점수 반영`:'참가자 선택을 기다리고 있습니다.'}</p></div></section>`;
  if(t.phase==='awaiting_result')return`<section class="telepathy-stage">${top}<div class="stage-center" data-fit-box><h1 class="stage-question">투표가 마감되었습니다</h1><p>결과는 버튼을 누를 때까지 공개되지 않습니다.</p><div class="stage-actions"><button id="reveal-telepathy" class="coral">게임결과 확인</button><button id="reset-rounds" class="ghost">게임 초기화</button></div></div></section>`;
  const a=state.aggregate||{},cls=c=>a.majority==='TIE'||a.majority===c?'majority':'minority',next=t.index<TOTAL_TELEPATHY-1?'다음 문제':tie?'동점 결과 반영':'최종 결과 확인';
  const preview=t.index>=TOTAL_TELEPATHY-1?rankingPreview(state.rankingPreview,state.tiePreviewCandidateIds?.length?state.tiePreviewCandidateIds:(state.session?.tiebreak_state?.candidateIds||[])):'';
  return`<section class="telepathy-stage result">${top}<div class="stage-center result-stage-center" data-fit-box><h1 class="stage-question adaptive-stage-question" data-fit-text data-fit-min="22">${escapeHtml(q.prompt)}</h1><div class="stage-choices"><article class="stage-choice a ${cls('A')}"><strong>A</strong><span class="adaptive-option" data-fit-text data-fit-min="17">${escapeHtml(q.optionA)}</span><em>${a.a||0}명 · ${a.aPct||0}%</em></article><article class="stage-choice b ${cls('B')}"><strong>B</strong><span class="adaptive-option" data-fit-text data-fit-min="17">${escapeHtml(q.optionB)}</span><em>${a.b||0}명 · ${a.bPct||0}%</em></article></div><h2>${a.majority==='TIE'?'동률 — 양쪽 선택 모두 인정':`다수 선택 ${a.majority}`}</h2>${preview}<div class="stage-actions"><button id="next-telepathy" class="coral">${next}</button><button id="reset-rounds" class="ghost">게임 초기화</button></div></div></section>`;
}
function rankingPreview(rows=[],candidates=[]){if(!rows.length)return'';const candidateSet=new Set(candidates);return`<div class="ranking-preview"><h3>현재 상위 결과</h3>${rows.slice(0,6).map((p,i)=>`<p class="${candidateSet.has(p.id)?'tie-candidate':''}"><strong>${i+1}.</strong> ${escapeHtml(p.name)} · ${p.score}점${p.tiePoints?` + 동점 ${p.tiePoints}점`:''}</p>`).join('')}<div class="tie-explain">3등 커트라인 동점자가 있으면 전원이 추가 문제에 참여하고, <strong>표시된 동점자에게만 추가 점수</strong>가 반영됩니다.</div></div>`;}
function adminTypingLiveView(state){
  const round=state.currentRound,count=state.answers?.length||0,t=state.typingTiming||{};
  if(!round)return'<section class="telepathy-stage"><h1>타이핑 문제를 준비하고 있습니다.</h1></section>';
  const open=round.status==='open';
  const top=`<div class="stage-top typing-stage-top"><span class="eyebrow">⌨️ ${round.round_no}라운드</span><div class="reception-count"><span>접수</span><strong data-live-count>${count}</strong><span>건</span></div></div>`;
  if(t.phase==='countdown')return`<section class="telepathy-stage typing-stage">${top}<div class="stage-center typing-stage-center" data-fit-box><h1 class="typing-stage-prompt" data-fit-text data-fit-min="24">${escapeHtml(round.prompt)}</h1><div class="countdown"><span data-countdown>${fmtCountdown(t.remainingMs||0)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p><div class="stage-actions"><button id="end-typing" class="danger">게임 종료</button></div></div></section>`;
  const closedElapsed=round.closed_at?Math.max(0,Date.parse(round.closed_at)-Date.parse(round.starts_at)):0;
  const clock=open?'<span class="stage-timer typing-elapsed" data-typing-clock>0.00초</span>':`<span class="stage-timer typing-elapsed">${fmtMs(closedElapsed)}</span>`;
  if(open)return`<section class="telepathy-stage typing-stage">${top}<div class="stage-center typing-stage-center" data-fit-box>${clock}<h1 class="typing-stage-prompt" data-fit-text data-fit-min="24">${escapeHtml(round.prompt)}</h1><div class="stage-actions typing-stage-actions"><button id="close-typing" class="yellow">라운드 마감</button><button id="end-typing" class="danger">게임 종료</button><button id="reset-current-typing" class="ghost">현재 라운드 초기화</button></div><p class="stage-note">관리자가 라운드 마감을 누를 때까지 타이머와 접수가 계속됩니다.</p></div></section>`;
  return`<section class="telepathy-stage typing-stage typing-result-stage">${top}<div class="stage-center typing-stage-center" data-fit-box>${clock}<h1 class="typing-stage-prompt result-prompt" data-fit-text data-fit-min="22">${escapeHtml(round.prompt)}</h1><div class="stage-actions typing-stage-actions"><button id="start-typing" class="coral">다음 문제</button><button id="end-typing" class="danger">게임 종료</button><button id="reset-current-typing" class="ghost">현재 라운드 초기화</button></div><section class="typing-results-panel"><h2>라운드 결과</h2>${answersTable(state.answers)}</section></div></section>`;
}
function adminQuizLiveView(state){
  const t=state.timing||{},q=state.question||state.session?.question_order?.[t.index],practice=t.index===0||q?.isPractice===true,label=practice?`연습문제 · ${t.index+1} / ${TOTAL_QUIZ}`:`${t.index+1} / ${TOTAL_QUIZ}`,count=state.answerCount||0;
  if(!q)return'<section class="telepathy-stage"><h1>퀴즈를 준비하고 있습니다.</h1></section>';
  const practiceNotice=practice?'<div class="practice-badge">연습문제 · 점수에 반영되지 않습니다</div>':'';
  const top=`<div class="stage-top"><span class="eyebrow">${escapeHtml(label)}</span><div class="quiz-admin-meta"><span class="vote-count"><strong>O/X 답변 <span data-live-count>${count}</span>명</strong></span><button id="end-quiz" class="danger">게임 종료</button></div></div>`;
  if(t.phase==='countdown')return`<section class="telepathy-stage quiz-stage">${top}<div class="stage-center quiz-stage-center" data-fit-box>${practiceNotice}<div class="countdown"><span data-countdown>${fmtCountdown(t.remainingMs)}</span></div><p class="countdown-caption">후 게임이 시작됩니다</p></div></section>`;
  if(t.phase==='voting')return`<section class="telepathy-stage quiz-stage">${top}<div class="progress"><span data-time-bar data-duration="${QUIZ_VOTE_MS}"></span></div><div class="stage-center quiz-stage-center" data-fit-box>${practiceNotice}<span class="stage-timer" data-stopwatch>${fmtStopwatch(t.remainingMs)}</span>${q.mediaUrl?`<img class="quiz-stage-image" src="${escapeHtml(assetUrl(q.mediaUrl))}" alt="인물의 왼쪽 눈, 코, 오른쪽 눈과 입을 분리해 배치한 연습문제 이미지">`:''}<h1 class="stage-question adaptive-stage-question" data-fit-text data-fit-min="22">${escapeHtml(q.prompt)}</h1><div class="stage-choices quiz-stage-choices"><article class="stage-choice quiz-o">O</article><article class="stage-choice quiz-x">X</article></div></div></section>`;
  if(t.phase==='awaiting_result')return`<section class="telepathy-stage quiz-stage">${top}<div class="stage-center quiz-stage-center" data-fit-box>${practiceNotice}<h1>답변이 마감되었습니다</h1><button id="reveal-quiz" class="coral">정답 공개</button></div></section>`;
  if(t.phase==='result')return`<section class="telepathy-stage quiz-stage quiz-result-stage">${top}<div class="stage-center quiz-stage-center" data-fit-box>${practiceNotice}${q.mediaUrl?`<img class="quiz-stage-image result-image" src="${escapeHtml(assetUrl(q.mediaUrl))}" alt="인물의 왼쪽 눈, 코, 오른쪽 눈과 입을 분리해 배치한 연습문제 이미지">`:''}<h1 class="stage-question adaptive-stage-question" data-fit-text data-fit-min="20">${escapeHtml(q.prompt)}</h1><div class="correct-answer">정답 ${escapeHtml(q.answer)}</div><div class="quiz-explanation stage-explanation"><strong>해설</strong><p>${escapeHtml(q.explanation||'')}</p></div><p class="quiz-counts">O ${state.aggregate?.o||0}명 · X ${state.aggregate?.x||0}명</p><button id="next-quiz" class="coral">${t.index<TOTAL_QUIZ-1?'다음 문제':'퀴즈 종료'}</button></div></section>`;
  return'<section class="telepathy-stage"><h1>퀴즈가 종료되었습니다.</h1></section>';
}
function adminGameView(state){const selected=state.state.selected_game,session=state.session;let live='<p class="muted">선택한 게임을 시작하면 참가자 화면이 자동으로 전환됩니다.</p>';if(session?.status==='finished'){if(selected==='telepathy')live=adminWinnersView(state.winners,true);else if(selected==='quiz')live=quizLeaderboardView(state.leaderboard||[],state.quizTieCandidates||[],state.quizTieSlots||0);else live=adminWinnersView(state.winners,false);}const startCard=`<section class="start-card"><div class="card center qr-card"><h2>참가 QR</h2><div class="qrbox"><img src="/qr.svg" alt="참가 QR"></div><p class="muted">${escapeHtml(location.origin+location.pathname)}</p></div><div class="start-panel"><img src="/assets/orac-start.webp" alt="빨간 버튼을 함께 누르는 ORAC 캐릭터"><button id="start-game">${selected==='quiz'?'게임시작':`${gameLabel(selected)} 시작!`}</button></div></section>`;return`<div class="stack"><section class="grid-3 game-grid"><article class="card game-selector ${selected==='typing'?'active':''}" data-game="typing"><span class="eyebrow">GAME 1</span><h2>⌨️ 타이핑게임</h2></article><article class="card game-selector ${selected==='telepathy'?'active':''}" data-game="telepathy"><span class="eyebrow">GAME 2</span><h2>🧠 케미 텔레파시</h2></article><article class="card game-selector ${selected==='quiz'?'active':''}" data-game="quiz"><span class="eyebrow">GAME 3</span><h2>⭕ R&amp;D본부 O/X 퀴즈</h2></article></section><section class="grid-3"><article class="kpi"><span class="muted">참가 등록</span><div class="big-number">${state.participantCount}<small>/350</small></div></article><article class="kpi"><span class="muted">선택 게임</span><div class="big-number small-label">${escapeHtml(gameLabel(selected))}</div></article><article class="kpi"><span class="muted">서버 연결</span><div class="big-number status-ok">정상</div></article></section>${!session||(session.status==='running'&&state.state.screen==='waiting')?startCard:live}</div>`;}
function adminWinnersView(winners=[],telepathy=false){return`<section class="card"><div class="topline"><div><span class="eyebrow">🎉 GAME OVER</span><h1>${telepathy?'케미 텔레파시 당첨자':'라운드별 타자왕'}</h1></div><button id="reset-rounds" class="danger">게임 기록 초기화</button></div><div class="winner-grid">${winners.slice(0,telepathy?3:winners.length).map((w,i)=>`<article class="winner"><div class="medal">${['🥇','🥈','🥉'][i]||'🏆'}</div><h3>${telepathy?'당첨':`${w.round?.round_no||i+1}라운드`}</h3><p><strong>${escapeHtml(w.participant?.name||'정답자 없음')}</strong></p><p class="muted">${escapeHtml(w.participant?.department||'')}</p><p>${telepathy?`${w.score}점`:fmtMs(w.elapsed_ms)}</p></article>`).join('')||'<p>확정된 결과가 없습니다.</p>'}</div></section>`;}
function quizLeaderboardView(rows=[],tieCandidates=[],tieSlots=0){
  const tiePopup=quizTieModal(tieCandidates,tieSlots,false);
  return`<section class="card quiz-final-card"><div class="topline"><div><span class="eyebrow">퀴즈 종료</span><h1>R&amp;D O/X 퀴즈 최종 당첨자</h1><p class="muted">1번 연습문제는 점수에서 제외되며, 최종 상위 2명만 당첨됩니다.</p></div><button id="reset-rounds" class="danger">게임 기록 초기화</button></div><div class="winner-grid quiz-winner-grid">${rows.map((r,i)=>`<article class="winner"><div class="medal">${['🥇','🥈'][i]||'🏆'}</div><h3>당첨</h3><p><strong>${escapeHtml(r.name)}</strong></p><p class="muted">${escapeHtml(r.department)}</p><p>${r.score} / ${QUIZ_SCORED_QUESTIONS}</p></article>`).join('')||'<p class="muted">가위바위보 결과를 기다리고 있습니다.</p>'}</div></section>${tiePopup}`;
}
function answersTable(answers=[]){return`<div class="table-wrap"><table><thead><tr><th>부서</th><th>이름</th><th>답안</th><th>판정</th><th>소요 시간</th></tr></thead><tbody>${answers.length?answers.map(a=>`<tr><td>${escapeHtml(a.participant?.department||'')}</td><td>${escapeHtml(a.participant?.name||'')}</td><td>${escapeHtml(a.answer||'')}</td><td class="${a.is_correct?'success':'error'}">${a.is_correct?'정답':'오답'}</td><td>${fmtMs(a.elapsed_ms)}</td></tr>`).join(''):'<tr><td colspan="5">접수된 답안이 없습니다.</td></tr>'}</tbody></table></div>`;}
function adminManageView(state){const prefs=state.questions.filter(q=>q.category==='preference'),works=state.questions.filter(q=>q.category==='work'),typings=state.questions.filter(q=>q.category==='typing'),quizzes=state.questions.filter(q=>q.category==='quiz');const rows=list=>list.map(q=>{const options=q.category==='preference'||q.category==='work'?`<input data-field="optionA" value="${escapeHtml(q.option_a)}" aria-label="선택 A"><input data-field="optionB" value="${escapeHtml(q.option_b)}" aria-label="선택 B">`:q.category==='quiz'?`<select data-field="answer" aria-label="정답"><option value="O" ${q.answer==='O'?'selected':''}>정답 O</option><option value="X" ${q.answer==='X'?'selected':''}>정답 X</option></select><textarea data-field="explanation" aria-label="해설" placeholder="정답 공개 때 표시할 해설">${escapeHtml(q.explanation||'')}</textarea>`:'';const label=q.category==='quiz'&&Number(q.sort_order)===1?'연습문제':q.category==='preference'?'취향':q.category==='work'?'업무':q.category==='quiz'?'퀴즈':'타이핑';return`<div class="question-edit ${q.category==='typing'?'typing':''} ${q.category==='quiz'?'quiz':''}" data-question-id="${q.id}" data-category="${q.category}"><strong>${label} ${q.sort_order}</strong><input data-field="prompt" value="${escapeHtml(q.prompt)}" aria-label="질문">${options}<label><input type="checkbox" data-field="active" ${q.active?'checked':''}> 사용</label></div>`;}).join('');return`<div class="stack"><section class="grid-2"><article class="card"><h2>참가 등록 관리</h2><p><strong>${state.participantCount} / 350명</strong></p><div class="admin-actions"><a class="button primary" href="${API}?action=export-participants">Excel 다운로드</a><button id="load-participants">명단 보기</button><button id="clear-participants" class="danger">명단 초기화</button></div><div id="participant-list"></div></article><article class="card"><h2>관리자 비밀번호 변경</h2><form id="password-form" class="form-grid"><label>새 비밀번호<input type="password" name="password" required></label><button class="primary">변경</button></form></article></section><section class="card"><h2>문제 관리</h2><p class="muted">O/X 1번은 연습문제로 고정되어 점수에 반영되지 않습니다. 11번까지 모두 사용하므로 각 문제의 문장·정답·해설을 함께 확인하세요. 2번 얼굴 이미지는 버전이 붙은 새 파일로 연결되어 이전 캐시가 표시되지 않습니다.</p><div id="question-editor">${rows([...prefs,...works,...typings,...quizzes])}</div><button id="save-questions" class="primary">문제 저장</button></section></div>`;}
function wireAdmin(){document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{adminTab=b.dataset.tab;adminKey='';renderAdmin();}));document.querySelector('#admin-logout')?.addEventListener('click',async()=>{await api('admin-logout',{body:{}});adminLoggedIn=false;clearTimeout(pollTimer);document.body.className='';adminLoginView();});document.querySelectorAll('[data-game]').forEach(card=>card.addEventListener('click',async()=>{if(card.dataset.game===adminState.state.selected_game)return;if(!confirm('참가자 화면의 게임을 전환할까요?'))return;try{await api('select-game',{body:{game:card.dataset.game}});adminKey='';await refreshAdmin();}catch(e){toast(e.message,'error');}}));document.querySelector('#start-game')?.addEventListener('click',async e=>{const game=adminState.state.selected_game;buttonBusy(e.currentTarget,true,'게임 시작 중…');try{await api('start-game',{body:{game}});adminKey='';await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#start-typing')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'문제 준비 중…');try{await api('start-typing',{body:{}});adminKey='';await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#reveal-telepathy')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'결과 집계 중…');try{await api('reveal-telepathy',{body:{}});adminKey='';await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#next-telepathy')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'진행 중…');try{const result=await api('next-telepathy',{body:{}});adminKey='';await refreshAdmin();if(result.phase==='tie-break')toast(`3등 커트라인 동점자 ${result.candidateCount}명의 추가 문제를 시작합니다.`,'success');}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#end-quiz')?.addEventListener('click',async()=>{if(!confirm('O/X 퀴즈를 지금 종료하고 순위를 확인할까요?'))return;try{const result=await api('end-quiz',{body:{}});adminState={...adminState,session:{...adminState.session,status:'finished'},leaderboard:result.leaderboard,quizTieCandidates:result.tieCandidates||[],quizTieSlots:result.tieSlots||0,state:{...adminState.state,screen:'results'}};adminKey='';renderAdmin();}catch(e){toast(e.message,'error');}});document.querySelector('#reveal-quiz')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'정답 공개 중…');try{await api('reveal-quiz',{body:{}});adminKey='';await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#next-quiz')?.addEventListener('click',async e=>{buttonBusy(e.currentTarget,true,'진행 중…');try{await api('next-quiz',{body:{}});adminKey='';await refreshAdmin();}catch(x){toast(x.message,'error');buttonBusy(e.currentTarget,false);}});document.querySelector('#close-typing')?.addEventListener('click',async e=>{const button=e.currentTarget,roundId=adminState.currentRound.id,clock=document.querySelector('[data-typing-clock]');if(clock){clock.textContent=fmtMs(clockSync?.typingStart?performance.now()-clockSync.typingStart:0);clock.removeAttribute('data-typing-clock');}adminRefreshSeq++;buttonBusy(button,true,'마감 중…');try{const result=await api('close-typing',{body:{roundId}});adminRefreshSeq++;adminState={...adminState,currentRound:result.round||{...adminState.currentRound,status:'closed',closed_at:new Date().toISOString()},typingTiming:result.typingTiming||{phase:'result',remainingMs:0},answers:result.answers||[]};adminKey='';renderAdmin();if(result.pendingResultSync)toast('라운드는 마감됐습니다. 결과표를 다시 동기화합니다.','success');refreshAdmin();}catch(error){if(clock)clock.setAttribute('data-typing-clock','');toast(error.message,'error');buttonBusy(button,false);}});document.querySelector('#end-typing')?.addEventListener('click',async()=>{if(!confirm('타이핑게임을 종료할까요?'))return;try{const result=await api('end-typing',{body:{}});adminState={...adminState,session:{...adminState.session,status:'finished'},winners:result.winners,state:{...adminState.state,screen:'results'}};adminKey='';renderAdmin();}catch(e){toast(e.message,'error');}});document.querySelector('#reset-current-typing')?.addEventListener('click',async()=>{if(!confirm('현재 라운드와 답안을 삭제할까요?'))return;try{await api('reset-current-typing',{body:{roundId:adminState.currentRound.id}});adminKey='';await refreshAdmin();}catch(e){toast(e.message,'error');}});document.querySelector('#reset-rounds')?.addEventListener('click',async()=>{const word=prompt('“게임 초기화”를 입력하세요.');if(word!=='게임 초기화')return;try{await api('reset-rounds',{body:{}});adminKey='';await refreshAdmin();}catch(e){toast(e.message,'error');}});document.querySelector('#load-participants')?.addEventListener('click',loadParticipants);document.querySelector('#clear-participants')?.addEventListener('click',async()=>{const word=prompt('“명단 초기화”를 입력하세요.');if(word!=='명단 초기화')return;try{await api('clear-participants',{body:{confirm:word}});await refreshAdmin();}catch(e){toast(e.message,'error');}});document.querySelector('#password-form')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=event.submitter;if(form.dataset.saving)return;form.dataset.saving='1';buttonBusy(button,true);try{await api('change-password',{body:Object.fromEntries(new FormData(form))});form.reset();toast('관리자 비밀번호를 변경했습니다.','success');}catch(error){toast(error.message,'error');}finally{delete form.dataset.saving;buttonBusy(button,false);}});document.querySelector('#save-questions')?.addEventListener('click',saveQuestions);}
async function loadParticipants(){try{const rows=await api('participants');document.querySelector('#participant-list').innerHTML=`<div class="table-wrap"><table><thead><tr><th>#</th><th>부서</th><th>사번</th><th>이름</th></tr></thead><tbody>${rows.map((p,i)=>`<tr><td>${i+1}</td><td>${escapeHtml(p.department)}</td><td>${escapeHtml(p.employee_no)}</td><td>${escapeHtml(p.name)}</td></tr>`).join('')}</tbody></table></div>`;}catch(e){toast(e.message,'error');}}
async function saveQuestions(){const questions=[...document.querySelectorAll('[data-question-id]')].map(row=>({id:Number(row.dataset.questionId),category:row.dataset.category,prompt:row.querySelector('[data-field="prompt"]').value,optionA:row.querySelector('[data-field="optionA"]')?.value,optionB:row.querySelector('[data-field="optionB"]')?.value,answer:row.querySelector('[data-field="answer"]')?.value,explanation:row.querySelector('[data-field="explanation"]')?.value,active:row.querySelector('[data-field="active"]').checked}));try{await api('save-questions',{body:{questions}});toast('문제를 저장했습니다.','success');adminState.questions=[];adminKey='';await refreshAdmin();}catch(e){toast(e.message,'error');}}
async function refreshAdmin(){const seq=++adminRefreshSeq;try{const priorQuestions=adminState?.questions||[];const state=await api('admin-state',{query:{includeQuestions:priorQuestions.length?'0':'1'}});if(seq!==adminRefreshSeq)return;if(!state.questions?.length&&priorQuestions.length)state.questions=priorQuestions;adminState=state;adminLoggedIn=true;syncClock(state);const key=adminStateKeyOf(state);if(key!==adminKey)renderAdmin();else updateLiveNumbers(state);}catch(error){if(seq!==adminRefreshSeq)return;if(error.status===401){adminLoggedIn=false;adminLoginView();clearTimeout(pollTimer);}else toast(error.message,'error');}}
function startAdminPolling(){clearTimeout(pollTimer);runClock();const loop=async()=>{if(adminLoggedIn){if(adminTab==='game')await refreshAdmin();const phase=adminState?.timing?.phase;const delay=['voting','countdown'].includes(phase)||adminState?.currentRound?.status==='open'?800:phase==='result'?4000:1500;pollTimer=setTimeout(loop,delay);}};loop();}

window.addEventListener('online',()=>{if(isAdmin&&adminLoggedIn)refreshAdmin();else if(!isAdmin&&participantToken)refreshParticipant();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){if(isAdmin&&adminLoggedIn)refreshAdmin();else if(!isAdmin&&participantToken)refreshParticipant();}});

if(isAdmin){adminLoginView();refreshAdmin().then(()=>{if(adminLoggedIn)startAdminPolling();});}
else if(!participantToken)registrationView();
else startParticipantPolling();
