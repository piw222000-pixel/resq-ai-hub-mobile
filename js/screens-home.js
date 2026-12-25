// RES-Q AI Hub Mobile · 시작 화면 · 새 프로젝트 · 가져오기
import {
  esc, fmtDateTime, shortHash, readFileText, $, $$, downloadBytes
} from './core.js';
import {
  S, loadProjects, openProject, navigate, rerender, findDuplicateImport, reloadProject
} from './state.js';
import {
  importSummaryProject, validateSummaryJson, looksLikeSummaryJson, looksLikeChatGptJson,
  createBlankProject
} from './projects.js';
import { looksLikeBackupObject, restoreBackupFromFile } from './backup.js';
import { sha256Hex } from './sha256.js';
import { toast, openModal, modalAlert, modalError, confirmModal } from './ui.js';

function pickFile(accept, handler) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = accept;
  inp.hidden = true;
  inp.setAttribute('data-testid', 'dynamic-file-input');
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const file = inp.files && inp.files[0];
    inp.remove();
    if (!file) return;
    try { await handler(file); }
    catch (e) { console.error(e); await modalError('처리할 수 없습니다', e); }
  });
  inp.click();
}

export function openExistingProject(id) {
  return openProject(id).then((p) => {
    navigate('#/p/' + id + '/overview');
    return p;
  });
}

function duplicateModal(dup, what) {
  openModal({
    title: '중복 가져오기 차단',
    bodyHtml: `<div class="banner warn"><strong>이미 가져온 ${esc(what)}입니다.</strong><br>기존 프로젝트: ${esc(dup.title)} (${esc(fmtDateTime(dup.import.at))})</div>
      <p>같은 자료를 두 번 가져와 프로젝트를 중복 생성하지 않도록 막았습니다.</p>`,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '기존 프로젝트 열기', kind: 'btn-primary', id: 'btnOpenExisting', onClick: async (close) => { close(); await openExistingProject(dup.projectId); } }
    ]
  });
}

export async function handleProjectJsonImport(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('프로젝트 요약 JSON은 5MB 이하만 지원합니다.');
  const text = await readFileText(file);
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error('JSON을 해석할 수 없습니다: ' + e.message); }
  if (looksLikeBackupObject(obj)) {
    const { restoreBackupObject } = await import('./backup.js');
    const res = await restoreBackupObject(obj, null);
    if (res.duplicate) { duplicateModal(res.duplicate, '백업'); return; }
    await loadProjects();
    await openProject(res.projectId);
    navigate('#/p/' + res.projectId + '/overview');
    toast('백업 복원 완료');
    return;
  }
  if (looksLikeChatGptJson(obj)) {
    await modalAlert('ChatGPT 대화 파일입니다', '대화 내보내기는 프로젝트의 [대화] 화면에서 가져옵니다. 먼저 프로젝트를 연 뒤 [대화] 탭에서 이 파일을 선택하세요.', { kind: 'info' });
    return;
  }
  const err = validateSummaryJson(obj);
  if (err) throw new Error(err);
  const fingerprint = await sha256Hex(text);
  const dup = await findDuplicateImport('project-json', fingerprint);
  if (dup) { duplicateModal(dup, '프로젝트 요약(01_RESQ_project.json)'); return; }
  const { project } = await importSummaryProject(text, file.name, fingerprint);
  await loadProjects();
  await openProject(project.id);
  navigate('#/p/' + project.id + '/overview');
  toast('프로젝트를 가져왔습니다: ' + project.title);
}

async function handleBackupFile(file) {
  const res = await restoreBackupFromFile(file);
  if (res.duplicate) { duplicateModal(res.duplicate, '백업'); return; }
  await loadProjects();
  await openProject(res.projectId);
  navigate('#/p/' + res.projectId + '/overview');
  const s = res.summary;
  toast(`백업 복원 완료: 대화 ${s.conversations} · 파일 ${s.restoredFiles}개 복원${s.missingFiles ? ' · 미보관 ' + s.missingFiles + '개' : ''}`, 3600);
}

