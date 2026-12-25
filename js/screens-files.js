// RES-Q AI Hub Mobile · 파일 협업 (ZIP 등록 · SHA-256 · 비교 · 병합 미리보기 · 승인 · 롤백 스냅샷)
import {
  esc, fmtDateTime, fmtBytes, shortHash, uid, readFileBytes, downloadBytes,
  isTextPath, bytesToString, truncate
} from './core.js';
import { S, rerender, commit, savePdKeys, currentFileset, getFileRecord, navigate } from './state.js';
import { indexHash, readSetFromZip, diffSets, planStorage, makeFileDiffPreview, detectConflicts, setHash } from './files.js';
import { ZIP_LIMITS, writeZip } from './zip.js';
import { sha256Hex } from './sha256.js';
import { toast, openModal, modalAlert, confirmModal } from './ui.js';

const KIND_KO = { baseline: '기준본 ZIP', result: '결과 후보', merged: '병합본' };

function conflictBlocked() {
  if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다. 먼저 새로 불러오기 하세요.', 3000); return true; }
  return false;
}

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

function setTitle(fs) {
  if (!fs) return '파일 세트 없음';
  return `${KIND_KO[fs.kind] || fs.kind} · ${fs.version || fs.label || '버전 미지정'}`;
}

function resultSets() { return S.filesets.filter(f => f.kind === 'result'); }

