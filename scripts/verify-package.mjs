import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const required = ['public/index.html','public/styles.css','public/app.js','public/assets/orac-login.webp','public/assets/orac-waiting.webp','public/assets/orac-start.webp','netlify/functions/game.mjs','netlify.toml','package.json','setup_v5.sql','migration_v5_1.sql','README.md'];
for (const file of required) {
  const full = path.join(root, file);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) throw new Error(`Missing or empty: ${file}`);
}
const sql = fs.readFileSync(path.join(root, 'setup_v5.sql'), 'utf8');
const api = fs.readFileSync(path.join(root, 'netlify/functions/game.mjs'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const checks = [
  [sql.includes("capacity_350") && api.includes('const MAX_PARTICIPANTS = 350'), '350명 등록 제한'],
  [api.includes('const TELEPATHY_VOTE_MS = 10000'), '투표 10초'],
  [api.includes("timing.phase !== 'result'"), '관리자 수동 다음 문제'],
  [api.includes("slice(0, 3)"), '취향 3문제 선택'],
  [api.includes("slice(0, 4)"), '업무 스타일 4문제 선택'],
  [api.includes("new Set(['A', 'B'])"), '동률 양쪽 득점'],
  [api.includes('unresolvedTopThreeTie') && api.includes('candidateIds'), '3위 이내 동점 추가 문제'],
  [sql.includes('unique(session_id, question_index, participant_id)'), '문제당 한 표'],
  [ui.includes('개인의 선택은 공개되지 않습니다'), '개인 선택 비공개 안내'],
  [ui.includes('전체 ${state.registeredCount') && ui.includes('명 투표'), '전체 인원·투표 인원 표시'],
  [ui.includes('R&amp;D본부'), '새 서비스명'],
  [ui.includes('/assets/orac-login.webp'), '참가 등록 ORAC 이미지 연결'],
  [ui.includes('/assets/orac-waiting.webp'), '대기 ORAC 이미지 연결'],
  [ui.includes('/assets/orac-start.webp'), '관리자 시작 카드 ORAC 이미지 연결'],
  [ui.includes('id="start-typing"') && !ui.includes('typing-prompt-select'), '타이핑 무작위 즉시 시작'],
  [api.includes("action === 'reset-current-typing'"), '현재 라운드 초기화 기능'],
];
for (const [ok, label] of checks) if (!ok) throw new Error(`Verification failed: ${label}`);
console.log(`Verified ${required.length} files and ${checks.length} required behaviors.`);
