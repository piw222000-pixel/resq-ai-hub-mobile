// RES-Q AI Hub Mobile · 앱 상태·저장·탭 동기화
import {
  getMeta, setMeta, dbGet, dbGetAll, dbGetByProject, dbGetAllProjectData,
  runWrite, createProject, deleteProject, ConflictError, resetOpenState
} from './db.js';
import { TabSync } from './sync.js';
import { uid, fmtClock, esc } from './core.js';
import { assigneesFromRoles, mergeDefaultAssignees } from './prompt.js';
import { toast, openModal, modalAlert } from './ui.js';

export const S = {
  tabId: uid('tab'),
  projects: [],
  project: null,
  rev: 0,
  pd: {},
  conversations: [],
  messages: [],
  filesets: [],
  filesIndex: [],
  snapshots: [],
  prompts: [],
  logs: [],
  saveState: 'idle',       // idle | saving | saved | error
  savedAt: null,
  saveError: null,
  failedOp: null,
  conflict: null,
  theme: 'light',
  swReg: null,
  swError: null,
  view: {},
  route: { name: 'home', params: {} },
  lastProjectId: null
};

let rerenderFn = () => {};
export function setRerender(fn) { rerenderFn = fn; }
export function rerender() { try { rerenderFn(); } catch (e) { console.error(e); } }

export let sync = null;
export function initSync() {
  if (sync) return sync;
  sync = new TabSync(S.tabId, onRemoteMessage);
  return sync;
}

export function navigate(hash) {
  if (location.hash === hash) { rerender(); return; }
  location.hash = hash;
}

export function ensurePdDefaults(pd) {
  if (!pd || typeof pd !== 'object') return pd;
  if (!pd.info) pd.info = { isSummary: false, source: '직접 생성' };
  if (!pd.baseline) pd.baseline = { version: '미등록', build: '', file: '', sha256: '', status: '' };
  if (!Array.isArray(pd.goals)) pd.goals = [];
  if (!Array.isArray(pd.items)) pd.items = [];
  if (!Array.isArray(pd.openIssues)) pd.openIssues = [];
  if (!Array.isArray(pd.nextTasks)) pd.nextTasks = [];
  if (!pd.roles || typeof pd.roles !== 'object') pd.roles = {};
  if (!Array.isArray(pd.assignees) || !pd.assignees.length) pd.assignees = assigneesFromRoles(pd.roles);
  else pd.assignees = mergeDefaultAssignees(pd.assignees);
  if (!Array.isArray(pd.baselineHistory)) pd.baselineHistory = [];
  if (!Array.isArray(pd.issueHistory)) pd.issueHistory = [];
  if (!Array.isArray(pd.imports)) pd.imports = [];
  if (pd.activeSetId === undefined) pd.activeSetId = null;
  return pd;
}

export async function loadProjects() {
  const all = await dbGetAll('projects');
  all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  S.projects = all;
  return all;
}

export async function openProject(id, opts = {}) {
  const project = await dbGet('projects', id);
  if (!project) throw new Error('프로젝트를 찾을 수 없습니다.');
  S.project = project;
  S.rev = project.rev;
  S.pd = ensurePdDefaults(await dbGetAllProjectData(id));
  S.conversations = (await dbGetByProject('conversations', id)).sort((a, b) => (b.start || b.importedAt || 0) - (a.start || a.importedAt || 0));
  S.messages = await dbGetByProject('messages', id);
  S.filesets = (await dbGetByProject('filesets', id)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const allFiles = await dbGetByProject('files', id);
  S.filesIndex = allFiles.map(f => ({ id: f.id, setId: f.setId, path: f.path, sha256: f.sha256, size: f.size, stored: f.stored }));
  S.snapshots = (await dbGetByProject('snapshots', id)).sort((a, b) => (b.at || 0) - (a.at || 0));
  S.prompts = (await dbGetByProject('prompts', id)).sort((a, b) => (b.at || 0) - (a.at || 0));
  S.logs = (await dbGetByProject('logs', id)).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 120);
  S.conflict = null;
  S.failedOp = null;
  S.saveState = 'idle';
  S.saveError = null;
  S.savedAt = null;
  S.lastProjectId = id;
  S.view = {};
  try { await setMeta('lastProjectId', id); } catch (e) { /* ignore */ }
  return project;
}