// ---------------------------------------------------------------------------
export function renderFiles(view) {
  const active = currentFileset();
  const bl = S.pd.baseline || {};
  const results = resultSets();
  const activeFiles = active ? active.files : [];

  view.innerHTML = `<div id="banners"></div>
    <div class="banner info">ZIP은 기기 안에서만 해석합니다. <strong>같은 버전명이라도 SHA-256이 다르면 자동으로 덮어쓰지 않습니다.</strong> 첨부 HTML·JS는 실행하지 않고 텍스트로만 표시합니다.</div>

    <section class="card" id="activeSetCard">
      <div class="card-head"><h2>현재 파일 세트</h2><span class="chip ${active ? 'good' : 'warn'} right" id="activeSetKind">${esc(active ? (KIND_KO[active.kind] || active.kind) : '미등록')}</span></div>
      ${active ? `<dl class="kv">
          <dt>버전</dt><dd>${esc(active.version || '—')}</dd>
          <dt>출처</dt><dd class="filename">${esc(active.sourceName || '—')}${active.assignee ? ' · 담당 ' + esc(active.assignee) : ''}</dd>
          <dt>세트 해시</dt><dd><span class="hash" id="activeSetSha">${esc(active.setSha256 || '')}</span></dd>
          <dt>ZIP 해시</dt><dd><span class="hash">${esc(active.zipSha256 || '—')}</span></dd>
          <dt>파일</dt><dd>${active.files.length}개 (기기 보관 ${active.files.filter(f => f.stored).length} · 해시만 ${active.files.filter(f => !f.stored).length})</dd>
          <dt>생성</dt><dd>${esc(fmtDateTime(active.createdAt))}</dd>
        </dl>
        <div class="btn-row" style="margin-top:.5rem">
          <button type="button" class="btn btn-sm btn-soft" data-act="download-set" id="btnDownloadSet">현재 세트 ZIP 내려받기</button>
        </div>
        <div class="list" id="activeFileList" style="margin-top:.6rem">
          ${active.files.map(f => `<div class="row-item" data-file-row="${esc(f.path)}">
            <div class="row-top">
              <div class="grow">
                <div class="row-title filename">${esc(f.path)}</div>
                <div class="row-meta">${esc(fmtBytes(f.size))} · <span class="hash">${esc(shortHash(f.sha256, 16))}</span> · ${f.stored ? '<span class="chip good">기기 보관</span>' : '<span class="chip warn">해시만 · 재첨부 필요</span>'}</div>
              </div>
            </div>
            <div class="row-actions">
              <button type="button" class="btn btn-sm btn-soft" data-preview-path="${esc(f.path)}" data-preview-set="${esc(active.id)}" id="btnPreviewFile">미리보기</button>
            </div>
          </div>`).join('')}
        </div>
        ${active.files.some(f => !f.stored) ? `<div class="banner warn" style="margin-top:.6rem">대용량 파일은 기기에 보관하지 않고 SHA-256과 크기만 기록했습니다. 병합·복원·내려받기 때 해당 파일을 다시 첨부해야 합니다.</div>` : ''}`
      : `<div class="empty">기준본 파일 ZIP이 아직 등록되지 않았습니다.<br>기준본 해시: <span class="hash">${esc(bl.sha256 || '—')}</span></div>`}
    </section>

    <section class="card">
      <div class="card-head"><h2>ZIP 등록</h2></div>
      <p class="card-sub">기준본 ZIP 또는 담당자가 보낸 결과 ZIP을 등록합니다. ZIP 최대 128 MiB · 압축 해제 합계 150 MiB · 개별 파일 64 MiB까지 가능합니다.</p>
      <p class="card-sub">기기에 내용까지 보관하는 한도는 파일당 3 MiB, 세트당 12 MiB입니다. 나머지는 이름·크기·해시만 남으니 원본 ZIP을 꼭 보관하세요.</p>
      <p id="hubZipProgress" role="status" hidden></p>
      <div class="btn-row">
        <button type="button" class="btn btn-soft" data-act="register-baseline" id="btnRegisterBaseline">기준본 ZIP 등록</button>
        <button type="button" class="btn btn-primary grow" data-act="register-result" id="btnRegisterResult">결과 ZIP 등록</button>
      </div>
    </section>

    <section class="card" id="resultsCard">
      <div class="card-head"><h2>결과 후보</h2><span class="chip right" id="resultCount">${results.length}개</span></div>
      ${results.length ? `<div class="list">${results.map(r => {
        const diff = diffSets(activeFiles, r.files);
        const others = results.filter(x => x.id !== r.id);
        const conflicts = detectConflicts(activeFiles, [{ id: r.id, name: r.id, files: r.files }, ...others.map(o => ({ id: o.id, name: o.id, files: o.files }))]).filter(c => c.variants.some(v => v.names.includes(r.id)));
        return `<div class="row-item" data-result-card="${esc(r.id)}">
          <div class="row-top"><div class="grow">
            <div class="row-title">${esc(r.version || '버전 미지정')} <span class="chip accent">${esc(r.assignee || '수동')}</span></div>
            <div class="row-meta">${esc(fmtDateTime(r.createdAt))} · 파일 ${r.files.length}개 · ZIP <span class="hash">${esc(shortHash(r.zipSha256 || '', 16))}</span>${r.note ? ' · ' + esc(r.note) : ''}</div>
          </div></div>
          ${r.flags && r.flags.sameVersionDiffHash ? `<div class="banner bad" data-flag="same-version-diff-hash" style="margin:.45rem 0"><strong>⚠ 같은 버전명(${esc(r.version)}) · 다른 SHA-256</strong> — 자동 덮어쓰기 차단됨. 기준본은 유지되고 결과 후보로만 등록되었습니다.</div>` : ''}
          ${active ? `<div class="chips" style="margin-top:.35rem">
            <span class="chip accent">수정 ${diff.modified.length}</span>
            <span class="chip teal">추가 ${diff.added.length}</span>
            <span class="chip">결과에 없음 ${diff.deleted.length}(기본 유지)</span>
            <span class="chip">동일 ${diff.unchanged.length}</span>
          </div>` : '<div class="row-meta" style="margin-top:.35rem">비교할 기준 파일 세트가 없습니다 — 기준본 ZIP을 먼저 등록하세요.</div>'}
          ${conflicts.length ? `<div class="banner warn" style="margin:.45rem 0"><strong>⚠ 다른 결과와 같은 경로 충돌</strong> — 수동 검토 필요: ${esc(conflicts.map(c => c.path).join(', '))}</div>` : ''}
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-primary" data-act="merge-preview" data-id="${esc(r.id)}" id="btnMergePreview">병합 미리보기</button>
            <button type="button" class="btn btn-sm btn-soft" data-act="view-result-files" data-id="${esc(r.id)}">파일 보기</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="delete-result" data-id="${esc(r.id)}">삭제</button>
          </div>
        </div>`;
      }).join('')}</div>` : '<div class="empty" id="noResults">등록된 결과 ZIP이 없습니다.</div>'}
    </section>

    <section class="card" id="snapshotsCard">
      <div class="card-head"><h2>롤백 스냅샷</h2><span class="chip right">${S.snapshots.length}개</span></div>
      <p class="card-sub">병합 승인 때마다 이전 상태 스냅샷이 저장됩니다. 병합 전 상태로 되돌릴 수 있습니다.</p>
      ${S.snapshots.length ? `<div class="list">${S.snapshots.map(sn => {
        const before = S.filesets.find(f => f.id === sn.beforeSetId) || null;
        const after = S.filesets.find(f => f.id === sn.afterSetId) || null;
        const canRollback = (S.pd.activeSetId || null) !== (sn.beforeSetId || null);
        return `<div class="row-item" data-snapshot-id="${esc(sn.id)}">
          <div class="row-top"><div class="grow">
            <div class="row-title"><span class="chip ${sn.kind === 'rollback' ? 'warn' : 'accent'}">${sn.kind === 'rollback' ? '롤백' : '병합'}</span> ${esc(sn.label || '')}</div>
            <div class="row-meta">${esc(fmtDateTime(sn.at))} · 이전: ${esc(before ? setTitle(before) : '파일 세트 없음')} → 이후: ${esc(after ? setTitle(after) : '파일 세트 없음')}</div>
          </div></div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-soft" data-act="rollback" data-snap="${esc(sn.id)}" ${canRollback ? '' : 'disabled'} id="btnRollback">병합 전으로 롤백</button>
          </div>
        </div>`;
      }).join('')}</div>` : '<div class="empty" id="noSnapshots">스냅샷이 없습니다.</div>'}
    </section>

    <details class="card"><summary><b>모든 파일 세트 (${S.filesets.length})</b></summary>
      <div class="list" style="margin-top:.5rem">${S.filesets.map(fs => `<div class="row-item plain">
        <div class="row-title">${esc(setTitle(fs))} ${fs.id === S.pd.activeSetId ? '<span class="chip teal">현재</span>' : ''}</div>
        <div class="row-meta">파일 ${fs.files.length}개 · ${esc(fmtDateTime(fs.createdAt))} · <span class="hash">${esc(shortHash(fs.setSha256 || '', 16))}</span></div>
      </div>`).join('') || '<span class="row-meta">없음</span>'}</div>
    </details>`;

  wireFiles(view);
}

function wireFiles(view) {
  view.querySelector('#btnRegisterBaseline').addEventListener('click', () => pickFile('.zip,application/zip', registerBaselineFromFile));
  view.querySelector('#btnRegisterResult').addEventListener('click', () => pickFile('.zip,application/zip', registerResultFromFile));
  view.querySelectorAll('[data-preview-path]').forEach(b => b.addEventListener('click', () => openFilePreview(b.dataset.previewSet, b.dataset.previewPath)));
  view.querySelectorAll('[data-act="merge-preview"]').forEach(b => b.addEventListener('click', () => openMergePreview(b.dataset.id)));
  view.querySelectorAll('[data-act="view-result-files"]').forEach(b => b.addEventListener('click', () => openSetFilesModal(b.dataset.id)));
  view.querySelectorAll('[data-act="delete-result"]').forEach(b => b.addEventListener('click', () => askDeleteResult(b.dataset.id)));
  view.querySelectorAll('[data-act="rollback"]').forEach(b => b.addEventListener('click', () => openRollbackModal(b.dataset.snap)));
  const dl = view.querySelector('#btnDownloadSet');
  if (dl) dl.addEventListener('click', downloadActiveSet);
}

