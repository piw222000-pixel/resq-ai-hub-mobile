import { phases, recommend, lookup, pinned, urlFor, linked } from './work.js';
import { currentFileset } from './state.js';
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

  const ref=urlFor(pd.gitRef);
  const history=S.prompts.filter(p=>!S.view.phase||phaseOf(p)===S.view.phase);
  view.innerHTML = `<div id="banners"></div>
    <div class="banner info">요청을 적고 담당을 추천받으세요. 지시문을 확인한 뒤 직접 공유하고 아래에서 진행 상황을 기록하세요.</div>
    <details class="card" id="gitPanel" ${S.view.gitOpen?'open':''}><summary><b>GitHub 연결</b> · ${ref?esc(pd.gitRef.sha.slice(0,8)):'선택 사항'}</summary>
      <p class="card-sub">공개 조회는 저장소 이름만 GitHub에 보냅니다. 비공개 저장소는 커밋 주소를 붙여 넣으세요. 키 입력이나 ZIP 자동 교체는 없습니다.</p>
      ${ref?`<p class="wrap-any">${esc(pd.gitRef.repo)} · ${esc(pd.gitRef.sha)}<br>${pd.gitRef.manual?'직접 등록 · 원격 미검증':'조회 당시 기본 브랜치'} · ${esc(fmtDateTime(pd.gitRef.at))}</p>
      <div class="btn-row"><a class="btn btn-soft" rel="noreferrer noopener" target="_blank" href="${ref}">커밋 열기</a>
      <a class="btn btn-soft" rel="noreferrer noopener" target="_blank" href="${ref.replace('/commit/','/archive/')}.zip">소스 ZIP 받기</a>
      <button class="btn btn-ghost" id="gitClear">연결 해제</button></div>`:''}
      <div class="field"><label for="gitSource">저장소 또는 커밋 주소</label><input id="gitSource" autocapitalize="none" spellcheck="false" placeholder="owner/repo" value="${esc(ref?(pd.gitRef.manual?ref:pd.gitRef.repo):'')}"></div>
      <div class="btn-row"><button class="btn btn-soft" id="gitFetch">공개 최신 조회</button><button class="btn btn-soft" id="gitPin">커밋 주소 등록</button></div>
      <p role="status" class="row-meta" id="gitStatus"></p>
      <p class="card-sub">연결하면 이후 생성할 지시문에 커밋 주소가 들어갑니다. 기준 ZIP과 일치하는지 직접 확인하세요.</p>
    </details>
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
        <button type="button" class="btn btn-sm btn-soft" data-act="add-assignee" id="btnAddAssignee">＋ 담당 추가</button><button type="button" class="btn btn-sm btn-soft" id="suggest">담당 추천</button>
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
          <button type="button" class="btn btn-sm btn-soft" data-share="${i}">공유하기</button>
          <button type="button" class="btn btn-sm btn-soft" data-act="save-generated" data-i="${i}">파일로 저장 (.txt)</button>
        </div>
      </div>`).join('') : '<div class="empty" id="noPrompts">요청을 입력하고 담당자를 고른 뒤 [담당별 지시문 생성]을 누르세요.</div>'}
    </section>

    <section class="card">
      <div class="card-head"><h2>작업 현황</h2><span class="chip right">${S.prompts.length}건</span></div>
      <div class="field"><label for="phaseFilter">진행 상태 · 직접 기록</label><select id="phaseFilter"><option value="">전체</option>${phases.map(v=>`<option value="${v}" ${S.view.phase===v?'selected':''}>${v} (${S.prompts.filter(p=>phaseOf(p)===v).length})</option>`).join('')}</select></div>
      ${history.length ? `<div class="list">${history.map(p => `<div class="row-item" data-history-id="${esc(p.id)}">
        <div class="row-top"><div class="grow">
          <div class="row-title">${esc(p.assignee)} <small>${esc(fmtDateTime(p.at))}</small></div>
          <div class="row-meta wrap-any">${esc((p.request || '').slice(0, 80))}${(p.request || '').length > 80 ? '…' : ''}</div>
        </div></div>
        <div class="row-actions">
          <select aria-label="${esc(p.assignee)} 진행 상태" data-stage="${esc(p.id)}">${phases.map(v=>`<option ${phaseOf(p)===v?'selected':''}>${v}</option>`).join('')}</select>
          ${linked(p,S.filesets)?`<span class="chip">결과 ZIP 연결됨</span>`:''}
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

function phaseOf(p){return phases.includes(p.phase)?p.phase:linked(p,S.filesets)?'검토 중':'대기';}
function wireRequest(view) {
  const project=S.project;
  const q=x=>view.querySelector(x);
  const panel=q('#gitPanel');
  panel.ontoggle=()=>{if(S.project===project && panel.isConnected) S.view.gitOpen=panel.open;};
  async function connect(mode){
    const msg=q('#gitStatus'), source=q('#gitSource').value;
    const controls=[...panel.querySelectorAll('button,input')];
    if(conflictBlocked())return;
    controls.forEach(b=>b.disabled=true);
    msg.textContent='확인 중…';
    try{
      const next=mode==='clear'?null:{...(mode==='manual'?pinned(source):await lookup(source)),manual:mode==='manual',at:Date.now()};
      if(!msg.isConnected||S.project!==project)return;
      const old=S.pd.gitRef;
      if(next&&old&&urlFor(old)!==urlFor(next)&&!confirm('연결된 커밋을 바꿀까요? 이전 지시문과 ZIP은 유지됩니다.')){msg.textContent='기존 연결 유지';return;}
      const ok=await commit('GitHub 참조 변경',['projectData'],ctx=>ctx.putPd('gitRef',next));
      if(ok&&S.project===project){S.pd.gitRef=next; S.view.gitOpen=true;rerender();toast(next?'참조 등록 완료 · ZIP은 그대로입니다.':'연결 해제됨');}
      else msg.textContent='저장하지 못했습니다.';
    }catch(e){msg.textContent=e.message;}finally{controls.forEach(b=>b.disabled=false);}
  }
  q('#gitFetch').onclick=()=>connect('public');
  q('#gitPin').onclick=()=>connect('manual');
  if(q('#gitClear'))q('#gitClear').onclick=()=>connect('clear');
  q('#suggest').onclick=()=>{
    const names=recommend(q('#requestInput').value,S.pd.assignees||[]);
    if(!names.length)return toast('일치하는 담당이 없어 기존 선택을 유지합니다.');
    S.view.selectedAssignees=new Set(names);rerender();toast('추천 담당 · '+names.join(', '));
  };
  q('#phaseFilter').onchange=e=>{S.view.phase=e.target.value;rerender();};
  view.querySelectorAll('[data-stage]').forEach(el=>el.onchange=async()=>{
    const p=S.prompts.find(x=>x.id===el.dataset.stage);
    if(!p||conflictBlocked()){rerender();return;}
    if(el.value==='완료'&&!confirm('작업 결과와 검증 근거를 직접 확인했나요?')){el.value=phaseOf(p);return;}
    const updated={...p,phase:el.value};
    el.disabled=true;
    if(await commit('작업 상태 변경 · '+updated.phase,['prompts'],ctx=>ctx.put('prompts',updated)))Object.assign(p,updated);
    rerender();
  });
  view.querySelectorAll('[data-share]').forEach(el=>el.onclick=async()=>{
    const p=S.view.generated[Number(el.dataset.share)];
    if(!navigator.share)return toast('이 브라우저에서는 복사 또는 파일로 저장을 사용하세요.');
    try{await navigator.share({title:p.assignee+' 작업 요청',text:p.text});toast('공유 창을 닫았습니다. 실제 전달 여부를 확인하세요.');}
    catch(e){if(e.name!=='AbortError')toast('공유할 수 없습니다. 복사 또는 파일로 저장하세요.');}
  });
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
    const ref=urlFor(pd.gitRef);
    const baselineKey=currentFileset()?.setSha256||pd.baseline?.sha256||'';
    for(const r of results){
      r.taskKey=uid('job');
      r.text=['작업 ID '+r.taskKey,baselineKey?'작업 기준 해시 '+baselineKey:'작업 기준 미등록',ref?'GitHub 참고 '+ref+' (기준 ZIP과 일치 여부 확인 필요)':'',r.text].filter(Boolean).join('\n');
      r.byteSize=new TextEncoder().encode(r.text).length;
      r.over20MB=r.byteSize>20*1024*1024;
    }
    S.view.phase='';
    S.view.generated = results;
    S.view.requestText = text;
    const now = Date.now();
    const records = results.map(r => ({ id: uid('prm'), taskKey:r.taskKey, baselineKey, projectId: S.project.id, at: now, assignee: r.assignee, request: text, text: r.text, byteSize: r.byteSize, included: r.included }));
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
