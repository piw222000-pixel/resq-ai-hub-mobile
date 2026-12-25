// RES-Q AI Hub Mobile · 개요 화면 (기준본 · 결정 · 미해결 결함 · 다음 작업 · 담당자)
import { esc, fmtDateTime, shortHash, uid, copyText, $, $$ } from './core.js';
import { S, navigate, rerender, savePdKeys, commit, currentFileset } from './state.js';
import { toast, openModal, modalAlert } from './ui.js';

export const LABELS = {
  decision: { ko: '결정', cls: 'good' },
  proposal: { ko: '제안', cls: 'accent' },
  unverified: { ko: '미검증', cls: 'warn' },
  done: { ko: '완료', cls: 'teal' }
};

function conflictBlocked() {
  if (S.conflict) {
    toast('다른 탭에서 변경되어 덮어쓰기가 차단되었습니다. 먼저 새로 불러오기 하세요.', 3000);
    return true;
  }
  return false;
}

function baselineSetLabel() {
  const fs = currentFileset();
  if (!fs) return null;
  const kindKo = { baseline: '기준본 ZIP', result: '결과 후보', merged: '병합본' }[fs.kind] || fs.kind;
  return `${kindKo} · 파일 ${fs.files.length}개 · 세트 해시 ${shortHash(fs.setSha256 || '', 14)}`;
}