// ---------------------------------------------------------------------------
function openSetFilesModal(setId) {
  const fs = S.filesets.find(f => f.id === setId);
  if (!fs) return;
  openModal({
    title: setTitle(fs),
    bodyHtml: `<div class="card-sub">${esc(fmtDateTime(fs.createdAt))} · 파일 ${fs.files.length}개 · ZIP <span class="hash">${esc(fs.zipSha256 || '—')}</span></div>
      <div class="list">${fs.files.map(f => `<div class="row-item">
        <div class="row-title filename">${esc(f.path)}</div>
        <div class="row-meta">${esc(fmtBytes(f.size))} · <span class="hash">${esc(f.sha256)}</span> · ${f.stored ? '기기 보관' : '해시만'}</div>
        <div class="row-actions"><button type="button" class="btn btn-sm btn-soft" data-set-preview="${esc(f.path)}">미리보기</button></div>
      </div>`).join('')}</div>`,
    onMount: (body) => {
      body.querySelectorAll('[data-set-preview]').forEach(b => b.addEventListener('click', () => openFilePreview(setId, b.dataset.setPreview)));
    }
  });
}

async function openFilePreview(setId, path) {
  const fs = S.filesets.find(f => f.id === setId);
  const meta = fs && fs.files.find(f => f.path === path);
  let rec = null;
  try { rec = await getFileRecord(setId, path); } catch (e) { /* ignore */ }
  if (!rec || !rec.data || !rec.stored) {
    openModal({
      title: '파일 미리보기 — ' + path,
      bodyHtml: `<div class="banner warn">이 파일은 기기에 보관되지 않았습니다(대용량 또는 해시만 기록).<br>SHA-256: <span class="hash">${esc((meta && meta.sha256) || (rec && rec.sha256) || '—')}</span><br>원본 파일을 다시 첨부하면 비교·병합할 수 있습니다.</div>`,
      buttons: [{ label: '닫기', kind: 'btn-soft' }]
    });
    return;
  }
  const bytes = new Uint8Array(rec.data);
  const m = openModal({
    title: '파일 미리보기',
    bodyHtml: `<div class="row-meta" style="margin-bottom:.4rem">${esc(path)} · ${esc(fmtBytes(bytes.length))} · <span class="hash">${esc(shortHash(meta ? meta.sha256 : rec.sha256, 20))}</span></div>
      <div class="banner info" style="font-size:.8rem">첨부 파일은 실행하지 않고 <strong>이스케이프된 텍스트로만</strong> 표시합니다. &lt;script&gt; 등은 실행되지 않습니다.</div>
      <pre class="textbox" id="filePreviewText" style="max-height:55vh"></pre>`,
    buttons: [{ label: '닫기', kind: 'btn-soft' }]
  });
  const pre = m.body.querySelector('#filePreviewText');
  if (isTextPath(path)) {
    pre.textContent = truncate(bytesToString(bytes), 30000);
  } else {
    const hex = Array.from(bytes.slice(0, 64)).map(b => b.toString(16).padStart(2, '0')).join(' ');
    pre.textContent = '[바이너리 파일 — 텍스트 미리보기 없음]\n앞 64바이트(hex): ' + hex;
  }
}