// ---------------------------------------------------------------------------
export async function renderHome(view) {
  try { await loadProjects(); } catch (e) { console.error(e); }
  const projects = S.projects || [];
  const lastId = S.lastProjectId || (projects[0] && projects[0].id);
  const last = projects.find(p => p.id === lastId) || projects[0];
  const lastPdRows = last ? await (async () => {
    try {
      const { dbGetByProject } = await import('./db.js');
      const rows = await dbGetByProject('projectData', last.id);
      const bl = rows.find(r => r.key === 'baseline');
      return bl ? bl.value : null;
    } catch (e) { return null; }
  })() : null;

  view.innerHTML = `<div id="banners"></div>
    <div class="hero">
      <div class="kicker">RES-Q AI HUB · MOBILE 2차</div>
      <h1>개발 작업실</h1>
      <p>프로젝트 요약·작업 요청·대화·결과 ZIP을 이 기기에서만 관리합니다. 담당 추천과 작업 추적은 오프라인에서도 가능합니다.</p>
      <div class="hero-chips">
        <span class="hero-chip">오프라인 지원</span>
        <span class="hero-chip">기기 로컬 저장</span>
        <span class="hero-chip">수동 전달 기본</span>
      </div>
    </div>
    <div class="big-actions">
      <button type="button" class="big-btn primary" data-act="home-continue" id="btnContinue">
        <span class="big-ico" aria-hidden="true">▶</span>
        <span>이어서 작업<span class="big-sub">${last ? esc(last.title) + ' · ' + esc((lastPdRows && lastPdRows.version) || '기준본 미등록') : '최근 프로젝트가 없습니다 — 먼저 가져오거나 새로 만드세요'}</span></span>
      </button>
      <button type="button" class="big-btn accent" data-act="home-new" id="btnNewProject">
        <span class="big-ico" aria-hidden="true">＋</span>
        <span>새 프로젝트<span class="big-sub">빈 프로젝트를 만들고 기준본을 등록합니다</span></span>
      </button>
      <button type="button" class="big-btn accent" data-act="home-import" id="btnImport">
        <span class="big-ico" aria-hidden="true">⇩</span>
        <span>가져오기<span class="big-sub">프로젝트 요약 JSON · 백업 ZIP/JSON · ChatGPT 대화</span></span>
      </button>
    </div>
    <section class="card" style="margin-top:.9rem">
      <div class="card-head"><h2>프로젝트 목록</h2><span class="chip right" id="projectCount">${projects.length}개</span></div>
      ${projects.length ? `<div class="list" id="projectList">
        ${projects.map(p => `<div class="row-item" data-project-id="${esc(p.id)}">
          <div class="row-top">
            <div class="grow">
              <div class="row-title">${esc(p.title)}</div>
              <div class="row-meta">수정 ${esc(fmtDateTime(p.updatedAt))} · rev ${esc(p.rev)}</div>
            </div>
            ${p.id === lastId ? '<span class="chip teal">최근</span>' : ''}
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-primary" data-act="open-project" data-id="${esc(p.id)}">열기</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="delete-project-home" data-id="${esc(p.id)}">삭제</button>
          </div>
        </div>`).join('')}
      </div>` : `<div class="empty" id="noProjects">아직 프로젝트가 없습니다.<br>가져오기로 <b>01_RESQ_project.json</b>을 불러오거나 새 프로젝트로 시작하세요.</div>`}
    </section>
    <p class="foot-note">모든 자료는 이 브라우저(IndexedDB)에만 저장됩니다 · GitHub 조회는 직접 선택할 때만 · 앱 버전 1.1.0</p>`;

  $('#btnContinue', view).addEventListener('click', async () => {
    if (!last) { toast('최근 프로젝트가 없습니다. 새 프로젝트 또는 가져오기로 시작하세요.'); return; }
    await openExistingProject(last.id);
  });
  $('#btnNewProject', view).addEventListener('click', () => navigate('#/new'));
  $('#btnImport', view).addEventListener('click', () => navigate('#/import'));
  $$('[data-act="open-project"]', view).forEach(b => b.addEventListener('click', () => openExistingProject(b.dataset.id)));
  $$('[data-act="delete-project-home"]', view).forEach(b => b.addEventListener('click', () => askDeleteProject(b.dataset.id)));
  document.getElementById('brandTitle').textContent = 'RES-Q AI Hub';
  document.getElementById('brandSub').textContent = '모바일 작업실';
}

export function askDeleteProject(id) {
  const p = (S.projects || []).find(x => x.id === id);
  if (!p) return;
  confirmModal({
    title: '프로젝트 삭제',
    bodyHtml: `<div class="banner warn"><strong>${esc(p.title)}</strong> 프로젝트와 저장된 대화·파일·스냅샷이 이 기기에서 모두 삭제됩니다. 되돌릴 수 없습니다.</div><p>필요하면 먼저 [더보기]에서 백업하세요.</p>`,
    confirmLabel: '삭제', kind: 'btn-danger', requireCheck: '삭제하면 되돌릴 수 없음을 확인했습니다',
    onConfirm: async (close) => {
      const { deleteProject } = await import('./db.js');
      await deleteProject(id);
      close();
      if (S.project && S.project.id === id) { const { closeProject } = await import('./state.js'); closeProject(); }
      await loadProjects();
      toast('프로젝트를 삭제했습니다.');
      if (S.route.name === 'home') rerender();
      else navigate('#/home');
    }
  });
}

