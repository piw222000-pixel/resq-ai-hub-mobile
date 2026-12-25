// RES-Q AI Hub Mobile · 작업 요청 → 담당별 지시문 생성·복사·파일 저장
import { esc, fmtDateTime, shortHash, uid, copyText, downloadBytes, fmtBytes } from './core.js';
import { S, rerender, savePdKeys, commit } from './state.js';
import { generatePrompt, splitPromptNotice } from './prompt.js';
import { toast, openModal, modalAlert } from './ui.js';

function conflictBlocked() {
  if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다. 먼저 새로 불러오기 하세요.'); return true; }
  return false;
}

export function renderRequest(view) {
  const pd = S.pd;
  if (!S.view.selectedAssignees) S.view.selectedAssignees = new Set((pd.assignees || []).filter(a => a.defaultOn !== false).map(a => a.name));
  if (typeof S.view.requestText !== 'string') S.view.requestText = '';
  const selected = S.view.selectedAssignees;
  const generated = S.view.generated || [];

  view.innerHTML = `<div id="banners"></div>
    <div class="banner info"><strong>수동 전달 기본</strong> — 이 앱은 외부로 아무것도 전송하지 않습니다. 자동 전송·완료를 가장하지 않으며, API 키 없이 작동합니다.</div>

    <section class="card">
      <div class="card-head"><h2>요청 한 줄</h2></div>
      <p class="card-sub">한 줄에 하나씩 적으면 담당자별 지시문을 만듭니다. 관련 요약·기준 해시·미해결 사항만 선별해 포함합니다(긴 대화 전체 반복 첨부 금지).</p>
      <textarea id="requestInput" placeholder="예: 카메라를 켜면 분석 화면을 바로 열어줘&#10;이전 환자의 심전도 기록이 남아 있어" aria-label="요청 한 줄 입력">${esc(S.view.requestText)}</textarea>
    </section>

    <section class="card">
      <div class="card-head"><h2>담당 AI 선택</h2><span class="chip right" id="assigneeSelectedCount">${selected.size}명 선택</span></div>
      <div class="chips" id="assigneeChips">
        ${(pd.assignees || []).map(a => `<button type="button" class="btn btn-sm assignee-chip ${selected.has(a.name) ? 'btn-primary' : 'btn-soft'}" data-assignee-toggle="${esc(a.name)}" aria-pressed="${selected.has(a.name) ? 'true' : 'false'}"><span>${selected.has(a.name) ? '✓ ' : ''}${esc(a.name)}</span><small> · ${esc(a.scope || '')}</small></button>`).join('')}
      </div>
      <div class="btn-row" style="margin-top:.6rem">
        <button type="button" class="btn btn-sm btn-soft" data-act="add-assignee" id="btnAddAssignee">＋ 담당 추가</button>
        <button type="button" class="btn btn-primary grow" data-act="generate-prompts" id="btnGenerate">담당별 지시문 생성 →</button>
      </div>
    </section>

    <section class="card" id="promptResults">
      <div class="card-head"><h2>생성된 지시문</h2><span class="chip right" id="generatedCount">${generated.length}건</span></div>
      ${generated.length ? generated.map((p, i) => `<div class="row-item" data-prompt-index="${i}" style="margin-bottom:.6rem">
        <div class="row-head">
          <div class="row-title">${esc(p.assignee)} <span class="chip accent">${esc(fmtBytes(p.byteSize))}</span></div>
          <div class="row-meta">포함: 결정 ${p.included.decisions} · 미해결 ${p.included.issues} · 다음 작업 ${p.included.next} · 대화 발췌 ${p.included.conv}건</div>
        </div>
        ${p.over20MB ? `<div class="banner warn">${esc(splitPromptNotice(p))}</div>` : ''}
        <pre class="textbox" data-prompt-text="${i}"></pre>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-primary" data-act="copy-generated" data-i="${i}">복사</button>
          <button type="button" class="btn btn-sm btn-soft" data-act="save-generated" data-i="${i}">파일로 저장 (.txt)</button>
        </div>
      </div>`).join('') : '<div class="empty" id="noPrompts">요청을 입력하고 담당자를 고른 뒤 [담당별 지시문 생성]을 누르세요.</div>'}
    </section>

    <section class="card">
      <div class="card-head"><h2>지난 지시문</h2><span class="chip right">${S.prompts.length}건</span></div>
      ${S.prompts.length ? `<div class="list">${S.prompts.slice(0, 20).map(p => `<div class="row-item" data-history-id="${esc(p.id)}">
        <div class="row-top"><div class="grow">
          <div class="row-title">${esc(p.assignee)} <small>${esc(fmtDateTime(p.at))}</small></div>
          <div class="row-meta wrap-any">${esc((p.request || '').slice(0, 80))}${(p.request || '').length > 80 ? '…' : ''}</div>
        </div></div>
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-soft" data-history-view="${esc(p.id)}">보기</button>
          <button type="button" class="btn btn-sm btn-soft" data-history-copy="${esc(p.id)}">복사</button>
          <button type="button" class="btn btn-sm btn-danger" data-history-del="${esc(p.id)}">삭제</button>
        </div>
      </div>`).join('')}</div>` : '<div class="empty">저장된 지시문 이력이 없습니다.</div>'}
    </section>`;

  // 생성된 지시문 본문은 textContent로만 넣는다
  (S.view.generated || []).forEach((p, i) => {
    const el = view.querySelector(`[data-prompt-text="${i}"]`);
    if (el) el.textContent = p.text;
  });

  wireRequest(view);
}

