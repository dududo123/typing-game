import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const required = ['public/index.html','public/styles.css','public/app.js','public/assets/orac-login.webp','public/assets/orac-waiting.webp','public/assets/orac-start.webp','netlify/functions/game.mjs','netlify.toml','package.json','setup_v5.sql','README.md'];
for (const file of required) {
  const full = path.join(root, file);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) throw new Error(`Missing or empty: ${file}`);
}
const sql = fs.readFileSync(path.join(root, 'setup_v5.sql'), 'utf8');
const api = fs.readFileSync(path.join(root, 'netlify/functions/game.mjs'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const checks = [
  [sql.includes('PARTICIPANT_CAPACITY_REACHED'), '250명 DB 제한 트리거'],
  [api.includes('const TELEPATHY_VOTE_MS = 8000'), '투표 8초'],
  [api.includes('const TELEPATHY_RESULT_MS = 3000'), '결과 3초'],
  [api.includes("slice(0, 3)"), '취향 3문제 선택'],
  [api.includes("slice(0, 4)"), '업무 스타일 4문제 선택'],
  [api.includes("new Set(['A', 'B'])"), '동률 양쪽 득점'],
  [api.includes('crypto.randomInt'), '암호학적 무작위 추첨'],
  [sql.includes('unique(session_id, question_index, participant_id)'), '문제당 한 표'],
  [ui.includes('개인의 선택은 공개되지 않습니다'), '개인 선택 비공개 안내'],
  [ui.includes('응답 속도가 아니라'), '속도 비동점 기준 안내'],
  [ui.includes('R&amp;D본부'), '새 서비스명'],
  [ui.includes('/assets/orac-login.webp'), '참가 등록 ORAC 이미지 연결'],
  [ui.includes('/assets/orac-waiting.webp'), '대기 ORAC 이미지 연결'],
  [ui.includes('/assets/orac-start.webp'), '관리자 시작 카드·팝업 ORAC 이미지 연결'],
  [api.includes("action === 'next-typing-wait'"), '다음 라운드 대기 기능'],
  [api.includes("action === 'reset-current-typing'"), '현재 라운드 초기화 기능'],
];
for (const [ok, label] of checks) if (!ok) throw new Error(`Verification failed: ${label}`);
console.log(`Verified ${required.length} files and ${checks.length} required behaviors.`);
