import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const ui = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('live stages are constrained to the dynamic viewport', () => {
  assert.match(css, /\.telepathy-stage\{height:100vh;height:100dvh;min-height:0;overflow:hidden/);
  assert.match(css, /@media\(max-height:650px\)/);
  assert.match(ui, /data-fit-box/);
  assert.match(ui, /data-fit-text/);
  assert.match(ui, /function fitAdaptiveText/);
});

test('typing stage keeps receipt count, prompt, and controls in one viewport contract', () => {
  assert.match(ui, /typing-stage-top/);
  assert.match(ui, /typing-stage-prompt/);
  assert.match(ui, /typing-stage-actions/);
  assert.match(css, /\.typing-stage-prompt\{[^}]*max-height:36dvh/);
  assert.match(css, /\.reception-count strong\{[^}]*min-width:3ch/);
});

test('practice timer has a stable initial width', () => {
  assert.match(css, /\.practice-actions \.timer\{[^}]*width:180px;min-width:180px;max-width:180px;[^}]*font-variant-numeric:tabular-nums/);
});

test('O and X use enlarged viewport-responsive type', () => {
  assert.match(css, /\.quiz-stage-choices \.stage-choice\{[^}]*font-size:clamp\(7rem,20vmin,16rem\)/);
  assert.match(css, /\.ox-choice\{[^}]*font-size:clamp\(7rem,24vmin,13rem\)/);
});