// ---------------------------------------------------------------------------
let readingZip = false;
async function loadHubZip(file) {
  if (readingZip) throw new Error('먼저 선택한 ZIP을 확인 중입니다.');
  if (file.size > ZIP_LIMITS.maxInputBytes) throw new Error('ZIP이 128 MiB를 초과했습니다. 영상 등 큰 파일을 분리하세요.');
  const project = S.project;
  if (!project) throw new Error('프로젝트를 먼저 열어 주세요.');
  const status = document.getElementById('hubZipProgress');
  const buttons = [...document.querySelectorAll('#btnRegisterBaseline,#btnRegisterResult')].filter(b=>!b.disabled);
  readingZip = true;
  try {
    buttons.forEach(b=>b.disabled=true);
    if (status) { status.hidden=false; status.textContent='ZIP 해시 확인 중 · 화면을 열어 두세요.'; }
    const bytes = await readFileBytes(file);
    const set = await readSetFromZip(bytes,{compact:true,onProgress(n,total){
      if (status) status.textContent='파일 확인 중 '+n+' / '+total;
    }});
    if (S.project !== project || !status?.isConnected) throw new Error('화면이 바뀌어 등록을 중단했습니다. 파일을 다시 선택하세요.');
    return {...set, project};
  } finally {
    readingZip = false;
    buttons.forEach(b=>b.disabled=false);
    if (status) status.hidden=true;
  }
}
async function registerBaselineFromFile(file) {
  let set;
  try {
    set = await loadHubZip(file);
  } catch (e) {
    await modalAlert('ZIP 등록 차단', e && e.message ? e.message : String(e), { kind: 'bad' });
    return;
  }
  const bl = S.pd.baseline || {};
  const active = currentFileset();
  const declared = !!bl.sha256;
  const sameSha = set.zipSha256 === bl.sha256;
  const actualIndex = indexHash(set.files);
  const indexMismatch = !!bl.indexSha256 && bl.indexSha256 !== actualIndex;
  const needConfirm = (declared && !sameSha) || indexMismatch || !!active;
  const previewFiles = set.files.slice(0, 30).map(f => `<div class="row-meta filename">· ${esc(f.path)} <span class="hash">(${esc(shortHash(f.sha256, 12))}, ${esc(fmtBytes(f.size))})</span></div>`).join('');
  const body = `
    <div class="kv">
      <dt>파일</dt><dd class="filename">${esc(file.name)}</dd>
      <dt>ZIP SHA-256</dt><dd><span class="hash">${esc(set.zipSha256)}</span></dd>
      <dt>index.html SHA-256</dt><dd class="hash">${esc(actualIndex || '루트에 없음')}</dd>
      <dt>파일 수</dt><dd>${set.files.length}개${set.prefix ? ' · 접두사 ' + esc(set.prefix) + ' 제거' : ''}</dd>
    </div>
    ${indexMismatch ? '<div class="banner bad">기존 index.html 해시와 다릅니다. 교체 전에 원본을 확인하세요.</div>' : ''}
    ${declared && !sameSha ? `<div class="banner bad" id="baselineMismatchBanner"><strong>⚠ 기준 해시 불일치 — 자동 덮어쓰기 차단</strong><br>선언된 기준본(${esc(bl.version || '?')}): <span class="hash">${esc(shortHash(bl.sha256, 24))}</span><br>선택한 ZIP: <span class="hash">${esc(shortHash(set.zipSha256, 24))}</span><br>같은 버전명이라도 자동으로 교체하지 않습니다. 아래 <strong>기준본 교체 확인</strong> 절차(사유·재검증 근거·확인)로만 반영됩니다.</div>` : ''}
    ${active ? `<div class="banner warn">현재 파일 세트(${esc(setTitle(active))})가 있습니다. 새 기준본으로 교체하려면 사유와 재검증 근거 확인이 필요합니다.</div>` : ''}
    <div class="field"><label for="blVersion">기준본 버전명 *</label><input id="blVersion" type="text" value="${esc(bl.version && bl.version !== '미등록' ? bl.version : '')}" placeholder="예: v3.4.7 Alpha"></div>
    <div class="field"><label for="blBuild">빌드</label><input id="blBuild" type="text" value="${esc(bl.build || '')}" placeholder="예: 1225e"></div>
    ${needConfirm ? `
      <div class="field"><label for="blReason">교체 사유 *</label><textarea id="blReason" placeholder="예: 1225e 기준본 ZIP 등록"></textarea></div>
      <div class="field"><label for="blEvidence">재검증 근거 *</label><textarea id="blEvidence" placeholder="예: 기준본 ZIP 해시 대조 및 브라우저 재검증 로그 확인"></textarea></div>
      <label class="check-row"><input type="checkbox" id="blCheck"><span>변경 내역(위 해시·버전)과 재검증 근거를 확인했고 기준본 교체를 확정합니다.</span></label>` : ''}
    <details style="margin-top:.4rem"><summary>파일 목록 ${set.files.length}개</summary><div style="margin-top:.3rem">${previewFiles}${set.files.length > 30 ? '<div class="row-meta">… 외 ' + (set.files.length - 30) + '개</div>' : ''}</div></details>
    <div class="banner bad" id="blError" hidden></div>`;

  const m = openModal({
    title: needConfirm ? '기준본 교체 확인' : '기준본 ZIP 등록',
    bodyHtml: body,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: needConfirm ? '기준본 교체 확정' : '기준본 등록', kind: 'btn-primary', id: 'blConfirm', onClick: async (close, wrap) => {
        const errBox = wrap.querySelector('#blError');
        const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
        if (conflictBlocked()) { close(); return; }
        const version = wrap.querySelector('#blVersion').value.trim();
        const build = wrap.querySelector('#blBuild').value.trim();
        if (!version) return fail('기준본 버전명을 입력하세요.');
        let reason = '', evidence = '';
        if (needConfirm) {
          reason = wrap.querySelector('#blReason').value.trim();
          evidence = wrap.querySelector('#blEvidence').value.trim();
          const checked = wrap.querySelector('#blCheck').checked;
          if (!reason) return fail('교체 사유를 입력하세요.');
          if (!evidence) return fail('재검증 근거를 입력하세요.');
          if (!checked) return fail('확인 항목에 체크해야 확정할 수 있습니다.');
        }
        const stored = planStorage(set.files);
        const newSetId = uid('set');
        const setSha = await setHash(set.files);
        if (set.project !== S.project) return fail('프로젝트가 변경되었습니다. 다시 등록하세요.');
        const fileset = {
          id: newSetId, projectId: S.project.id, kind: 'baseline', version, build, label: '기준본 ' + version,
          sourceName: file.name, zipSha256: set.zipSha256, setSha256: setSha, createdAt: Date.now(),
          assignee: '', note: '', flags: {}, files: stored.map(f => ({ path: f.path, sha256: f.sha256, size: f.size, stored: f.stored }))
        };
        const fileRecords = stored.filter(f => f.stored).map(f => ({
          id: newSetId + '::' + f.path, projectId: S.project.id, setId: newSetId, path: f.path,
          sha256: f.sha256, size: f.size, stored: true, data: f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength)
        }));
        const oldBaseline = { ...bl };
        const newBaseline = {
          version, build, file: file.name, sha256: set.zipSha256,
          indexSha256: actualIndex, status: (sameSha && !indexMismatch && oldBaseline.status) || '기준본 등록됨',
          declaredFromJson: !!oldBaseline.declaredFromJson, registeredAt: Date.now()
        };
        const hist = needConfirm ? { id: uid('bh'), at: Date.now(), from: { version: oldBaseline.version || '', build: oldBaseline.build || '', sha256: oldBaseline.sha256 || '' }, to: { version, build, sha256: set.zipSha256 }, reason, evidence } : null;
        const history = hist ? [...(S.pd.baselineHistory || []), hist] : (S.pd.baselineHistory || []);
        S.pd.baseline = newBaseline;
        S.pd.baselineHistory = history;
        S.pd.activeSetId = newSetId;
        const ok = await commit(`기준본 ZIP ${needConfirm ? '교체' : '등록'}: ${version} · ${file.name}`, ['files', 'filesets', 'projectData'], (ctx) => {
          for (const rec of fileRecords) ctx.put('files', rec);
          ctx.put('filesets', fileset);
          ctx.putPd('activeSetId', newSetId);
          ctx.putPd('baseline', newBaseline);
          ctx.putPd('baselineHistory', history);
        });
        close();
        if (ok) {
          S.filesets.unshift(fileset);
          S.filesIndex.push(...fileRecords.map(r => ({ id: r.id, setId: r.setId, path: r.path, sha256: r.sha256, size: r.size, stored: r.stored })));
          toast(needConfirm ? '기준본을 교체했습니다.' : '기준본 ZIP을 등록했습니다.');
        }
        rerender();
      } }
    ]
  });
  void m;
}

