import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1].trim())
  .filter(Boolean);
if (scripts.length !== 1) throw new Error(`인라인 앱 스크립트가 1개여야 합니다. 현재: ${scripts.length}`);
new vm.Script(scripts[0], { filename: 'public/index.html:inline-app.js' });

const required = [
  '누구보다 빠르게<br>남들과는 다르게',
  '엑셀 다운로드',
  '게임 문제 변경',
  '다음 라운드 준비 완료',
  "answerTable(rows,d.phase!=='active')",
  '내 소요 시간',
  '주어진 문장을 빠르고 정확하게 치면 상품을 드립니다.',
  'id="participantLogout"',
  'next-round-visual',
  "api('status')",
  "api('adminPulse',",
  'clientElapsedMs:clickedElapsedMs',
  'background:var(--cream);border:3px solid var(--line);border-radius:20px',
  'background:var(--cream);border:3px solid var(--line);border-radius:22px',
  'function loadScript(src)'
];
for (const text of required) {
  if (!html.includes(text)) throw new Error(`필수 화면 요소가 없습니다: ${text}`);
}
for (const removed of ['내 접수 순위', '현재 접수</span>', '접수 시각</th>', 'minlength="12"', '부서·사번·이름을 등록하면 게임 대기실로 이동합니다.']) {
  if (html.includes(removed)) throw new Error(`제거 대상 화면 요소가 남아 있습니다: ${removed}`);
}
for (const eagerLibrary of ['<script src="https://cdn.jsdelivr.net/npm/qrcodejs', '<script src="https://cdn.jsdelivr.net/npm/xlsx']) {
  if (html.includes(eagerLibrary)) throw new Error(`초기 화면에서 불필요한 라이브러리를 불러오고 있습니다: ${eagerLibrary}`);
}
console.log('public/index.html syntax and feature checks passed');