function collectPromptData() {
  const pd = S.pd;
  const msgsByConv = new Map();
  for (const m of S.messages) {
    if (!msgsByConv.has(m.convId)) msgsByConv.set(m.convId, []);
    msgsByConv.get(m.convId).push(m);
  }
  return {
    title: S.project.title,
    baseline: pd.baseline,
    decisions: pd.items || [],
    openIssues: pd.openIssues || [],
    nextTasks: pd.nextTasks || [],
    goals: pd.goals || [],
    conversations: S.conversations.map(c => ({ ...c, messages: msgsByConv.get(c.id) || [] }))
  };
}

function updateGenerateDisabled(view) {
  const btn = view.querySelector('#btnGenerate');
  if (!btn) return;
  const text = (view.querySelector('#requestInput') || {}).value || '';
  const hasReq = text.trim().length > 0;
  const hasAssignee = S.view.selectedAssignees.size > 0;
  btn.disabled = !(hasReq && hasAssignee);
}

function wireRequest(view) {
  const pd = S.pd;

  const ta = view.querySelector('#requestInput');
  ta.addEventListener('input', () => { S.view.requestText = ta.value; updateGenerateDisabled(view); });
  updateGenerateDisabled(view);

  view.querySelectorAll('[data-assignee-toggle]').forEach(btn => btn.addEventListener('click', () => {
    const name = btn.dataset.assigneeToggle;
    if (S.view.selectedAssignees.has(name)) S.view.selectedAssignees.delete(name); else S.view.selectedAssignees.add(name);
    rerender();
  }));

  view.querySelector('[data-act="add-assignee"]').addEventListener('click', () => {
    const m = openModal({
      title: '담당 추가',
      bodyHtml: `<div class="field"><label for="asName">담당 이름 *</label><input id="asName" type="text" placeholder="예: Claude" maxlength="40"></div>
        <div class="field"><label for="asScope">역할 범위</label><input id="asScope" type="text" placeholder="예: 독립 코드 검토" maxlength="120"></div>
        <div class="banner bad" id="asError" hidden></div>`,
      buttons: [
        { label: '취소', kind: 'btn-soft' },
        { label: '추가', kind: 'btn-primary', id: 'btnAddAssigneeOk', onClick: async (close) => {
          if (conflictBlocked()) { close(); return; }
          const name = m.body.querySelector('#asName').value.trim();
          const scope = m.body.querySelector('#asScope').value.trim();
          const errBox = m.body.querySelector('#asError');
          if (!name) { errBox.textContent = '담당 이름을 입력하세요.'; errBox.hidden = false; return; }
          if ((pd.assignees || []).some(a => a.name === name)) { errBox.textContent = '이미 있는 담당입니다.'; errBox.hidden = false; return; }
          pd.assignees = [...(pd.assignees || []), { name, scope: scope || '역할 미지정', keywords: name + ' ' + scope, defaultOn: true, builtin: false }];
          S.view.selectedAssignees.add(name);
          const ok = await savePdKeys(['assignees'], '담당 추가: ' + name);
          close();
          if (ok) toast('담당을 추가했습니다: ' + name);
          rerender();
        } }
      ]
    });
    void m;
  });

  view.querySelector('#btnGenerate').addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) { toast('요청을 입력하세요.'); ta.focus(); return; }
    if (!S.view.selectedAssignees.size) { toast('담당을 한 명 이상 선택하세요.'); return; }
    const data = collectPromptData();
    const selectedList = (pd.assignees || []).filter(a => S.view.selectedAssignees.has(a.name));
    const results = selectedList.map(a => generatePrompt({ data, requestText: text, assignee: a }));
    S.view.generated = results;
    S.view.requestText = text;
    const now = Date.now();
    const records = results.map(r => ({ id: uid('prm'), projectId: S.project.id, at: now, assignee: r.assignee, request: text, text: r.text, byteSize: r.byteSize, included: r.included }));
    if (!S.conflict) {
      const ok = await commit('지시문 생성: ' + results.map(r => r.assignee).join(', '), ['prompts'], (ctx) => {
        for (const rec of records) ctx.put('prompts', rec);
      });
      if (ok) S.prompts = [...records.reverse(), ...S.prompts];
    } else toast('다른 탭에서 변경되어 이력 저장은 차단되었습니다. 지시문 미리보기는 계속 사용할 수 있습니다.');
    rerender();
    const first = view.querySelector('#promptResults');
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const getGen = (i) => (S.view.generated || [])[Number(i)];
  view.querySelectorAll('[data-act="copy-generated"]').forEach(b => b.addEventListener('click', async () => {
    const p = getGen(b.dataset.i);
    if (!p) return;
    const r = await copyText(p.text);
    if (r.ok) toast('지시문을 복사했습니다 (' + r.method + '). 직접 담당자에게 전달하세요.', 3000);
    else showCopyFallback(p.text);
  }));
  view.querySelectorAll('[data-act="save-generated"]').forEach(b => b.addEventListener('click', () => {
    const p = getGen(b.dataset.i);
    if (!p) return;
    if (p.over20MB) { modalAlert('지시문이 20MB를 초과합니다', splitPromptNotice(p), { kind: 'warn' }); return; }
    downloadBytes(p.text, `${S.project.title}_${p.assignee}_지시문.txt`, 'text/plain;charset=utf-8');
    toast('지시문 파일을 저장했습니다.');
  }));

  // 이력
  view.querySelectorAll('[data-history-view]').forEach(b => b.addEventListener('click', () => {
    const p = S.prompts.find(x => x.id === b.dataset.historyView);
    if (!p) return;
    const m = openModal({
      title: `지시문 — ${p.assignee}`,
      bodyHtml: `<div class="card-sub">${esc(fmtDateTime(p.at))} · ${esc(fmtBytes(p.byteSize || 0))}</div><pre class="textbox" id="historyPromptText" style="max-height:55vh"></pre>`,
      buttons: [
        { label: '닫기', kind: 'btn-soft' },
        { label: '복사', kind: 'btn-primary', onClick: async (close) => { const r = await copyText(p.text); toast(r.ok ? '복사했습니다.' : '복사 실패'); if (r.ok) close(); else showCopyFallback(p.text); } }
      ]
    });
    m.body.querySelector('#historyPromptText').textContent = p.text;
  }));
  view.querySelectorAll('[data-history-copy]').forEach(b => b.addEventListener('click', async () => {
    const p = S.prompts.find(x => x.id === b.dataset.historyCopy);
    if (!p) return;
    const r = await copyText(p.text);
    toast(r.ok ? '복사했습니다.' : '복사에 실패했습니다.');
    if (!r.ok) showCopyFallback(p.text);
  }));
  view.querySelectorAll('[data-history-del]').forEach(b => b.addEventListener('click', async () => {
    if (conflictBlocked()) return;
    const p = S.prompts.find(x => x.id === b.dataset.historyDel);
    if (!p) return;
    S.prompts = S.prompts.filter(x => x.id !== p.id);
    await commit('지시문 이력 삭제', ['prompts'], (ctx) => { ctx.del('prompts', p.id); });
    rerender();
  }));
}

function showCopyFallback(text) {
  const m = openModal({
    title: '직접 복사',
    bodyHtml: `<p class="card-sub">자동 복사가 차단되었습니다. 아래 내용을 길게 눌러 전체 선택 후 복사하세요.</p><textarea id="copyFallbackText" style="min-height:40vh"></textarea>`,
    buttons: [{ label: '닫기', kind: 'btn-soft' }]
  });
  const t = m.body.querySelector('#copyFallbackText');
  t.value = text;
  t.focus(); t.select();
}