// ---------------------------------------------------------------------------
async function registerResultFromFile(file) {
  let set;
  try {
    set = await loadHubZip(file);
  } catch (e) {
    await modalAlert('결과 ZIP 등록 차단', e && e.message ? e.message : String(e), { kind: 'bad' });
    return;
  }
  const dup = resultSets().find(r => r.zipSha256 === set.zipSha256);
  if (dup) { await modalAlert('이미 등록된 결과 ZIP입니다', `같은 ZIP(SHA-256 ${shortHash(set.zipSha256, 20)})이 이미 결과 후보로 등록되어 있습니다.`, { kind: 'warn' }); return; }
  const bl = S.pd.baseline || {};
  const active = currentFileset();
  const activeFiles = active ? active.files : [];
  const diff = diffSets(activeFiles, set.files);
  const assigneeOpts = (S.pd.assignees || []).map(a => `<option value="${esc(a.name)}"></option>`).join('');
  const body = `
    <div class="kv">
      <dt>파일</dt><dd class="filename">${esc(file.name)}</dd>
      <dt>ZIP SHA-256</dt><dd><span class="hash">${esc(set.zipSha256)}</span></dd>
      <dt>파일 수</dt><dd>${set.files.length}개${set.prefix ? ' · 접두사 ' + esc(set.prefix) + ' 제거' : ''}</dd>
    </div>
    ${active ? `<div class="chips" style="margin:.5rem 0"><span class="chip accent">수정 ${diff.modified.length}</span><span class="chip teal">추가 ${diff.added.length}</span><span class="chip">결과에 없음 ${diff.deleted.length}(기본 유지)</span><span class="chip">동일 ${diff.unchanged.length}</span></div>` : '<div class="banner warn" style="margin-top:.5rem">기준 파일 세트가 없어 비교표시가 없습니다. 결과는 후보로만 저장됩니다.</div>'}
    <div class="field"><label for="rsVersion">버전명 *</label><input id="rsVersion" type="text" value="${esc(bl.version || '')}" placeholder="예: v3.4.7 Alpha"></div>
    <div class="field"><label for="rsTask">연결할 작업 · 선택 시 담당자 자동 적용</label>
    <select id="rsTask"><option value="">연결 없이 등록</option>${S.prompts.filter(p=>p.taskKey).map(p=>`<option value="${esc(p.taskKey)}">${esc(p.assignee)} · ${esc((p.request||'').slice(0,35))} · ${esc(p.taskKey.slice(-6))}</option>`).join('')}</select></div>
    <div class="field"><label for="rsAssignee">담당/출처</label><input id="rsAssignee" type="text" list="rsAssigneeList" value="${esc((S.pd.assignees && S.pd.assignees[0] && S.pd.assignees[0].name) || '수동')}" placeholder="예: Muse"><datalist id="rsAssigneeList">${assigneeOpts}</datalist></div>
    <div class="field"><label for="rsNote">메모 (선택)</label><input id="rsNote" type="text" placeholder="예: 카메라 화면 수정본" maxlength="200"></div>
    <div class="banner bad" id="rsError" hidden></div>`;

  const m = openModal({
    title: '결과 ZIP 등록',
    onMount:(wrap)=>{
      const sel=wrap.querySelector('#rsTask'), assignee=wrap.querySelector('#rsAssignee');
      const initial=assignee.value;
      sel.onchange=()=>{const job=S.prompts.find(p=>p.taskKey&&p.taskKey===sel.value);assignee.value=job?job.assignee:initial;assignee.disabled=!!job;};
    },
    bodyHtml: body,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '결과 후보로 등록', kind: 'btn-primary', id: 'rsConfirm', onClick: async (close, wrap) => {
        const errBox = wrap.querySelector('#rsError');
        const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
        if (conflictBlocked()) { close(); return; }
        const key=wrap.querySelector('#rsTask').value;
        const job=key && S.prompts.find(p=>p.taskKey===key);
        if(key&&!job)return fail('작업을 다시 선택하세요.');
        if(job && job.baselineKey!==(active?.setSha256||bl.sha256||''))return fail('작업 생성 후 기준이 달라졌습니다. 원래 기준을 확인하고 별도 후보로 등록하세요.');
        const version = wrap.querySelector('#rsVersion').value.trim();
        const assignee = wrap.querySelector('#rsAssignee').value.trim() || '수동';
        const note = wrap.querySelector('#rsNote').value.trim();
        if (!version) return fail('버전명을 입력하세요.');
        const sameVersionDiffHash = (version === bl.version) && !!bl.sha256 && set.zipSha256 !== bl.sha256;
        const stored = planStorage(set.files);
        const newSetId = uid('set');
        const setSha = await setHash(set.files);
        if (set.project !== S.project) return fail('프로젝트가 변경되었습니다. 다시 등록하세요.');
        const fileset = {
          id: newSetId, projectId: S.project.id, kind: 'result', version, build: '', label: `${version} · ${assignee}`,
          sourceName: file.name, zipSha256: set.zipSha256, setSha256: setSha, createdAt: Date.now(),
          assignee, note, taskKey:key, baseSetId: active ? active.id : null,
          flags: { sameVersionDiffHash }, files: stored.map(f => ({ path: f.path, sha256: f.sha256, size: f.size, stored: f.stored }))
        };
        const fileRecords = stored.filter(f => f.stored).map(f => ({
          id: newSetId + '::' + f.path, projectId: S.project.id, setId: newSetId, path: f.path,
          sha256: f.sha256, size: f.size, stored: true, data: f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength)
        }));
        const ok = await commit(`결과 ZIP 등록: ${version} · ${assignee} · ${file.name}${sameVersionDiffHash ? ' (같은 버전명·다른 해시 → 자동 덮어쓰기 차단)' : ''}`, ['files', 'filesets','prompts'], (ctx) => {
          if(job)ctx.put('prompts',{...job,phase:'검토 중'});
          for (const rec of fileRecords) ctx.put('files', rec);
          ctx.put('filesets', fileset);
        });
        close();
        if (ok) {
          if(job)job.phase='검토 중';
          S.filesets.unshift(fileset);
          S.filesIndex.push(...fileRecords.map(r => ({ id: r.id, setId: r.setId, path: r.path, sha256: r.sha256, size: r.size, stored: r.stored })));
          if (sameVersionDiffHash) toast('같은 버전명·다른 SHA-256 — 자동 덮어쓰기 차단. 결과 후보로만 등록했습니다.', 3600);
          else toast('결과 후보로 등록했습니다. 기준본은 그대로 유지됩니다.');
        }
        rerender();
      } }
    ]
  });
  void m;
}