export async function reloadProject() {
  if (!S.project) return;
  const id = S.project.id;
  await openProject(id);
  renderGlobalBanners();
  renderSaveChip();
}

export function closeProject() {
  S.project = null; S.rev = 0; S.pd = {}; S.conversations = []; S.messages = [];
  S.filesets = []; S.filesIndex = []; S.snapshots = []; S.prompts = []; S.logs = [];
  S.conflict = null; S.failedOp = null; S.saveState = 'idle'; S.saveError = null; S.view = {};
}

export function currentFileset() {
  if (!S.pd || !S.pd.activeSetId) return null;
  return S.filesets.find(f => f.id === S.pd.activeSetId) || null;
}

export async function getFileRecord(setId, path) {
  return dbGet('files', setId + '::' + path);
}

export function logLocal(text) {
  S.logs.unshift({ id: uid('log'), projectId: S.project ? S.project.id : null, at: Date.now(), text });
  if (S.logs.length > 120) S.logs.length = 120;
}

// ---------------------------------------------------------------------------
// 저장 상태 UI
// ---------------------------------------------------------------------------
export function setSaveState(state, detail) {
  S.saveState = state;
  if (state === 'saved') { S.savedAt = (detail && detail.updatedAt) || Date.now(); S.saveError = null; S.failedOp = null; }
  if (state === 'error') { S.saveError = detail || new Error('알 수 없는 저장 오류'); }
  if (state === 'saving') { S.saveError = null; }
  renderSaveChip();
  renderGlobalBanners();
}

