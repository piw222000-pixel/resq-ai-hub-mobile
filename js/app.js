// RES-Q AI Hub Mobile · 앱 진입점 (라우터 · 헤더 · 하단 메뉴 · 서비스워커)
import { $, esc, APP_VERSION } from './core.js';
import { getMeta } from './db.js';
import {
  S, initSync, setRerender, openProject, closeProject, reloadProject,
  renderSaveChip, renderGlobalBanners, retryLastSave, doConflictReload, compareConflict
} from './state.js';
import { renderHome, renderNew, renderImport } from './screens-home.js';
import { renderOverview } from './screens-overview.js';
import { renderRequest } from './screens-request.js';
import { renderConv } from './screens-conv.js';
import { renderFiles } from './screens-files.js';
import { renderMore } from './screens-more.js';
import { applyTheme, getTheme, cycleTheme, THEMES } from './theme.js';
import { toast } from './ui.js';

const TABS = ['overview', 'request', 'conv', 'files', 'more'];
const NAV_ITEMS = [
  ['overview', '🏠', '개요'],
  ['request', '✉️', '요청'],
  ['conv', '💬', '대화'],
  ['files', '🗂', '파일'],
  ['more', '⚙', '더보기']
];

function parseRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (e) { return s; } });
  if (!parts.length || parts[0] === 'home') return { name: 'home', params: {} };
  if (parts[0] === 'new') return { name: 'new', params: {} };
  if (parts[0] === 'import') return { name: 'import', params: {} };
  if (parts[0] === 'p' && parts[1]) {
    const tab = TABS.includes(parts[2]) ? parts[2] : 'overview';
    return { name: 'project', params: { id: parts[1], tab } };
  }
  return { name: 'home', params: {} };
}

function renderHeader() {
  const titleEl = document.getElementById('brandTitle');
  const subEl = document.getElementById('brandSub');
  const actions = document.getElementById('headerActions');
  if (S.project) {
    titleEl.textContent = S.project.title;
    const bl = S.pd.baseline || {};
    subEl.textContent = `${bl.version || '기준본 미등록'}${bl.build ? ' · ' + bl.build : ''} · 모바일 작업실`;
  } else {
    titleEl.textContent = 'RES-Q AI Hub';
    subEl.textContent = '모바일 작업실 · v' + APP_VERSION;
  }
  actions.innerHTML = '';
  if (S.project) {
    const chip = document.createElement('span');
    chip.className = 'save-chip';
    chip.id = 'saveChip';
    chip.setAttribute('role', 'status');
    chip.setAttribute('aria-live', 'polite');
    actions.appendChild(chip);
  }
  const tbtn = document.createElement('button');
  tbtn.type = 'button';
  tbtn.className = 'btn btn-sm btn-soft btn-icon';
  tbtn.id = 'btnTheme';
  tbtn.title = '테마 전환 (밝게 → 어둡게 → 고대비)';
  tbtn.setAttribute('aria-label', '테마 전환');
  tbtn.textContent = themeIcon();
  tbtn.addEventListener('click', () => { cycleTheme(); tbtn.textContent = themeIcon(); toast('테마: ' + themeLabel()); });
  actions.appendChild(tbtn);
  renderSaveChip();
}

function themeIcon() {
  const t = document.documentElement.dataset.theme || getTheme();
  const found = THEMES.find(x => x.id === t);
  return found ? found.icon : '☀';
}
function themeLabel() {
  const t = document.documentElement.dataset.theme || getTheme();
  const found = THEMES.find(x => x.id === t);
  return found ? found.ko : '밝게';
}

function renderBottomNav() {
  const nav = document.getElementById('bottomNav');
  const view = document.getElementById('view');
  if (!S.project || S.route.name !== 'project') {
    nav.hidden = true;
    nav.innerHTML = '';
    view.classList.add('no-nav');
    return;
  }
  view.classList.remove('no-nav');
  nav.hidden = false;
  const tab = S.route.params.tab || 'overview';
  nav.innerHTML = NAV_ITEMS.map(([k, ico, label]) => `<button type="button" data-nav="${k}" class="${tab === k ? 'active' : ''}" ${tab === k ? 'aria-current="page"' : ''}><span class="ico" aria-hidden="true">${ico}</span><span>${label}</span></button>`).join('');
  nav.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => {
    navigateTo(`#/p/${S.project.id}/${b.dataset.nav}`);
  }));
}

