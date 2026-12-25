// RES-Q AI Hub Mobile · 공용 유틸
export const APP_NAME = 'RES-Q AI Hub';
export const APP_VERSION = '1.0.1';
export const APP_CHANNEL = 'resq-hub';
export const APP_PREFIX = 'resq-app-';
export const SW_CACHE = 'resq-app-v1.0.1';
export const PROMPT_SIZE_LIMIT = 20 * 1024 * 1024;
export const STORE_FILE_BYTE_LIMIT = 3 * 1024 * 1024;     // 파일 1개 보관 한도
export const STORE_SET_TOTAL_LIMIT = 12 * 1024 * 1024;    // 세트 전체 보관 한도
export const MAX_CHAT_FILE = 25 * 1024 * 1024;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(v) {
  return String(v == null ? '' : v)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function uid(prefix = 'id') {
  try {
    if (globalThis.crypto && crypto.randomUUID) return prefix + '_' + crypto.randomUUID();
  } catch (e) { /* ignore */ }
  const rnd = new Uint8Array(12);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(rnd);
  else for (let i = 0; i < rnd.length; i++) rnd[i] = Math.floor(Math.random() * 256);
  let s = '';
  for (const b of rnd) s += b.toString(16).padStart(2, '0');
  return prefix + '_' + Date.now().toString(36) + s;
}

export function pad2(n) { return String(n).padStart(2, '0'); }

export function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtClock(ts) {
  const d = new Date(ts || Date.now());
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

export function shortHash(h, n = 12) {
  if (!h) return '—';
  const s = String(h);
  return s.length <= n ? s : s.slice(0, n) + '…';
}

export function safeFileName(name) {
  let s = String(name == null ? '' : name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  s = s.replace(/^\.+/, '_');
  if (!s) s = 'download';
  if (s.length > 120) s = s.slice(0, 120);
  return s;
}

export function downloadBytes(bytesOrText, filename, mime = 'application/octet-stream') {
  const blob = bytesOrText instanceof Blob ? bytesOrText
    : new Blob([bytesOrText], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(filename);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 60000);
}

/** 클립보드 복사: Clipboard API → execCommand 폴백. 결과 {ok, method}. */
export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard' };
    }
  } catch (e) { /* fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return { ok, method: 'execCommand' };
  } catch (e) {
    return { ok: false, method: 'none' };
  }
}

export function debounce(fn, ms = 200) {
  let t = 0;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function readFileBytes(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(new Uint8Array(fr.result));
    fr.onerror = () => reject(new Error('파일을 읽지 못했습니다: ' + (file && file.name ? file.name : '')));
    fr.readAsArrayBuffer(file);
  });
}

export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('파일을 읽지 못했습니다: ' + (file && file.name ? file.name : '')));
    fr.readAsText(file, 'utf-8');
  });
}

export function isTextPath(path) {
  return /\.(html?|xhtml|js|mjs|cjs|ts|css|txt|md|json|jsonl|csv|tsv|xml|svg|yml|yaml|ini|log|sh|bat|cmd|py|sql|cjs)$/i.test(path);
}

export function bytesToString(bytes) {
  try { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); } catch (e) { return ''; }
}

export function truncate(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n) + '\n… (이하 ' + (s.length - n) + '자 생략)' : s;
}

export function normalizeNewlines(s) { return String(s).replace(/\r\n?/g, '\n'); }

export function lineDiffSummary(aText, bText, maxLines = 400) {
  const a = normalizeNewlines(aText).split('\n');
  const b = normalizeNewlines(bText).split('\n');
  // 간단한 LCS 기반 라인 비교(파일이 아주 크면 요약만)
  if (a.length > 3000 || b.length > 3000 || a.length * b.length > 4000000) {
    return { tooBig: true, added: null, removed: null, lines: [] };
  }
  const n = a.length, m = b.length;
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] = a[i] === b[j] ? dp[(i + 1) * (m + 1) + (j + 1)] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + (j + 1)]);
    }
  }
  const ops = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + (j + 1)]) { ops.push({ t: '-', s: a[i] }); removed++; i++; }
    else { ops.push({ t: '+', s: b[j] }); added++; j++; }
  }
  while (i < n) { ops.push({ t: '-', s: a[i] }); removed++; i++; }
  while (j < m) { ops.push({ t: '+', s: b[j] }); added++; j++; }
  // 변경 주변만 남기기
  const keep = new Array(ops.length).fill(false);
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].t !== ' ') {
      for (let d = -2; d <= 2; d++) { if (k + d >= 0 && k + d < ops.length) keep[k + d] = true; }
    }
  }
  const lines = [];
  let skipped = 0;
  for (let k = 0; k < ops.length; k++) {
    if (keep[k]) {
      if (skipped) { lines.push({ t: '…', s: skipped + '줄 변동 없음' }); skipped = 0; }
      lines.push(ops[k]);
    } else skipped++;
    if (lines.length >= maxLines) { lines.push({ t: '…', s: '이하 생략' }); break; }
  }
  return { tooBig: false, added, removed, lines };
}