export function renderSaveChip() {
  const chip = document.getElementById('saveChip');
  if (!chip) return;
  chip.classList.remove('saved', 'saving', 'error');
  if (S.saveState === 'saving') { chip.classList.add('saving'); chip.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>저장 중…</span>'; }
  else if (S.saveState === 'saved') { chip.classList.add('saved'); chip.textContent = '✓ 저장 완료 ' + fmtClock(S.savedAt); }
  else if (S.saveState === 'error') { chip.classList.add('error'); chip.textContent = '⚠ 저장 실패'; }
  else { chip.textContent = S.project ? '자동저장 켜짐' : ''; }
  chip.setAttribute('aria-label', '저장 상태: ' + (S.saveState === 'saved' ? '저장 완료' : S.saveState === 'error' ? '저장 실패' : S.saveState === 'saving' ? '저장 중' : '대기'));
}

export function renderGlobalBanners() {
  const box = document.getElementById('banners');
  if (!box) return;
  let html = '';
  if (S.saveState === 'error' && S.project) {
    const msg = S.saveError && S.saveError.message ? S.saveError.message : String(S.saveError || '');
    html += `<div class="banner bad" id="saveErrorBanner" role="alert">
      <strong>⚠ 저장 실패</strong> — 마지막 변경이 기기에 저장되지 않았습니다.<br>
      <small>사유: ${esc(msg)}</small>
      <div class="btn-row">
        <button type="button" class="btn btn-sm btn-primary" data-global-act="retry-save" id="btnRetrySave">재시도</button>
        <button type="button" class="btn btn-sm btn-soft" data-global-act="export-json-now" id="btnExportNow">지금 JSON 내보내기</button>
      </div>
    </div>`;
  }
  if (S.conflict && S.project) {
    html += `<div class="banner warn" id="conflictBanner" role="alert">
      <strong>⚠ 다른 탭에서 먼저 수정했습니다</strong> — 덮어쓰기가 차단되었습니다. (저장소 rev ${esc(S.conflict.actualRev)} · 내 화면 rev ${esc(S.rev)})
      <div class="btn-row">
        <button type="button" class="btn btn-sm btn-primary" data-global-act="conflict-reload" id="btnConflictReload">새로 불러오기</button>
        <button type="button" class="btn btn-sm btn-soft" data-global-act="conflict-compare" id="btnConflictCompare">비교 보기</button>
      </div>
    </div>`;
  }
  box.innerHTML = html;
}

export function onRemoteMessage(m, via) {
  if (m.type === 'project-updated') {
    if (S.project && m.projectId === S.project.id) {
      if (typeof m.rev === 'number' && m.rev > S.rev && !S.conflict) {
        S.conflict = { actualRev: m.rev, via, at: m.at, desc: m.desc || '' };
        renderGlobalBanners();
        toast('다른 탭에서 변경되었습니다 — 덮어쓰기가 차단됩니다.', 3200);
      }
    }
  } else if (m.type === 'projects-changed') {
    if (!S.project) { loadProjects().then(() => { if (S.route.name === 'home') rerender(); }).catch(() => {}); }
  }
}

// ---------------------------------------------------------------------------
// 저장 트랜잭션
// ---------------------------------------------------------------------------
export async function commit(desc, storeNames, mutate) {
  if (!S.project) return false;
  if (S.conflict) {
    toast('다른 탭에서 변경되어 덮어쓰기가 차단되었습니다. 먼저 새로 불러오기 하세요.', 3200);
    renderGlobalBanners();
    return false;
  }
  const op = { desc, storeNames, mutate };
  return executeOp(op);
}

export async function executeOp(op) {
  if (!S.project) return false;
  if (S.conflict) return false;
  setSaveState('saving');
  const allStores = Array.from(new Set([...op.storeNames, 'logs']));
  const projectId = S.project.id;
  try {
    const res = await runWrite(projectId, S.rev, allStores, (ctx) => {
      op.mutate(ctx);
      ctx.put('logs', { id: uid('log'), projectId, at: Date.now(), text: op.desc });
    });
    S.rev = res.rev;
    S.project.rev = res.rev;
    S.project.updatedAt = res.updatedAt;
    S.failedOp = null;
    S.saveState = 'saved';
    S.savedAt = res.updatedAt;
    S.saveError = null;
    logLocal(op.desc);
    if (S.projects && S.projects.length) {
      const p = S.projects.find(x => x.id === projectId);
      if (p) { p.rev = res.rev; p.updatedAt = res.updatedAt; }
      S.projects.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    renderSaveChip();
    renderGlobalBanners();
    if (sync) sync.post({ type: 'project-updated', projectId, rev: S.rev, desc: op.desc });
    return true;
  } catch (e) {
    if (e && (e.name === 'ConflictError' || e.code === 'CONFLICT')) {
      S.conflict = { actualRev: e.actualRev != null ? e.actualRev : null, at: Date.now(), desc: op.desc };
      S.saveState = 'idle';
      S.failedOp = op;
      renderSaveChip();
      renderGlobalBanners();
      showConflictPrompt();
      return false;
    }
    S.failedOp = op;
    S.saveError = e || new Error('저장소 오류');
    S.saveState = 'error';
    renderSaveChip();
    renderGlobalBanners();
    if (S.route.name !== 'home' && S.route.name !== 'import' && S.route.name !== 'new') toast('저장 실패 — 재시도하거나 JSON으로 내보내세요.', 3200);
    return false;
  }
}

/** S.pd의 지정 key들을 한 트랜잭션으로 저장(+추가 쓰기) */
export async function savePdKeys(keys, desc, extraMutate = null, storeNames = []) {
  const values = {};
  for (const k of keys) values[k] = S.pd[k];
  return commit(desc, ['projectData', ...storeNames], (ctx) => {
    for (const k of keys) ctx.putPd(k, values[k]);
    if (extraMutate) extraMutate(ctx, values);
  });
}

export function retryLastSave() {
  if (!S.failedOp) { toast('재시도할 저장이 없습니다.'); return; }
  if (S.conflict) { toast('먼저 새로 불러오기 하세요.'); return; }
  executeOp(S.failedOp);
}

export function showConflictPrompt() {
  if (!S.conflict) return;
  openModal({
    title: '다른 탭에서 변경됨 — 덮어쓰기 차단',
    bodyHtml: `<div class="banner warn">저장소의 프로젝트가 다른 탭에서 먼저 수정되었습니다(저장소 rev ${esc(S.conflict.actualRev != null ? S.conflict.actualRev : '?')}). 이 화면에서 저장하면 다른 탭의 변경을 덮어쓰게 되므로 <strong>저장이 차단</strong>되었습니다.</div>
      <p>새로 불러오기로 최신 내용을 확인한 뒤 다시 편집하세요. 비교 보기로 내 화면과 저장소의 차이를 확인할 수 있습니다.</p>`,
    buttons: [
      { label: '비교 보기', kind: 'btn-soft', id: 'conflictModalCompare', onClick: (close) => { close(); compareConflict(); } },
      { label: '새로 불러오기', kind: 'btn-primary', id: 'conflictModalReload', onClick: async (close) => { close(); await doConflictReload(); } }
    ]
  });
}

export async function doConflictReload() {
  try {
    await reloadProject();
    toast('저장소의 최신 내용을 불러왔습니다.');
    rerender();
  } catch (e) { modalAlert('불러오기 실패', e && e.message ? e.message : String(e)); }
}

export async function compareConflict() {
  if (!S.project) return;
  let fresh;
  try { fresh = ensurePdDefaults(await dbGetAllProjectData(S.project.id)); } catch (e) { modalAlert('비교 실패', e.message); return; }
  const local = S.pd;
  const keys = Array.from(new Set([...Object.keys(local), ...Object.keys(fresh)]));
  const diffs = [];
  for (const k of keys) {
    const a = JSON.stringify(local[k]);
    const b = JSON.stringify(fresh[k]);
    if (a !== b) diffs.push({ k, mine: a, stored: b });
  }
  const body = diffs.length
    ? diffs.slice(0, 12).map(d => `<div class="row-item"><div class="row-title">${esc(d.k)}</div>
        <div class="row-meta">내 화면(저장 안 됨): <span class="wrap-any">${esc(String(d.mine).slice(0, 220))}</span></div>
        <div class="row-meta">저장소(다른 탭): <span class="wrap-any">${esc(String(d.stored).slice(0, 220))}</span></div></div>`).join('')
    : '<div class="empty">내 화면과 저장소 내용이 같습니다.</div>';
  openModal({
    title: '내 화면 ↔ 저장소 비교',
    bodyHtml: `<div class="card-sub">저장소 rev ${esc(S.conflict ? S.conflict.actualRev : '?')} · 내 화면 rev ${esc(S.rev)}</div>${body}`,
    buttons: [
      { label: '닫기', kind: 'btn-soft' },
      { label: '새로 불러오기', kind: 'btn-primary', onClick: async (close) => { close(); await doConflictReload(); } }
    ]
  });
}

// ---------------------------------------------------------------------------
// 가져오기 지문(중복 방지)
// ---------------------------------------------------------------------------
export async function findDuplicateImport(type, fingerprint, excludeProjectId = null) {
  const projects = await dbGetAll('projects');
  for (const p of projects) {
    if (excludeProjectId && p.id === excludeProjectId) continue;
    const rows = await dbGetByProject('projectData', p.id);
    const imp = rows.find(r => r.key === 'imports');
    const list = imp && Array.isArray(imp.value) ? imp.value : [];
    const hit = list.find(x => x && x.type === type && x.fingerprint === fingerprint);
    if (hit) return { projectId: p.id, title: p.title, import: hit };
  }
  return null;
}

export function saveFailureBannerForTests() {
  const b = document.getElementById('saveErrorBanner');
  return b ? b.textContent : null;
}

export function resetDbConnection() { resetOpenState(); }