function navigateTo(hash) {
  if (location.hash === hash) { renderRoute(); return; }
  location.hash = hash;
}

async function renderTab(tab, view) {
  if (tab === 'overview') return renderOverview(view);
  if (tab === 'request') return renderRequest(view);
  if (tab === 'conv') return renderConv(view);
  if (tab === 'files') return renderFiles(view);
  if (tab === 'more') return renderMore(view);
  return renderOverview(view);
}

async function renderRoute() {
  const route = parseRoute();
  S.route = route;
  const view = document.getElementById('view');
  try {
    if (route.name === 'home') {
      if (S.project) closeProject();
      await renderHome(view);
    } else if (route.name === 'new') {
      renderNew(view);
    } else if (route.name === 'import') {
      renderImport(view);
    } else if (route.name === 'project') {
      if (!S.project || S.project.id !== route.params.id) {
        await openProject(route.params.id);
      }
      await renderTab(route.params.tab, view);
    }
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div id="banners"></div>
      <div class="banner bad"><strong>화면을 불러오지 못했습니다.</strong><br>${esc(e && e.message ? e.message : e)}</div>
      <button type="button" class="btn btn-primary btn-block" id="btnErrorHome">시작 화면으로</button>`;
    const hb = document.getElementById('btnErrorHome');
    if (hb) hb.addEventListener('click', () => navigateTo('#/home'));
  }
  renderHeader();
  renderBottomNav();
  renderGlobalBanners();
  document.title = S.project ? `${S.project.title} · RES-Q AI Hub` : 'RES-Q AI Hub · 모바일';
}

async function onGlobalClick(e) {
  const t = e.target.closest('[data-global-act]');
  if (!t) return;
  const act = t.dataset.globalAct;
  if (act === 'retry-save') { retryLastSave(); }
  else if (act === 'export-json-now') {
    try {
      const mod = await import('./backup.js');
      if (!S.project) { toast('프로젝트를 먼저 여세요.'); return; }
      const r = await mod.exportRecordJson();
      if (r) toast('기록 JSON을 내보냈습니다: ' + r.name, 3200);
    } catch (err) { toast('내보내기 실패: ' + (err && err.message ? err.message : err)); }
  }
  else if (act === 'conflict-reload') { await doConflictReload(); }
  else if (act === 'conflict-compare') { await compareConflict(); }
}

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (!location.protocol.startsWith('http')) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    S.swReg = reg;
    if (reg.waiting) { try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { /* ignore */ } }
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          try { nw.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { /* ignore */ }
        }
      });
    });
  } catch (e) {
    S.swError = e && e.message ? e.message : String(e);
    console.warn('SW 등록 실패:', S.swError);
  }
}

async function init() {
  applyTheme(getTheme());
  setRerender(renderRoute);
  initSync();
  try { S.lastProjectId = (await getMeta('lastProjectId')) || null; } catch (e) { /* ignore */ }
  if (!location.hash) {
    try { history.replaceState(null, '', '#/home'); } catch (e) { location.hash = '#/home'; }
  }
  window.addEventListener('hashchange', renderRoute);
  document.addEventListener('click', onGlobalClick);
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el && el.matches && el.matches('input, textarea, select')) {
      setTimeout(() => { try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) { /* ignore */ } }, 220);
    }
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('unhandledrejection', e.reason);
  });
  window.addEventListener('online', () => toast('온라인 상태입니다.'));
  window.addEventListener('offline', () => toast('오프라인 — 앱 캐시로 핵심 기능을 계속 사용할 수 있습니다.', 3000));
  registerSW();
  await renderRoute();

  // 테스트·진단용 읽기 중심 훅
  window.__resqDebug = {
    state: S,
    appVersion: APP_VERSION,
    openProject,
    reloadProject,
    closeProject,
    renderRoute,
    saveState: () => S.saveState,
    retryLastSave
  };
}

init().catch((e) => {
  console.error(e);
  const view = document.getElementById('view');
  if (view) view.innerHTML = `<div class="banner bad">앱을 시작하지 못했습니다: ${esc(e && e.message ? e.message : e)}</div>`;
});