// ---------------------------------------------------------------------------
export function renderNew(view) {
  view.innerHTML = `<div id="banners"></div>
    <div class="card">
      <div class="card-head"><h2>새 프로젝트</h2><span class="chip accent right">빈 프로젝트</span></div>
      <p class="card-sub">이름과 기준본 정보를 입력하세요. 기준본 ZIP은 만든 뒤 [파일] 화면에서 등록합니다.</p>
      <div class="field"><label for="newTitle">프로젝트 이름 *</label><input id="newTitle" type="text" autocomplete="off" placeholder="예: KCG RES-Q MED" maxlength="120"></div>
      <div class="field"><label for="newVersion">기준본 버전 (선택)</label><input id="newVersion" type="text" autocomplete="off" placeholder="예: v3.4.7 Alpha"></div>
      <div class="field"><label for="newBuild">빌드 (선택)</label><input id="newBuild" type="text" autocomplete="off" placeholder="예: 1225e"></div>
      <div class="banner bad" id="newError" hidden></div>
      <div class="btn-row">
        <button type="button" class="btn btn-soft" id="btnNewCancel">취소</button>
        <button type="button" class="btn btn-primary grow" id="btnNewCreate">프로젝트 만들기</button>
      </div>
    </div>`;
  $('#btnNewCancel', view).addEventListener('click', () => navigate('#/home'));
  $('#btnNewCreate', view).addEventListener('click', async () => {
    const errBox = $('#newError', view);
    errBox.hidden = true;
    try {
      const { project } = await createBlankProject({
        title: $('#newTitle', view).value, version: $('#newVersion', view).value, build: $('#newBuild', view).value
      });
      await loadProjects();
      await openProject(project.id);
      navigate('#/p/' + project.id + '/overview');
      toast('새 프로젝트를 만들었습니다.');
    } catch (e) {
      errBox.textContent = e && e.message ? e.message : String(e);
      errBox.hidden = false;
    }
  });
  setTimeout(() => { const el = $('#newTitle', view); if (el) el.focus(); }, 50);
}

// ---------------------------------------------------------------------------
export function renderImport(view) {
  view.innerHTML = `<div id="banners"></div>
    <div class="card">
      <div class="card-head"><h2>가져오기</h2><span class="chip right">기기 내 읽기 전용</span></div>
      <p class="card-sub">파일은 이 기기에서만 읽습니다. 서버 전송·계정 로그인·자동 수집·동기화는 없습니다.</p>
      <div class="list">
        <button type="button" class="row-item" style="text-align:left" data-act="import-summary-json" id="btnImportSummary">
          <div class="row-title">① RES-Q 프로젝트 요약 JSON</div>
          <div class="row-meta">요약 JSON으로 프로젝트를 만든 다음 [파일]에서 같은 기준본 ZIP을 등록하세요. 대화는 자동 동기화되지 않습니다.</div>
        </button>
        <button type="button" class="row-item" style="text-align:left" data-act="import-backup-file" id="btnImportBackup">
          <div class="row-title">② 백업 ZIP / 기록 JSON 복원</div>
          <div class="row-meta">이 앱에서 내보낸 파일 포함 ZIP 백업 또는 JSON 기록을 새 프로젝트로 복원합니다.</div>
        </button>
        <button type="button" class="row-item" style="text-align:left" data-act="import-chat-file" id="btnImportChat">
          <div class="row-title">③ ChatGPT 대화 (conversations.json · TXT)</div>
          <div class="row-meta">프로젝트의 [대화] 화면에서 제목·기간 선택, 민감정보 제외, 미리보기 후 가져옵니다.</div>
        </button>
      </div>
    </div>
    <div class="card">
      <h3>가져오기 원칙</h3>
      <ul style="margin:.3rem 0 0; padding-left:1.2rem; font-size:.88rem; color:var(--ink-2)">
        <li>같은 파일·백업은 지문(SHA-256)으로 중복 가져오기를 차단합니다.</li>
        <li>ChatGPT 대화는 파일 선택 방식만 지원하며 계정 로그인 정보·쿠키를 요구하지 않습니다.</li>
        <li>민감정보(이메일·전화번호·주민등록번호·API 키 패턴)는 자동 탐지 후 제외할 수 있습니다.</li>
        <li>모르는 형식은 원본을 그대로 보관하고 사유를 표시합니다.</li>
      </ul>
    </div>
    <button type="button" class="btn btn-ghost btn-block" data-act="home-back">← 시작 화면으로</button>`;

  $('#btnImportSummary', view).addEventListener('click', () => pickFile('.json,application/json', handleProjectJsonImport));
  $('#btnImportBackup', view).addEventListener('click', () => pickFile('.zip,.json,application/zip,application/json', handleBackupFile));
  $('#btnImportChat', view).addEventListener('click', async () => {
    let pid = S.lastProjectId;
    if (!pid) {
      try { await loadProjects(); } catch (e) { /* ignore */ }
      pid = S.projects[0] ? S.projects[0].id : null;
    }
    if (!pid) { await modalAlert('프로젝트가 필요합니다', 'ChatGPT 대화는 프로젝트에 저장됩니다. 먼저 프로젝트를 가져오거나 새로 만드세요.', { kind: 'info' }); return; }
    if (S.project && S.project.id !== pid) await openProject(pid);
    const mod = await import('./screens-conv.js');
    await openProject(pid);
    navigate('#/p/' + pid + '/conv');
    setTimeout(() => mod.startChatImport(), 60);
  });
  $('[data-act="home-back"]', view).addEventListener('click', () => navigate('#/home'));
}
