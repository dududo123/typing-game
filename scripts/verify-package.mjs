import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(new URL('..',import.meta.url).pathname);
const required=['public/index.html','public/styles.css','public/app.js','public/assets/orac-login.webp','public/assets/orac-waiting.webp','public/assets/orac-start.webp','public/assets/quiz-face-parts-v5-4.webp','netlify/functions/game.mjs','netlify.toml','package.json','setup_v5.sql','migration_v5_1.sql','migration_v5_2.sql','migration_v5_3.sql','migration_v5_4.sql','migration_v5_4_1.sql','scripts/api-flow.test.mjs','scripts/typing-close.test.mjs','README.md','VERIFICATION_v5.4.1.md'];
for(const file of required){const full=path.join(root,file);if(!fs.existsSync(full)||fs.statSync(full).size===0)throw new Error(`Missing or empty: ${file}`);}
const sql=fs.readFileSync(path.join(root,'setup_v5.sql'),'utf8');
const migration=fs.readFileSync(path.join(root,'migration_v5_2.sql'),'utf8');
const migration53=fs.readFileSync(path.join(root,'migration_v5_3.sql'),'utf8');
const migration54=fs.readFileSync(path.join(root,'migration_v5_4.sql'),'utf8');
const migration541=fs.readFileSync(path.join(root,'migration_v5_4_1.sql'),'utf8');
const api=fs.readFileSync(path.join(root,'netlify/functions/game.mjs'),'utf8');
const ui=fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const checks=[
 [api.includes('const TELEPATHY_VOTE_MS = 12000'),'텔레파시 12초'],
 [api.includes('const QUIZ_VOTE_MS = 11000'),'O/X 퀴즈 11초'],
 [api.includes('const TELEPATHY_QUESTIONS = 10'),'텔레파시 10문제'],
 [api.includes("phase: 'awaiting_result'")&&api.includes('revealTelepathyResult'),'수동 게임결과 확인'],
 [ui.includes('data-stopwatch')&&ui.includes('requestAnimationFrame'),'연속 스톱워치'],
 [ui.includes('아쉽지만 다음게임을 기약해주세요.'),'참가자 미당첨 안내'],
 [ui.includes("telepathy?'당첨'"),'관리자 당첨 표기'],
 [api.includes('crossesCutoff'),'3등 커트라인 동점 판정'],
 [ui.includes('동점자에게만 추가 점수'),'동점 게임 설명'],
 [ui.includes('adminTypingLiveView')&&ui.includes('reception-count'),'타이핑 전용 화면과 큰 접수 건수'],
 [ui.includes('const result=await api(\'end-typing\'')&&!ui.includes("await api('end-typing',{body:{}});await refreshAdmin"),'타이핑 종료 즉시 결과 반영'],
 [api.includes("game_type: 'quiz'")&&api.includes('submitQuiz'),'R&D O/X 퀴즈 서버'],
 [ui.includes('R&D본부, 어디까지 알고 있니?')&&ui.includes('adminQuizLiveView'),'R&D O/X 퀴즈 화면'],
 [sql.includes("category in ('preference','work','typing','quiz')")&&sql.includes('rds_quiz_answers'),'퀴즈 DB'],
 [migration.includes("19개팀, 1개담당")&&migration.includes("'O',null,2"),'2번 퀴즈와 정답 O'],
 [migration.includes('/assets/quiz-face-parts.webp'),'맛보기 이미지 연결'],
 [migration53.includes('12:30~13:31')&&migration53.includes("answer = 'X'")&&migration53.includes('sort_order = 2'),'v5.3 문제 순서와 점심시간 정답'],
 [migration54.includes('add column if not exists explanation')&&api.includes('QUIZ_SCORED_QUESTIONS')&&api.includes('if (index === 0) continue'),'연습문제 점수 제외와 해설 DB'],
 [ui.includes('연습문제 · 점수에 반영되지 않습니다')&&ui.includes('quiz-explanation'),'연습문제와 해설 화면'],
 [ui.includes('submitTypingWithRetry')&&api.includes('TYPING_SUBMIT_GRACE_MS'),'타이핑 제출 재시도와 전송 유예'],
 [ui.includes("clockEl.removeAttribute('data-typing-clock')")&&ui.includes('mySubmission:{elapsed_ms:result.elapsedMs'),'참가자 제출 즉시 타이머 정지'],
 [ui.includes('typingTiming')&&ui.includes('라운드 결과'),'관리자 카운트다운·마감 결과 이동'],
 [api.includes('const starts = new Date(Date.now() + 3000); const ends = new Date(starts.getTime() + TYPING_ROUND_MS)'),'타이핑 관리자·참가자 공통 3초 카운트다운'],
 [ui.includes('participantRefreshSeq')&&ui.includes('state.round?.id')&&ui.includes("document.addEventListener('visibilitychange'"),'참가자 다음 문제 상태 전환 보호'],
 [migration541.includes('rds_close_typing_round')&&migration541.includes('for update')&&migration541.includes('on conflict (round_id) do nothing'),'타이핑 마감·우승자 확정 원자 처리'],
 [api.includes("db('rpc/rds_close_typing_round'")&&api.includes("typingTiming: { phase: 'result'")&&api.includes('pendingResultSync'),'타이핑 마감 응답 결과 스냅샷'],
 [ui.includes("const result=await api('close-typing'")&&ui.includes('adminRefreshSeq++;adminState=')&&ui.includes('renderAdmin();if(result.pendingResultSync)'),'타이핑 마감 즉시 타이머 정지·결과 렌더링'],
 [migration54.includes('/assets/quiz-face-parts-v5-4.webp')&&ui.includes('v=5.4.1'),'얼굴 이미지 캐시 무효화'],
 [ui.includes("api('start-game'")&&api.includes('startSelectedGame'),'선택 게임 단일 시작 경로'],
 [ui.includes("api('end-quiz'")&&api.includes('endQuiz'),'O/X 중간 종료와 순위 집계'],
 [ui.includes('O/X 답변')&&!ui.includes('전체 ${state.participantCount||0}명 중'),'관리자 O/X 답변 인원만 표시'],
 [ui.includes('후 게임이 시작됩니다'),'카운트다운 안내 문구'],
 [!ui.includes('requestFullscreen'),'별도 전체화면 요청 제거'],
];
for(const [ok,label] of checks)if(!ok)throw new Error(`Verification failed: ${label}`);
console.log(`Verified ${required.length} files and ${checks.length} required behaviors.`);
