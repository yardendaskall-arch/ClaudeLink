'use strict';
// Small line diff (LCS) used for the "what just changed" view.

const MAX_CELLS = 4_000_000; // DP table limit; beyond this we fall back to a plain replace
const CONTEXT = 2;

function splitLines(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lcsOps(A, B) {
  const n = A.length, m = B.length;
  if (n * m > MAX_CELLS) {
    return [...A.map((l) => ({ t: '-', l })), ...B.map((l) => ({ t: '+', l }))];
  }
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push({ t: ' ', l: A[i] }); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) ops.push({ t: '-', l: A[i++] });
    else ops.push({ t: '+', l: B[j++] });
  }
  while (i < n) ops.push({ t: '-', l: A[i++] });
  while (j < m) ops.push({ t: '+', l: B[j++] });
  return ops;
}

// Keep changed lines plus a little context; collapse long unchanged runs into {t:'~', n}.
function compact(ops, maxLines) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((op, i) => {
    if (op.t === ' ') return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k++) keep[k] = true;
  });
  const out = [];
  let skipped = 0;
  let truncated = false;
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) { skipped++; continue; }
    if (skipped) { out.push({ t: '~', n: skipped }); skipped = 0; }
    if (out.length >= maxLines) { truncated = true; break; }
    out.push(ops[i]);
  }
  if (skipped && !truncated) out.push({ t: '~', n: skipped });
  return { lines: out, truncated };
}

function lineDiff(oldText, newText, maxLines = 300) {
  const a = splitLines(oldText), b = splitLines(newText);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const mid = lcsOps(a.slice(s, ea), b.slice(s, eb));
  const ops = [
    ...a.slice(0, s).map((l) => ({ t: ' ', l })),
    ...mid,
    ...a.slice(ea).map((l) => ({ t: ' ', l })),
  ];
  const added = mid.filter((o) => o.t === '+').length;
  const removed = mid.filter((o) => o.t === '-').length;
  const { lines, truncated } = compact(ops, maxLines);
  return { added, removed, lines, truncated };
}

// Diff for a brand-new file: everything is an addition (capped preview).
function createdPreview(text, maxLines = 80) {
  const all = splitLines(text);
  return {
    added: all.length,
    removed: 0,
    lines: all.slice(0, maxLines).map((l) => ({ t: '+', l })),
    truncated: all.length > maxLines,
  };
}

module.exports = { lineDiff, createdPreview, splitLines };