function askDeleteResult(id) {
  const fs = S.filesets.find(f => f.id === id);
  if (!fs) return;
  confirmModal({
    title: '결과 후보 삭제',
    bodyHtml: `<div class="banner warn">결과 후보 <strong>${esc(setTitle(fs))}</strong>와 저장된 파일 바이트가 삭제됩니다. 기준본은 영향을 받지 않습니다.</div>`,
    confirmLabel: '삭제', kind: 'btn-danger', requireCheck: '이 결과 후보를 삭제하면 되돌릴 수 없음을 확인했습니다',
    onConfirm: async (close) => {
      if (conflictBlocked()) { close(); return; }
      S.filesets = S.filesets.filter(f => f.id !== id);
      S.filesIndex = S.filesIndex.filter(f => f.setId !== id);
      await commit('결과 후보 삭제: ' + setTitle(fs), ['files', 'filesets'], (ctx) => {
        ctx.del('filesets', id);
        for (const f of fs.files) ctx.del('files', id + '::' + f.path);
      });
      close();
      toast('결과 후보를 삭제했습니다.');
      rerender();
    }
  });
}

// ---------------------------------------------------------------------------
async function openMergePreview(resultId) {
  const resultFs = S.filesets.find(f => f.id === resultId);
  if (!resultFs) return;
  if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다. 먼저 새로 불러오기 하세요.'); return; }
  const active = currentFileset();
  const baseFiles = active ? active.files : [];
  const diff = diffSets(baseFiles, resultFs.files);
  const others = resultSets().filter(r => r.id !== resultId);
  const allConflicts = detectConflicts(baseFiles, [{ id: resultId, name: resultId, files: resultFs.files }, ...others.map(o => ({ id: o.id, name: o.id, files: o.files }))]);
  const conflicts = allConflicts.filter(c => c.variants.some(v => v.names.includes(resultId)));
  const conflictPaths = conflicts.map(c => c.path);

  // 미리보기 본문(텍스트 diff)
  const items = [...diff.modified.map(m => ({ ...m, kind: '수정' })), ...diff.added.map(a => ({ ...a, kind: '추가', baseFile: null }))];
  const previews = [];
  for (const it of items.slice(0, 8)) {
    const baseRec = active ? await getFileRecord(active.id, it.path) : null;
    const resRec = await getFileRecord(resultFs.id, it.path);
    const baseBytes = baseRec && baseRec.data ? new Uint8Array(baseRec.data) : null;
    const resBytes = resRec && resRec.data ? new Uint8Array(resRec.data) : null;
    previews.push({ path: it.path, kind: it.kind, oldSha: it.baseFile ? it.baseFile.sha256 : null, newSha: it.newFile.sha256, size: it.newFile.size, conflict: conflictPaths.includes(it.path), diff: makeFileDiffPreview(it.path, baseBytes, resBytes) });
  }

  const previewHtml = previews.map(pv => {
    let d = '';
    if (pv.diff.type === 'text') {
      const lines = pv.diff.lines.slice(0, 80).map(op => `<span class="diff-line ${op.t === '+' ? 'diff-add' : op.t === '-' ? 'diff-del' : op.t === '…' ? 'diff-skip' : ''}">${esc(op.t + ' ' + op.s)}</span>`).join('');
      d = `<div class="row-meta">+${pv.diff.added != null ? pv.diff.added : '?'}줄 / -${pv.diff.removed != null ? pv.diff.removed : '?'}줄${pv.diff.tooBig ? ' (파일이 커서 요약만)' : ''}</div><pre class="textbox" style="max-height:14rem">${lines}</pre>`;
    } else if (pv.diff.type === 'binary') d = '<div class="row-meta">바이너리 파일 — 내용 대신 해시·크기 비교</div>';
    else if (pv.diff.type === 'toolarge') d = '<div class="row-meta">텍스트가 커서 diff 미리보기 생략 — 해시·크기 비교</div>';
    else d = '<div class="row-meta">파일 바이트 미보관 — 해시 비교만 (재첨부 필요)</div>';
    return `<div class="row-item" style="margin-bottom:.5rem" data-diff-path="${esc(pv.path)}">
      <div class="row-title filename">${esc(pv.kind)} · ${esc(pv.path)} ${pv.conflict ? '<span class="chip bad">충돌 경로</span>' : ''}</div>
      <div class="row-meta">${pv.oldSha ? esc(shortHash(pv.oldSha, 12)) + ' → ' : '신규 · '}${esc(shortHash(pv.newSha, 12))} · ${esc(fmtBytes(pv.size))}</div>
      ${d}
    </div>`;
  }).join('');

  const deletedHtml = diff.deleted.length ? `<div class="row-item"><div class="row-title">결과 ZIP에 없는 파일 ${diff.deleted.length}개 — 기본적으로 기존 파일을 유지합니다.</div>
    <div class="row-meta">삭제하려면 아래에서 직접 선택하세요(수동 검토).</div>
    ${diff.deleted.map(d => `<label class="check-row"><input type="checkbox" data-delete-ack="${esc(d.path)}"><span class="filename">${esc(d.path)} <small>삭제 반영</small></span></label>`).join('')}</div>` : '';
  const defaultLabel = `${(S.pd.baseline && S.pd.baseline.version) || 'merged'}+병합${resultSets().length}`;

  const body = `
    <div class="card-sub">결과: <b>${esc(resultFs.version)}</b> (${esc(resultFs.assignee || '수동')}) · 기준 세트: ${esc(active ? setTitle(active) : '없음')}</div>
    <div class="chips" style="margin-bottom:.5rem">
      <span class="chip accent">수정 ${diff.modified.length}</span><span class="chip teal">추가 ${diff.added.length}</span>
      <span class="chip">결과에 없음 ${diff.deleted.length}</span><span class="chip">동일 ${diff.unchanged.length}</span>
    </div>
    ${conflicts.length ? `<div class="banner warn" data-conflict-banner><strong>⚠ 동일 경로 충돌 — 수동 검토 필요</strong><br>${esc(conflictPaths.join(', '))}<br><label class="check-row" style="margin-top:.3rem"><input type="checkbox" id="mergeConflictAck"><span>충돌 경로를 이 결과로 교체하는 것에 동의합니다(미체크 시 기준 파일 유지).</span></label></div>` : ''}
    ${!active ? '<div class="banner warn">기준 파일 세트가 없습니다. 결과 파일만으로 병합본을 만듭니다.</div>' : ''}
    ${previews.length ? previewHtml + (items.length > 8 ? `<div class="row-meta">… 외 ${items.length - 8}개 파일 변경(해시 비교는 병합에 반영됨)</div>` : '') : '<div class="empty">기준 세트와 내용이 같은 파일만 있어 변경 사항이 없습니다.</div>'}
    ${deletedHtml}
    <div class="field" style="margin-top:.6rem"><label for="mergeLabel">새 병합본 버전명 *</label><input id="mergeLabel" type="text" value="${esc(defaultLabel)}"></div>
    <label class="check-row"><input type="checkbox" id="mergeApprove"><span>변경 내역과 삭제 항목을 수동 검토했고, 이 병합을 승인합니다. (병합본은 별도로 저장되며 원본은 스냅샷으로 보존됩니다)</span></label>
    <div class="banner bad" id="mergeError" hidden></div>`;

  const m = openModal({
    title: '병합 미리보기 — ' + setTitle(resultFs),
    bodyHtml: body,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '병합 승인 · 별도 저장', kind: 'btn-primary', id: 'mergeConfirm', onClick: async (close, wrap) => {
        const errBox = wrap.querySelector('#mergeError');
        const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
        if (conflictBlocked()) { close(); return; }
        if (!wrap.querySelector('#mergeApprove').checked) return fail('병합 승인 확인에 체크해야 진행할 수 있습니다.');
        const label = wrap.querySelector('#mergeLabel').value.trim();
        if (!label) return fail('새 병합본 버전명을 입력하세요.');
        const conflictAck = conflicts.length ? wrap.querySelector('#mergeConflictAck').checked : true;
        const deleteAcks = new Set(Array.from(wrap.querySelectorAll('[data-delete-ack]:checked')).map(el => el.dataset.deleteAck));
        await performMerge(resultFs, active, baseFiles, conflictPaths, conflictAck, deleteAcks, label, close);
      } }
    ],
    onMount: (b, wrap) => {
      const ok = wrap.querySelector('#mergeConfirm');
      const cb = wrap.querySelector('#mergeApprove');
      const sync = () => { ok.disabled = !cb.checked; };
      cb.addEventListener('change', sync); sync();
    }
  });
  void m;
}