export function renderOverview(view) {
  const pd = S.pd;
  const bl = pd.baseline || {};
  const info = pd.info || {};
  const openCount = (pd.openIssues || []).filter(o => !o.resolved).length;
  const pendingTasks = (pd.nextTasks || []).filter(t => !t.done).length;
  const convCount = S.conversations.length;
  const activeFs = currentFileset();

  const issues = pd.openIssues || [];
  const unresolved = issues.filter(o => !o.resolved);
  const resolved = issues.filter(o => o.resolved);
  const tasks = pd.nextTasks || [];

  view.innerHTML = `<div id="banners"></div>
    <div class="hero">
      <div class="kicker">${esc((bl.version || '기준본 미등록') + (bl.build ? ' · BUILD ' + bl.build : ''))}</div>
      <div class="row-top">
        <h1 class="grow" id="projectTitle" style="margin:0">${esc(S.project.title)}</h1>
        <button type="button" class="btn btn-sm btn-soft" data-act="edit-title" id="btnEditTitle">✏ 이름</button>
      </div>
      <p>${esc(info.isSummary ? '가져온 프로젝트 요약' : (info.source || '직접 만든 프로젝트'))}${info.asOf ? ' · 기준일 ' + esc(info.asOf) : ''}</p>
      <div class="hero-chips">
        <span class="hero-chip">미해결 결함 ${openCount}</span>
        <span class="hero-chip">다음 작업 ${pendingTasks}</span>
        <span class="hero-chip">대화 ${convCount}</span>
        <span class="hero-chip">파일 세트 ${S.filesets.length}</span>
      </div>
    </div>

    ${info.isSummary ? `<div class="banner info" id="summaryBadge">
      <strong>ⓘ 선별 요약입니다</strong> — 전체 대화가 아니며, <strong>이 채팅과 자동 동기화되지 않습니다.</strong>
      ${info.source ? `<br><small>${esc(info.source)}</small>` : ''}
    </div>` : ''}

    <section class="card" id="baselineCard">
      <div class="card-head"><h2>기준본</h2>
        <span class="chip ${bl.sha256 ? 'good' : 'warn'} right" id="baselineStatus">${esc(bl.sha256 ? '기준 해시 있음' : '해시 없음')}</span>
      </div>
      <dl class="kv">
        <dt>버전</dt><dd id="baselineVersion">${esc(bl.version || '미등록')}${bl.build ? ' (' + esc(bl.build) + ')' : ''}</dd>
        <dt>파일</dt><dd class="filename">${esc(bl.file || '—')}</dd>
        <dt>SHA-256</dt><dd><span class="hash" id="baselineHash">${esc(bl.sha256 || '—')}</span></dd>
        ${bl.indexSha256 ? `<dt>index 해시</dt><dd><span class="hash">${esc(bl.indexSha256)}</span></dd>` : ''}
        <dt>상태</dt><dd>${bl.status ? `<span class="chip warn">${esc(bl.status)}</span>` : '—'}</dd>
        <dt>현재 파일 세트</dt><dd id="activeSetText">${activeFs ? esc(baselineSetLabel()) : '파일 ZIP 미등록(해시만 기록)'}</dd>
      </dl>
      <div class="btn-row" style="margin-top:.6rem">
        <button type="button" class="btn btn-sm btn-soft" data-act="copy-baseline-hash" id="btnCopyHash">해시 복사</button>
        <button type="button" class="btn btn-sm btn-soft" data-act="replace-baseline" id="btnReplaceBaseline">기준본 교체</button>
        <button type="button" class="btn btn-sm btn-ghost" data-act="goto-files">파일·ZIP →</button>
      </div>
      ${(pd.baselineHistory || []).length ? `<details style="margin-top:.5rem"><summary>기준본 변경 이력 ${pd.baselineHistory.length}건</summary>${pd.baselineHistory.slice().reverse().map(h => `<div class="row-item" style="margin-top:.4rem"><div class="row-meta">${esc(fmtDateTime(h.at))}</div><div class="row-title">${esc(h.from.version)} → ${esc(h.to.version)}</div><div class="row-meta">사유: ${esc(h.reason)}</div><div class="row-meta">재검증 근거: ${esc(h.evidence)}</div></div>`).join('')}</details>` : ''}
    </section>

    <section class="card" id="tasksCard">
      <div class="card-head"><h2>다음 작업</h2><span class="chip right" id="taskCount">${pendingTasks}개 남음</span></div>
      <p class="card-sub">내용을 고치면 즉시 자동저장됩니다(저장 트랜잭션 완료 확인 후 “저장 완료”).</p>
      <div class="list" id="taskList">
        ${tasks.length ? tasks.map(t => `<div class="row-item ${t.done ? 'plain' : ''}" data-task-row="${esc(t.id)}">
          <div class="row-top">
            <input type="checkbox" data-task-toggle="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="완료 표시">
            <div class="grow">
              <input type="text" class="task-input" data-task-input="${esc(t.id)}" value="${esc(t.text)}" aria-label="다음 작업 내용" style="min-height:44px; ${t.done ? 'text-decoration:line-through; opacity:.65;' : ''}">
              <div class="row-meta">${t.done ? '완료 ' + esc(fmtDateTime(t.doneAt)) : '대기'}</div>
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-danger" data-task-del="${esc(t.id)}">삭제</button>
          </div>
        </div>`).join('') : '<div class="empty">다음 작업이 없습니다. 아래에서 추가하세요.</div>'}
      </div>
      <div class="btn-row" style="margin-top:.6rem">
        <input type="text" id="newTaskInput" placeholder="새 다음 작업" aria-label="새 다음 작업" style="flex:1 1 12rem">
        <button type="button" class="btn btn-primary" data-act="add-task" id="btnAddTask">＋ 추가</button>
      </div>
    </section>

    <section class="card" id="issuesCard">
      <div class="card-head"><h2>미해결 결함</h2><span class="chip warn right" id="issueCount">${unresolved.length}건</span></div>
      <p class="card-sub">해결 처리는 재검증 근거를 확인한 뒤 사용자가 확정해야 반영됩니다.</p>
      <div class="list" id="issueList">
        ${unresolved.length ? unresolved.map(o => `<div class="row-item" data-issue-id="${esc(o.id)}">
          <div class="row-top">
            <div class="grow">
              <div class="row-title"><span class="chip bad">${esc(o.id)}</span> <span class="chip warn">${esc(o.status)}</span> <span class="chip">${esc((LABELS[o.label] || LABELS.unverified).ko)}</span></div>
              <div class="row-meta" style="margin-top:.3rem">${esc(o.note)}</div>
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-primary" data-act="resolve-issue" data-id="${esc(o.id)}" id="btnResolve-${esc(o.id)}">해결 처리</button>
          </div>
        </div>`).join('') : '<div class="empty">미해결 결함이 없습니다.</div>'}
      </div>
      ${resolved.length ? `<details style="margin-top:.5rem"><summary>해결 확정 ${resolved.length}건</summary>${resolved.map(o => `<div class="row-item" style="margin-top:.4rem">
        <div class="row-title"><span class="chip">${esc(o.id)}</span> <span class="chip good">${esc(o.status)}</span></div>
        <div class="row-meta">${esc(o.note)}</div>
        <div class="row-meta">재검증 근거: ${esc(o.evidence || '')} · ${esc(fmtDateTime(o.resolvedAt))}</div>
      </div>`).join('')}</details>` : ''}
    </section>

    <section class="card" id="itemsCard">
      <div class="card-head"><h2>결정 · 제안 · 미검증 · 완료</h2><span class="chip right">${(pd.items || []).length}건</span></div>
      <div class="chips" style="margin-bottom:.5rem">
        ${Object.entries(LABELS).map(([k, v]) => `<span class="chip ${v.cls}">${v.ko}</span>`).join('')}
      </div>
      <div class="list" id="itemList">
        ${(pd.items || []).length ? pd.items.map(it => `<div class="row-item" data-item-id="${esc(it.id)}">
          <div class="row-top">
            <select data-item-label="${esc(it.id)}" aria-label="구분" style="flex:0 0 auto; width:auto; min-height:44px">
              ${Object.entries(LABELS).map(([k, v]) => `<option value="${k}" ${it.label === k ? 'selected' : ''}>${v.ko}</option>`).join('')}
            </select>
            <div class="grow"><div class="row-title" style="font-weight:600">${esc(it.text)}</div>
            ${it.source ? `<div class="row-meta">출처: ${esc(it.source)}</div>` : ''}</div>
          </div>
          <div class="row-actions"><button type="button" class="btn btn-sm btn-danger" data-item-del="${esc(it.id)}">삭제</button></div>
        </div>`).join('') : '<div class="empty">항목이 없습니다.</div>'}
      </div>
      <div class="btn-row" style="margin-top:.6rem">
        <select id="newItemLabel" aria-label="새 항목 구분" style="flex:0 0 auto; width:auto"><option value="decision">결정</option><option value="proposal">제안</option><option value="unverified">미검증</option><option value="done">완료</option></select>
        <input type="text" id="newItemText" placeholder="새 항목" aria-label="새 항목 내용" style="flex:1 1 10rem">
        <button type="button" class="btn btn-primary" data-act="add-item" id="btnAddItem">＋ 추가</button>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>프로젝트 목표</h2></div>
      ${(pd.goals || []).length ? `<ul style="margin:.2rem 0 0; padding-left:1.2rem">${pd.goals.map((g, i) => `<li>${esc(g)} <button type="button" class="btn btn-xs btn-ghost btn-sm" data-goal-del="${i}" aria-label="목표 삭제">✕</button></li>`).join('')}</ul>` : '<div class="empty">등록된 목표가 없습니다.</div>'}
    </section>

    <section class="card">
      <div class="card-head"><h2>담당자</h2><span class="chip right">${(pd.assignees || []).length}명</span></div>
      <div class="list">
        ${(pd.assignees || []).map(a => `<div class="row-item plain row-top">
          <span class="brand-mark" aria-hidden="true">${esc((a.name || '?').slice(0, 1))}</span>
          <div class="grow"><div class="row-title">${esc(a.name)} ${a.builtin ? '' : '<span class="chip accent">사용자 추가</span>'}</div><div class="row-meta">${esc(a.scope || '')}</div></div>
        </div>`).join('')}
      </div>
    </section>

    <details class="card"><summary><b>최근 활동 기록</b></summary>
      <div class="list" style="margin-top:.5rem">${(S.logs || []).slice(0, 10).map(l => `<div class="row-meta">${esc(fmtDateTime(l.at))} · ${esc(l.text)}</div>`).join('') || '<span class="row-meta">기록 없음</span>'}</div>
    </details>`;

  wireOverview(view);
}

