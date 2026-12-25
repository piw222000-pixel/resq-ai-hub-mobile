// RES-Q AI Hub Mobile · 더보기 (백업·내보내기·복원 · 프로젝트 전환 · 설정 · 기록)
import {
  esc, fmtDateTime, fmtBytes, uid, shortHash, downloadBytes, readFileBytes, readFileText, APP_VERSION, SW_CACHE
} from './core.js';
import { S, loadProjects, openProject, navigate, rerender, commit, closeProject, findDuplicateImport } from './state.js';
import { exportRecordJson, exportBackupZip, restoreBackupFromFile, looksLikeBackupObject } from './backup.js';
import { THEMES, applyTheme, getTheme } from './theme.js';
import { toast, openModal, modalAlert, confirmModal } from './ui.js';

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
    catch (e) { console.error(e); await modalAlert('처리할 수 없습니다', e && e.message ? e.message : String(e)); }
  });
  inp.click();
}

export async function renderMore(view) {
  try { await loadProjects(); } catch (e) { console.error(e); }
  const p = S.project;
  const bl = S.pd.baseline || {};
  const notStored = S.filesets.flatMap(fs => (fs.files || []).filter(f => !f.stored).map(f => ({ ...f, setId: fs.id })));
  const theme = document.documentElement.dataset.theme || getTheme();
  let storageText = '확인 중…';
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      storageText = `${fmtBytes(est.usage || 0)} 사용 / ${fmtBytes(est.quota || 0)} 한도`;
    } else storageText = '이 브라우저는 저장소 사용량 조회를 지원하지 않습니다.';
  } catch (e) { storageText = '조회 불가'; }
  let cacheNames = [];
  try { if (globalThis.caches) cacheNames = (await caches.keys()).filter(n => n.startsWith('resq-app-')); } catch (e) { /* ignore */ }
  const swActive = !!(navigator.serviceWorker && navigator.serviceWorker.controller);

  view.innerHTML = `<div id="banners"></div>
    <section class="card">
      <div class="card-head"><h2>프로젝트 정보</h2><span class="chip right">rev ${esc(S.rev)}</span></div>
      <dl class="kv">
        <dt>이름</dt><dd>${esc(p.title)}</dd>
        <dt>ID</dt><dd class="hash">${esc(p.id)}</dd>
        <dt>기준본</dt><dd>${esc(bl.version || '미등록')}${bl.build ? ' (' + esc(bl.build) + ')' : ''}</dd>
        <dt>생성</dt><dd>${esc(fmtDateTime(p.createdAt))}</dd>
        <dt>수정</dt><dd id="projectUpdatedAt">${esc(fmtDateTime(p.updatedAt))}</dd>
      </dl>
    </section>

    <section class="card" id="backupCard">
      <div class="card-head"><h2>백업 · 내보내기</h2></div>
      <p class="card-sub">브라우저 데이터 삭제·저장공간 부족에 대비하세요. <strong>API 키는 저장·백업에 포함되지 않습니다</strong>(이 앱은 API 키를 받지 않습니다).</p>
      ${notStored.length ? `<div class="banner warn">대용량으로 기기에 보관하지 않은 파일 ${notStored.length}개 — 백업에는 해시와 “재첨부 필요” 안내만 포함됩니다.<br><small>${esc(notStored.slice(0, 6).map(f => f.path).join(', '))}${notStored.length > 6 ? ' 외' : ''}</small></div>` : ''}
      <div class="list">
        <button type="button" class="btn btn-soft btn-block" data-act="export-json" id="btnExportJson">기록 JSON 내보내기 (파일 바이트 제외 · 해시 포함)</button>
        <button type="button" class="btn btn-primary btn-block" data-act="export-zip" id="btnExportZip">파일 포함 ZIP 백업 내려받기</button>
        <button type="button" class="btn btn-soft btn-block" data-act="restore-backup" id="btnRestoreBackup">백업 복원 (ZIP · JSON → 새 프로젝트)</button>
      </div>
    </section>

    <section class="card" id="switchCard">
      <div class="card-head"><h2>프로젝트 전환</h2><span class="chip right">${S.projects.length}개</span></div>
      <p class="card-sub">프로젝트마다 기록·파일이 완전히 분리되어 있습니다(서로 섞이지 않음).</p>
      <div class="list">
        ${S.projects.map(x => `<div class="row-item row-top">
          <div class="grow"><div class="row-title">${esc(x.title)} ${x.id === p.id ? '<span class="chip teal">현재</span>' : ''}</div><div class="row-meta">수정 ${esc(fmtDateTime(x.updatedAt))} · rev ${esc(x.rev)}</div></div>
          ${x.id === p.id ? '' : `<button type="button" class="btn btn-sm btn-soft" data-switch-project="${esc(x.id)}">전환</button>`}
        </div>`).join('')}
      </div>
      <div class="btn-row" style="margin-top:.5rem">
        <button type="button" class="btn btn-sm btn-soft" data-act="goto-home" id="btnGoHome">시작 화면으로</button>
      </div>
    </section>

    <section class="card" id="settingsCard">
      <div class="card-head"><h2>설정</h2></div>
      <h3>화면 테마</h3>
      <div class="chips" style="margin-bottom:.6rem">
        ${THEMES.map(t => `<button type="button" class="tab-btn ${theme === t.id ? 'active' : ''}" data-theme-set="${t.id}" aria-pressed="${theme === t.id}">${t.icon} ${t.ko}</button>`).join('')}
      </div>
      <dl class="kv">
        <dt>앱 버전</dt><dd>${esc(APP_VERSION)} (모바일 1차)</dd>
        <dt>오프라인 캐시</dt><dd id="swState">${swActive ? '준비됨 (서비스워커 활성)' : '미활성 — 최초 로드 후 등록됩니다'} · ${esc(cacheNames.join(', ') || SW_CACHE)}</dd>
        <dt>저장소</dt><dd id="storageUsage">${esc(storageText)}</dd>
        <dt>자료 분리</dt><dd>앱 코드는 캐시 저장소, 프로젝트 자료는 IndexedDB에 분리 저장</dd>
      </dl>
      <p class="card-sub" style="margin-top:.5rem"><strong>홈 화면에 추가</strong>: iPhone Safari 공유(⬆) → “홈 화면에 추가”. 이후 오프라인에서도 열립니다.</p>
    </section>

    <details class="card" id="portCard"><summary><b>PC 기능 이식 현황 · 비활성 항목</b></summary>
      <div class="list" style="margin-top:.5rem">
        <div class="row-item"><div class="row-title">이식됨 (브라우저 로컬)</div><div class="row-meta">프로젝트 요약 가져오기·편집, 담당별 지시문 생성·복사·파일 저장, ZIP 읽기/쓰기·SHA-256·경로/폭탄 차단, 결과 비교·충돌 경고·병합 미리보기·승인·별도 저장·롤백 스냅샷, 프로젝트별 IndexedDB 저장·두 탭 충돌 차단, JSON/ZIP 백업·복원, 01 요약·ChatGPT 대화 가져오기.</div></div>
        <div class="row-item"><div class="row-title">비활성 — AI 자동 호출 (OpenAI/Gemini/Claude API)</div><div class="row-meta">사유: GitHub 공개 조회만 지원합니다. AI 호출과 키 저장은 꺼져 있습니다. 대체: 담당별 요청문을 복사해 수동 전달하고 결과 ZIP을 등록하세요.</div></div>
        <div class="row-item"><div class="row-title">비활성 — 서버(Node vm) JS 문법 검사</div><div class="row-meta">사유: PC의 server.cjs가 Node vm으로 하던 문법 검사는 브라우저에 같은 기능이 없어 제공하지 않습니다. 대체: 병합 전 해시·텍스트 diff로 변경을 검토하고, 문법·기능·의학 검증은 별도로 진행하세요.</div></div>
        <div class="row-item"><div class="row-title">제거 — Start.cmd · 127.0.0.1 서버 · Node 22 요구</div><div class="row-meta">정적 HTTPS 호스팅만으로 동작하는 PWA로 대체했습니다(127.0.0.1 서버나 검은 창 불필요).</div></div>
        <div class="row-item"><div class="row-title">제거 — API 키 설정 화면</div><div class="row-meta">이 앱은 API 키를 입력받거나 저장하지 않으며 백업에도 포함되지 않습니다.</div></div>
      </div>
    </details>

    <details class="card" id="logCard"><summary><b>활동 기록 (${S.logs.length}건)</b></summary>
      <div class="list" style="margin-top:.5rem">
        ${S.logs.slice(0, 30).map(l => `<div class="row-meta" data-log-id="${esc(l.id)}">${esc(fmtDateTime(l.at))} · ${esc(l.text)}</div>`).join('') || '<span class="row-meta">기록 없음</span>'}
      </div>
    </details>

    <section class="card">
      <div class="card-head"><h2>프로젝트 삭제</h2></div>
      <p class="card-sub">이 프로젝트와 대화·파일·스냅샷을 이 기기에서 삭제합니다. 되돌릴 수 없습니다.</p>
      <button type="button" class="btn btn-danger btn-block" data-act="delete-current" id="btnDeleteProject">현재 프로젝트 삭제</button>
    </section>`;

  // 이벤트
  view.querySelector('#btnExportJson').addEventListener('click', async () => {
    try { const r = await exportRecordJson(); if (r) toast('기록 JSON을 내보냈습니다: ' + r.name, 3200); }
    catch (e) { await modalAlert('내보내기 실패', e.message); }
  });
  view.querySelector('#btnExportZip').addEventListener('click', async () => {
    try {
      const r = await exportBackupZip();
      if (!r) return;
      if (r.missing.length) await modalAlert('ZIP 백업 내려받기 완료', `파일 포함 ZIP 백업을 내려받았습니다(${fmtBytes(r.size)}).\n기기 미보관 파일 ${r.missing.length}개는 해시와 재첨부 안내만 포함됩니다.`, { kind: 'info' });
      else toast('ZIP 백업을 내려받았습니다(' + fmtBytes(r.size) + ').', 3000);
    } catch (e) { await modalAlert('ZIP 백업 실패', e.message); }
  });
  view.querySelector('#btnRestoreBackup').addEventListener('click', () => pickFile('.zip,.json,application/zip,application/json', restoreBackupFile));

  view.querySelectorAll('[data-switch-project]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.switchProject;
    await openProject(id);
    navigate('#/p/' + id + '/overview');
  }));
  view.querySelector('[data-act="goto-home"]').addEventListener('click', () => { closeProject(); navigate('#/home'); });

  view.querySelectorAll('[data-theme-set]').forEach(b => b.addEventListener('click', () => {
    applyTheme(b.dataset.themeSet);
    rerender();
  }));

  view.querySelector('#btnDeleteProject').addEventListener('click', () => {
    confirmModal({
      title: '현재 프로젝트 삭제',
      bodyHtml: `<div class="banner warn"><strong>${esc(p.title)}</strong>과 저장된 대화·파일·스냅샷·기록이 이 기기에서 모두 삭제됩니다.</div>`,
      confirmLabel: '삭제', kind: 'btn-danger', requireCheck: '되돌릴 수 없음을 확인했습니다',
      onConfirm: async (close) => {
        const { deleteProject } = await import('./db.js');
        await deleteProject(p.id);
        close();
        closeProject();
        await loadProjects();
        toast('프로젝트를 삭제했습니다.');
        navigate('#/home');
      }
    });
  });
}

async function restoreBackupFile(file) {
  const res = await restoreBackupFromFile(file);
  if (res.duplicate) {
    openModal({
      title: '중복 백업 복원 차단',
      bodyHtml: `<div class="banner warn">이미 복원한 백업입니다.<br>기존 프로젝트: ${esc(res.duplicate.title)} (${esc(fmtDateTime(res.duplicate.import.at))})</div>`,
      buttons: [
        { label: '취소', kind: 'btn-soft' },
        { label: '기존 프로젝트 열기', kind: 'btn-primary', onClick: async (close) => { close(); await openProject(res.duplicate.projectId); navigate('#/p/' + res.duplicate.projectId + '/overview'); } }
      ]
    });
    return;
  }
  await loadProjects();
  await openProject(res.projectId);
  navigate('#/p/' + res.projectId + '/overview');
  const s = res.summary;
  toast(`백업 복원 완료: 대화 ${s.conversations} · 파일 ${s.restoredFiles}개 복원${s.missingFiles ? ' · 미보관 ' + s.missingFiles + '개' : ''}`, 3800);
}