async function performMerge(resultFs, active, baseFiles, conflictPaths, conflictAck, deleteAcks, label, close) {
  const conflictSet = new Set(conflictPaths);
  const resMap = new Map(resultFs.files.map(f => [f.path, f]));
  const baseMap = new Map(baseFiles.map(f => [f.path, f]));
  const paths = [];
  const seen = new Set();
  for (const f of resultFs.files) { if (!seen.has(f.path)) { seen.add(f.path); paths.push(f.path); } }
  for (const f of baseFiles) { if (!seen.has(f.path)) { seen.add(f.path); paths.push(f.path); } }

  const newSetId = uid('set');
  const mergedMeta = [];
  const newFileRecords = [];
  for (const path of paths) {
    if (deleteAcks.has(path)) continue; // 수동 확인된 삭제만 반영
    const rf = resMap.get(path), bf = baseMap.get(path);
    let chosen = null, sourceSetId = null;
    if (rf && bf) {
      if (rf.sha256 === bf.sha256) { chosen = bf; sourceSetId = active.id; }
      else if (conflictSet.has(path) && !conflictAck) { chosen = bf; sourceSetId = active.id; }
      else { chosen = rf; sourceSetId = resultFs.id; }
    } else if (rf) {
      if (conflictSet.has(path) && !conflictAck) continue; // 충돌 경로(추가 포함) — 동의 전에는 반영하지 않음
      chosen = rf; sourceSetId = resultFs.id;
    }
    else { chosen = bf; sourceSetId = active.id; }
    const meta = { path, sha256: chosen.sha256, size: chosen.size, stored: false };
    let rec = null;
    try { rec = await getFileRecord(sourceSetId, path); } catch (e) { rec = null; }
    if (rec && rec.data && rec.stored !== false) {
      meta.stored = true;
      newFileRecords.push({
        id: newSetId + '::' + path, projectId: S.project.id, setId: newSetId, path,
        sha256: chosen.sha256, size: chosen.size, stored: true, data: rec.data.slice(0)
      });
    }
    mergedMeta.push(meta);
  }
  const setSha = await setHash(mergedMeta);
  const mergedFs = {
    id: newSetId, projectId: S.project.id, kind: 'merged', version: label, build: '', label,
    sourceName: '병합', baseSetId: active ? active.id : null, resultSetId: resultFs.id,
    zipSha256: null, setSha256: setSha, createdAt: Date.now(), assignee: resultFs.assignee || '', note: resultFs.note || '',
    flags: { deleted: Array.from(deleteAcks), conflictsAcked: conflictPaths.length ? conflictAck : false },
    files: mergedMeta
  };
  const snapshot = {
    id: uid('snap'), projectId: S.project.id, kind: 'merge', at: Date.now(),
    label: '병합 전 스냅샷 — ' + (resultFs.label || resultFs.version || resultFs.sourceName),
    beforeSetId: active ? active.id : null, afterSetId: newSetId,
    beforeVersion: active ? (active.version || '') : '', afterVersion: label,
    resultId: resultFs.id, deleted: Array.from(deleteAcks)
  };
  S.pd.activeSetId = newSetId;
  const ok = await commit(`병합 승인·별도 저장: ${label} (수정 ${mergedMeta.length}개 파일)`, ['files', 'filesets', 'snapshots', 'projectData'], (ctx) => {
    for (const rec of newFileRecords) ctx.put('files', rec);
    ctx.put('filesets', mergedFs);
    ctx.put('snapshots', snapshot);
    ctx.putPd('activeSetId', newSetId);
  });
  close();
  if (ok) {
    S.filesets.unshift(mergedFs);
    S.filesIndex.push(...newFileRecords.map(r => ({ id: r.id, setId: r.setId, path: r.path, sha256: r.sha256, size: r.size, stored: r.stored })));
    S.snapshots.unshift(snapshot);
    toast('병합본을 별도 저장했습니다. [롤백 스냅샷]에서 병합 전으로 되돌릴 수 있습니다.', 3600);
  }
  rerender();
}