function wireOverview(view) {
  const pd = S.pd;
  const bl = pd.baseline || {};

  // 이름 편집
  $('[data-act="edit-title"]', view).addEventListener('click', () => {
    const m = openModal({
      title: '프로젝트 이름 변경',
      bodyHtml: `<div class="field"><label for="editTitleInput">프로젝트 이름</label><input id="editTitleInput" type="text" value="${esc(S.project.title)}" maxlength="120"></div>`,
      buttons: [
        { label: '취소', kind: 'btn-soft' },
        { label: '저장', kind: 'btn-primary', id: 'btnSaveTitle', onClick: async (close) => {
          if (conflictBlocked()) { close(); return; }
          const val = m.body.querySelector('#editTitleInput').value.trim();
          if (!val) { toast('이름을 입력하세요.'); return; }
          const oldTitle = S.project.title;
          const ok = await commit('프로젝트 이름 변경', [], (ctx) => { ctx.project.title = val; });
          if (ok) { S.project.title = val; close(); toast('이름을 바꿨습니다.'); rerender(); }
          else { S.project.title = oldTitle; }
        } }
      ]
    });
  });

  // 해시 복사
  $('[data-act="copy-baseline-hash"]', view).addEventListener('click', async () => {
    if (!bl.sha256) { toast('복사할 기준 해시가 없습니다.'); return; }
    const r = await copyText(bl.sha256);
    toast(r.ok ? '기준 해시를 복사했습니다.' : '복사에 실패했습니다. 해시를 길게 눌러 선택하세요.');
  });

  // 기준본 교체 (변경 내역 + 재검증 근거 확인 모달 필수)
  $('[data-act="replace-baseline"]', view).addEventListener('click', () => {
    const body = `
      <div class="banner warn">기준본을 바꾸면 변경 내역과 재검증 근거를 확인한 뒤 사용자가 확정해야 반영됩니다. 자동으로 덮어쓰지 않습니다.</div>
      <div class="row-item"><div class="row-meta">변경 전</div><div class="row-title">${esc(bl.version || '미등록')}${bl.build ? ' (' + esc(bl.build) + ')' : ''}</div><div class="hash">${esc(bl.sha256 || '—')}</div></div>
      <div class="field" style="margin-top:.6rem"><label for="rbVersion">새 버전명</label><input id="rbVersion" type="text" value="${esc(bl.version || '')}"></div>
      <div class="field"><label for="rbBuild">새 빌드</label><input id="rbBuild" type="text" value="${esc(bl.build || '')}"></div>
      <div class="field"><label for="rbSha">새 기준 SHA-256</label><input id="rbSha" type="text" value="${esc(bl.sha256 || '')}" placeholder="64자리 SHA-256"></div>
      <div class="field"><label for="rbReason">변경 사유 *</label><textarea id="rbReason" placeholder="예: 1225e 기준본으로 교체"></textarea></div>
      <div class="field"><label for="rbEvidence">재검증 근거 *</label><textarea id="rbEvidence" placeholder="예: 1225e 브라우저 검증 로그·화면 캡처 확인"></textarea></div>
      <label class="check-row"><input type="checkbox" id="rbCheck"><span>변경 내역과 재검증 근거를 확인했으며 기준본 교체를 확정합니다.</span></label>
      <div class="banner bad" id="rbError" hidden></div>`;
    const m = openModal({
      title: '기준본 교체 확인',
      bodyHtml: body,
      buttons: [
        { label: '취소', kind: 'btn-soft' },
        { label: '기준본 교체 확정', kind: 'btn-primary', id: 'rbConfirm', onClick: async (close, wrap) => {
          const errBox = wrap.querySelector('#rbError');
          const version = wrap.querySelector('#rbVersion').value.trim();
          const build = wrap.querySelector('#rbBuild').value.trim();
          const sha = wrap.querySelector('#rbSha').value.trim();
          const reason = wrap.querySelector('#rbReason').value.trim();
          const evidence = wrap.querySelector('#rbEvidence').value.trim();
          const checked = wrap.querySelector('#rbCheck').checked;
          const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
          if (!version) return fail('새 버전명을 입력하세요.');
          if (!/^[0-9a-fA-F]{64}$/.test(sha)) return fail('SHA-256은 64자리 16진수여야 합니다.');
          if (!reason) return fail('변경 사유를 입력하세요.');
          if (!evidence) return fail('재검증 근거를 입력하세요.');
          if (!checked) return fail('확인 항목에 체크해야 확정할 수 있습니다.');
          if (conflictBlocked()) { close(); return; }
          const from = { version: bl.version || '', build: bl.build || '', sha256: bl.sha256 || '' };
          const to = { version, build, sha256: sha };
          const hist = { id: uid('bh'), at: Date.now(), from, to, reason, evidence };
          pd.baseline = { ...bl, version, build, sha256: sha, replacedAt: Date.now(), status: bl.status };
          pd.baselineHistory = [...(pd.baselineHistory || []), hist];
          const ok = await savePdKeys(['baseline', 'baselineHistory'], `기준본 교체: ${from.version} → ${version}`);
          close();
          if (ok) toast('기준본을 교체했습니다.');
          rerender();
        } }
      ]
    });
    void m;
  });

  $('[data-act="goto-files"]', view).addEventListener('click', () => navigate('#/p/' + S.project.id + '/files'));

  // 다음 작업
  $('#btnAddTask', view).addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const input = $('#newTaskInput', view);
    const text = input.value.trim();
    if (!text) { toast('추가할 다음 작업을 입력하세요.'); input.focus(); return; }
    pd.nextTasks = [...(pd.nextTasks || []), { id: uid('task'), text, done: false, createdAt: Date.now(), doneAt: null }];
    input.value = '';
    await savePdKeys(['nextTasks'], '다음 작업 추가: ' + text.slice(0, 40));
    rerender();
  });
  $$('[data-task-toggle]', view).forEach(cb => cb.addEventListener('change', async () => {
    if (conflictBlocked()) { cb.checked = !cb.checked; return; }
    const t = (pd.nextTasks || []).find(x => x.id === cb.dataset.taskToggle);
    if (!t) return;
    t.done = cb.checked; t.doneAt = cb.checked ? Date.now() : null;
    await savePdKeys(['nextTasks'], '다음 작업 ' + (t.done ? '완료' : '되돌림') + ': ' + t.text.slice(0, 40));
    rerender();
  }));
  $$('[data-task-input]', view).forEach(inp => {
    inp.addEventListener('change', async () => {
      const t = (pd.nextTasks || []).find(x => x.id === inp.dataset.taskInput);
      if (!t) return;
      const val = inp.value.trim();
      if (!val) { inp.value = t.text; toast('내용을 비울 수 없습니다. 삭제를 사용하세요.'); return; }
      if (val === t.text) return;
      if (conflictBlocked()) { inp.value = t.text; return; }
      t.text = val;
      await savePdKeys(['nextTasks'], '다음 작업 수정: ' + val.slice(0, 40));
      rerender();
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  });
  $$('[data-task-del]', view).forEach(b => b.addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const t = (pd.nextTasks || []).find(x => x.id === b.dataset.taskDel);
    if (!t) return;
    pd.nextTasks = (pd.nextTasks || []).filter(x => x.id !== t.id);
    await savePdKeys(['nextTasks'], '다음 작업 삭제: ' + t.text.slice(0, 40));
    rerender();
  }));

  // 결함 해결 처리 (재검증 근거 확인 모달)
  $$('[data-act="resolve-issue"]', view).forEach(b => b.addEventListener('click', () => {
    const issue = (pd.openIssues || []).find(o => o.id === b.dataset.id);
    if (!issue) return;
    const m = openModal({
      title: `결함 해결 확인 — ${issue.id}`,
      bodyHtml: `
        <div class="row-item"><div class="row-title"><span class="chip bad">${esc(issue.id)}</span> <span class="chip warn">${esc(issue.status)}</span></div><div class="row-meta" style="margin-top:.3rem">${esc(issue.note)}</div></div>
        <div class="field" style="margin-top:.6rem"><label for="issueEvidence">재검증 근거 *</label><textarea id="issueEvidence" placeholder="예: 1225e 브라우저에서 활력징후 1500턴 재검증 통과(로그 첨부)"></textarea></div>
        <label class="check-row"><input type="checkbox" id="issueCheck"><span>변경 내역과 재검증 근거를 확인했고, 결함 해결을 확정합니다.</span></label>
        <div class="banner bad" id="issueError" hidden></div>`,
      buttons: [
        { label: '취소', kind: 'btn-soft' },
        { label: '해결 확정', kind: 'btn-primary', id: 'issueConfirm', onClick: async (close, wrap) => {
          const evidence = wrap.querySelector('#issueEvidence').value.trim();
          const checked = wrap.querySelector('#issueCheck').checked;
          const errBox = wrap.querySelector('#issueError');
          const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
          if (!evidence) return fail('재검증 근거를 입력해야 해결 처리할 수 있습니다.');
          if (!checked) return fail('확인 항목에 체크해야 확정할 수 있습니다.');
          if (conflictBlocked()) { close(); return; }
          const from = issue.status;
          issue.resolved = true;
          issue.status = '해결(사용자 확정)';
          issue.evidence = evidence;
          issue.resolvedAt = Date.now();
          issue.label = 'done';
          pd.issueHistory = [...(pd.issueHistory || []), { id: uid('ih'), at: Date.now(), issueId: issue.id, from, to: issue.status, evidence }];
          const ok = await savePdKeys(['openIssues', 'issueHistory'], `결함 해결 확정: ${issue.id}`);
          close();
          if (ok) toast(`결함 ${issue.id} 해결을 확정했습니다.`);
          rerender();
        } }
      ]
    });
    void m;
  }));

  // 항목 추가/라벨/삭제
  $('#btnAddItem', view).addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const textEl = $('#newItemText', view), labelEl = $('#newItemLabel', view);
    const text = textEl.value.trim();
    if (!text) { toast('항목 내용을 입력하세요.'); textEl.focus(); return; }
    pd.items = [...(pd.items || []), { id: uid('item'), text, label: labelEl.value, createdAt: Date.now(), source: '직접 추가' }];
    textEl.value = '';
    await savePdKeys(['items'], '항목 추가: ' + text.slice(0, 40));
    rerender();
  });
  $$('[data-item-label]', view).forEach(sel => sel.addEventListener('change', async () => {
    if (conflictBlocked()) { rerender(); return; }
    const it = (pd.items || []).find(x => x.id === sel.dataset.itemLabel);
    if (!it) return;
    it.label = sel.value;
    await savePdKeys(['items'], '항목 구분 변경: ' + (LABELS[it.label] ? LABELS[it.label].ko : it.label));
    rerender();
  }));
  $$('[data-item-del]', view).forEach(b => b.addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const it = (pd.items || []).find(x => x.id === b.dataset.itemDel);
    if (!it) return;
    pd.items = (pd.items || []).filter(x => x.id !== it.id);
    await savePdKeys(['items'], '항목 삭제: ' + it.text.slice(0, 40));
    rerender();
  }));

  // 목표 삭제
  $$('[data-goal-del]', view).forEach(b => b.addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const i = Number(b.dataset.goalDel);
    pd.goals = (pd.goals || []).filter((_, idx) => idx !== i);
    await savePdKeys(['goals'], '목표 삭제');
    rerender();
  }));
}
