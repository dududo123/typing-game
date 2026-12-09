import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const required = [
  'public/index.html','public/styles.css','public/app.js',
  'public/assets/orac-login.webp','public/assets/orac-waiting.webp','public/assets/orac-start.webp','public/assets/quiz-face-parts-v5-4.webp',
  'netlify/functions/game.mjs','netlify.toml','package.json','package-lock.json','setup_v5.sql',
  'migration_v5_1.sql','migration_v5_2.sql','migration_v5_3.sql','migration_v5_4.sql','migration_v5_4_1.sql','migration_v5_5.sql',
  'scripts/api-flow.test.mjs','scripts/typing-close.test.mjs','scripts/v5_5_rules.test.mjs','scripts/viewport-contract.test.mjs',
  'README.md','VERIFICATION_v5.5.0.md',
];
for (const file of required) {
  const full = path.join(root, file);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) throw new Error(`Missing or empty: ${file}`);
}
const read = file => fs.readFileSync(path.join(root,file),'utf8');
const api = read('netlify/functions/game.mjs');
const ui = read('public/app.js');
const css = read('public/styles.css');
const setup = read('setup_v5.sql');
const migration = read('migration_v5_5.sql');
const html = read('public/index.html');
const checks = [
  [api.includes('const QUIZ_QUESTIONS = 11') && ui.includes('const TOTAL_QUIZ = 11'), 'O/X 11문제'],
  [setup.includes("'관리자가 11번 문제를 입력해 주세요.'") && setup.includes('question_index between 0 and 10'), '신규 설치 11번 문제와 답안 범위'],
  [migration.includes('sort_order = 11') && migration.includes('question_index between 0 and 10'), 'v5.5 마이그레이션'],
  [api.includes("return now < Date.parse(round.starts_at) ? 'countdown' : 'typing'") && !api.includes('TYPING_ROUND_MS'), '타이핑 수동 마감'],
  [api.includes('typingElapsedMs(round, now)') && api.includes('round.status !== \'open\''), '마감 전 무제한 접수'],
  [ui.includes('관리자가 라운드 마감을 누를 때까지 타이머와 접수가 계속됩니다.'), '수동 마감 안내'],
  [css.includes('width:180px;min-width:180px;max-width:180px') && css.includes('font-variant-numeric:tabular-nums'), '연습 타이머 고정 폭'],
  [css.includes('height:100dvh') && css.includes('@media(max-height:650px)'), '동적 뷰포트 레이아웃'],
  [ui.includes('function fitAdaptiveText') && ui.includes('data-fit-text'), '긴 문제 자동 글자 축소'],
  [css.includes('.quiz-stage-choices .stage-choice') && css.includes('font-size:clamp(7rem,20vmin,16rem)'), '관리자 O/X 확대'],
  [api.includes('quizOutcomeFromLeaderboard') && api.includes('2 - confirmed.length'), '2위 커트라인 동점 판정'],
  [ui.includes('가위바위보 대상자는 앞으로 나와 주세요') && ui.includes('quiz-tie-modal'), '가위바위보 별도 안내창'],
  [ui.includes('최종 당첨자 · 상위 2명') && ui.includes("['🥇','🥈']"), '최종 상위 2명 표시'],
  [html.includes('styles.css?v=5.5.0') && html.includes('app.js?v=5.5.0') && api.includes("version: '5.5.0'"), 'v5.5.0 캐시 버전'],
  [api.includes('rds_close_typing_round') && ui.includes("api('close-typing'") && ui.includes('renderAdmin();if(result.pendingResultSync)'), '라운드 마감 즉시 결과 전환'],
  [ui.includes('submitTypingWithRetry') && api.includes('duplicate: true') && api.includes('rds_typing_answers'), '기존 제출 재시도·중복 방지 유지'],
];
for (const [ok,label] of checks) if (!ok) throw new Error(`Verification failed: ${label}`);
console.log(`Verified ${required.length} files and ${checks.length} v5.5.0 behaviors.`);