// ---------------------------------------------------------------------------
function openRollbackModal(snapshotId) {
  const snap = S.snapshots.find(s => s.id === snapshotId);
  if (!snap) return;
  const before = S.filesets.find(f => f.id === snap.beforeSetId) || null;
  const after = S.filesets.find(f => f.id === snap.afterSetId) || null;
  if ((S.pd.activeSetId || null) === (snap.beforeSetId || null)) { toast('이미 스냅샷 이전 상태입니다.'); return; }
  const body = `
    <div class="banner warn">현재 파일 세트를 스냅샷 이전 상태로 되돌립니다. 지금 상태도 롤백 스냅샷으로 새로 저장됩니다.</div>
    <dl class="kv">
      <dt>롤백 대상</dt><dd>${esc(snap.label || '')} (${esc(fmtDateTime(snap.at))})</dd>
      <dt>현재</dt><dd>${esc(setTitle(currentFileset()))}</dd>
      <dt>되돌릴 세트</dt><dd>${esc(before ? setTitle(before) : '파일 세트 없음(해시만)')}</dd>
    </dl>
    <label class="check-row"><input type="checkbox" id="rollbackCheck"><span>변경 내역을 확인했고 이 스냅샷으로 롤백합니다.</span></label>
    <div class="banner bad" id="rollbackError" hidden></div>`;
  const m = openModal({
    title: '롤백 확인',
    bodyHtml: body,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '롤백 실행', kind: 'btn-danger', id: 'rollbackConfirm', onClick: async (close, wrap) => {
        if (conflictBlocked()) { close(); return; }
        const errBox = wrap.querySelector('#rollbackError');
        if (!wrap.querySelector('#rollbackCheck').checked) { errBox.textContent = '확인 항목에 체크해야 롤백할 수 있습니다.'; errBox.hidden = false; return; }
        const currentId = S.pd.activeSetId || null;
        const newSnap = {
          id: uid('snap'), projectId: S.project.id, kind: 'rollback', at: Date.now(),
          label: '롤백 — ' + (snap.label || '') + (after ? '' : ''),
          beforeSetId: currentId, afterSetId: snap.beforeSetId || null,
          beforeVersion: currentFileset() ? (currentFileset().version || '') : '',
          afterVersion: before ? (before.version || '') : '', relatedSnapshotId: snap.id
        };
        S.pd.activeSetId = snap.beforeSetId || null;
        const ok = await commit('롤백: ' + (snap.label || '') + ' 시점으로 되돌림', ['snapshots', 'projectData'], (ctx) => {
          ctx.put('snapshots', newSnap);
          ctx.putPd('activeSetId', snap.beforeSetId || null);
        });
        close();
        if (ok) { S.snapshots.unshift(newSnap); toast('롤백했습니다.'); }
        rerender();
      } }
    ],
    onMount: (b, wrap) => {
      const ok = wrap.querySelector('#rollbackConfirm');
      const cb = wrap.querySelector('#rollbackCheck');
      const sync = () => { ok.disabled = !cb.checked; };
      cb.addEventListener('change', sync); sync();
    }
  });
  void m;
}

// ---------------------------------------------------------------------------
async function downloadActiveSet() {
  const fs = currentFileset();
  if (!fs) { toast('내려받을 파일 세트가 없습니다.'); return; }
  const entries = [];
  const missing = [];
  for (const f of fs.files) {
    const rec = await getFileRecord(fs.id, f.path);
    if (rec && rec.data && rec.stored !== false) entries.push({ name: f.path, data: new Uint8Array(rec.data) });
    else missing.push(f);
  }
  if (missing.length) {
    confirmModal({
      title: '일부 파일 미보관',
      bodyHtml: `<div class="banner warn">기기에 보관되지 않은 파일 ${missing.length}개는 내려받는 ZIP에서 빠집니다. 해당 파일은 원본을 다시 첨부해야 합니다.<br>${esc(missing.map(m => m.path).join(', ').slice(0, 400))}</div>`,
      confirmLabel: '보관된 파일만 내려받기', kind: 'btn-primary',
      onConfirm: async (close) => { close(); await finishDownload(fs, entries); }
    });
    return;
  }
  await finishDownload(fs, entries);
}

async function finishDownload(fs, entries) {
  if (!entries.length) { toast('내려받을 파일이 없습니다(모두 미보관).'); return; }
  try {
    const zip = await writeZip(entries);
    downloadBytes(zip, `${S.project.title}_${fs.version || fs.label || '파일세트'}.zip`, 'application/zip');
    toast('ZIP을 내려받았습니다.');
  } catch (e) { await modalAlert('ZIP 생성 실패', e.message); }
}
