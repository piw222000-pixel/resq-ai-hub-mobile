// RES-Q AI Hub Mobile · ChatGPT 대화 수동 가져오기 · 대화 가지 보기 · 민감정보 제외
import {
  esc, fmtDateTime, fmtDate, fmtBytes, uid, readFileText, truncate
} from './core.js';
import { S, rerender, commit } from './state.js';
import {
  validateChatFile, fileExt, parseConversationsExport, parseTxtExport, detectSensitive,
  conversationFingerprint, makeUnknownRecord
} from './conv.js';
import { toast, openModal, modalAlert, confirmModal } from './ui.js';
import { LABELS } from './screens-overview.js';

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
    catch (e) { console.error(e); await modalAlert('대화 가져오기 실패', e && e.message ? e.message : String(e)); }
  });
  inp.click();
}

export function startChatImport() {
  if (!S.project) { toast('먼저 프로젝트를 여세요.'); return; }
  pickFile('.json,.txt,application/json,text/plain', handleChatFile);
}

const FORMAT_KO = { 'chatgpt-json': 'ChatGPT conversations.json', 'chatgpt-txt': 'ChatGPT TXT' };

async function handleChatFile(file) {
  const err = validateChatFile(file);
  if (err) { await modalAlert('대화 파일 확인 필요', err); return; }
  const text = await readFileText(file);
  const ext = fileExt(file.name);
  let result;
  if (ext === 'json') result = parseConversationsExport(text);
  else if (ext === 'txt') result = parseTxtExport(text, file.name);
  else {
    // 확장자가 다르면 내용으로 추정
    if (/^\s*[\[{]/.test(text)) result = parseConversationsExport(text);
    else result = parseTxtExport(text, file.name);
  }
  if (!result.ok) { openUnknownModal(file, text, result.reason); return; }
  // 중복 표시
  const existing = new Set(S.conversations.map(c => c.fingerprint));
  const rows = [];
  for (let i = 0; i < result.conversations.length; i++) {
    const c = result.conversations[i];
    const fp = await conversationFingerprint(c);
    c._fingerprint = fp;
    c._dup = existing.has(fp);
    rows.push({ i, c });
  }
  openSelectModal(file, result, rows);
}

function openUnknownModal(file, text, reason) {
  const m = openModal({
    title: '알 수 없는 형식 — 원본 보관',
    bodyHtml: `<div class="banner warn">${esc(reason)}</div>
      <p>대화 구조를 해석하지 못했습니다. 원본 파일 내용을 <strong>그대로 보관</strong>하고, 화면에 사유를 표시합니다. 자동으로 메시지를 추출하지 않습니다.</p>
      <div class="kv"><dt>파일</dt><dd class="filename">${esc(file.name)}</dd><dt>크기</dt><dd>${esc(fmtBytes(file.size))}</dd></div>
      <pre class="textbox" id="unknownPreview" style="margin-top:.5rem; max-height:30vh"></pre>
      <div class="banner bad" id="unkError" hidden></div>`,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '원본 보관하고 추가', kind: 'btn-primary', id: 'btnStoreUnknown', onClick: async (close) => {
        if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다.'); close(); return; }
        const rec = await makeUnknownRecord(file.name, text, reason);
        const dup = S.conversations.find(c => c.fingerprint === rec.fingerprintSource);
        if (dup) { m.body.querySelector('#unkError').textContent = '이미 보관된 원본입니다(중복 방지).'; m.body.querySelector('#unkError').hidden = false; return; }
        const conv = {
          id: uid('conv'), projectId: S.project.id, externalId: null,
          title: rec.title, start: null, end: null, messageCount: 0, importedCount: 0, excludedCount: 0, branchCount: 0,
          fingerprint: rec.fingerprintSource, sourceFile: file.name, format: 'unknown', importedAt: Date.now(),
          rawUnknown: true, unknownReason: reason, rawText: rec.rawText, rawSize: text.length
        };
        const ok = await commit('알 수 없는 대화 형식 원본 보관: ' + file.name, ['conversations'], (ctx) => { ctx.put('conversations', conv); });
        if (ok) { S.conversations.unshift(conv); close(); toast('원본을 보관했습니다.'); rerender(); }
      } }
    ]
  });
  m.body.querySelector('#unknownPreview').textContent = truncate(text, 3000);
}

function depthOf(conv, node) {
  const byId = new Map((conv.nodes || []).map(n => [n.nodeId, n]));
  let cur = node, d = 0, guard = 0;
  while (cur && cur.parentId && byId.has(cur.parentId) && guard++ < 100) { cur = byId.get(cur.parentId); d++; }
  return Math.min(d, 6);
}

function messagesPreviewHtml(conv, excludeSensitive, maxMsgs = 200, maxChars = 900) {
  const nodes = (conv.nodes || []).slice(0, maxMsgs);
  if (!nodes.length) return '<div class="empty">표시할 메시지가 없습니다.</div>';
  const roleKo = (r) => r === 'user' ? '사용자' : r === 'assistant' ? 'ChatGPT' : (r || '기타');
  return nodes.map(n => {
    const hasSens = n.sensitive && n.sensitive.length;
    const excluded = excludeSensitive && hasSens;
    const depth = depthOf(conv, n);
    const cls = ['msg-block', n.role === 'user' ? 'is-user' : 'is-assistant', depth > 0 ? 'branch' : '', excluded ? 'excluded' : ''].join(' ');
    return `<div class="${cls}" style="margin-left:${Math.min(depth * 0.75, 4.5)}rem" data-msg-node="${esc(n.nodeId)}">
      <div class="msg-head">
        <span class="chip ${n.role === 'user' ? 'accent' : 'teal'}">${esc(roleKo(n.role))}</span>
        ${n.time ? `<span>${esc(fmtDateTime(n.time))}</span>` : ''}
        ${n.branchLabel ? `<span class="chip warn">${esc(n.branchLabel)}</span>` : ''}
        ${n.activeBranch === false ? '<span class="chip">숨은 가지</span>' : ''}
        ${excluded ? '<span class="chip bad">제외 예정</span>' : ''}
      </div>
      ${hasSens ? `<div class="msg-sens">${n.sensitive.map(s => `<span class="chip bad">${esc(s.type)} ${esc(s.sample)}</span>`).join('')}</div>` : ''}
      <div class="msg-text">${esc(truncate(n.text, maxChars))}</div>
    </div>`;
  }).join('') + ((conv.nodes || []).length > maxMsgs ? `<div class="empty">이하 ${conv.nodes.length - maxMsgs}개 메시지 생략</div>` : '');
}

function openSelectModal(file, result, rows) {
  const totalSens = rows.reduce((a, r) => a + (r.c.sensitiveCount || 0), 0);
  const body = `
    <div class="kv" style="margin-bottom:.6rem">
      <dt>파일</dt><dd class="filename">${esc(file.name)}</dd>
      <dt>형식</dt><dd>${esc(FORMAT_KO[result.format] || result.format)} <span class="chip good">인식됨</span></dd>
      <dt>크기</dt><dd>${esc(fmtBytes(file.size))} · 대화 ${rows.length}개${result.unknownCount ? ' · 해석 못한 항목 ' + result.unknownCount + '개' : ''}</dd>
    </div>
    <label class="check-row"><input type="checkbox" id="convExcludeSensitive" checked><span><strong>민감정보가 포함된 메시지 제외 (권장)</strong><br><small>이메일·전화번호·주민등록번호·API 키 패턴 자동 탐지 · 전체 ${totalSens}개 메시지에서 탐지</small></span></label>
    <div class="list" id="convSelectList" style="margin-top:.4rem">
      ${rows.map(({ i, c }) => `<div class="row-item" data-conv-row="${i}">
        <label class="check-row" style="min-height:auto">
          <input type="checkbox" data-conv-check="${i}" ${c._dup ? 'disabled' : 'checked'}>
          <span>
            <span class="row-title">${esc(c.title)}</span>
            <span class="row-meta" style="display:block">${esc(fmtDate(c.start))} ~ ${esc(fmtDate(c.end))} · 메시지 ${c.messageCount}개${c.branchCount ? ' · 분기 ' + c.branchCount : ''}${c.sensitiveCount ? ' · 민감정보 ' + c.sensitiveCount + '건' : ''}</span>
            ${c._dup ? '<span class="chip warn">이미 가져옴</span>' : ''}
          </span>
        </label>
        <div class="row-actions"><button type="button" class="btn btn-sm btn-soft" data-conv-preview="${i}">미리보기</button></div>
      </div>`).join('')}
    </div>
    <div class="banner bad" id="convSelectError" hidden></div>`;

  const selectModal = openModal({
    title: '대화 선택 — ' + file.name,
    bodyHtml: body,
    buttons: [
      { label: '취소', kind: 'btn-soft' },
      { label: '선택 대화 가져오기', kind: 'btn-primary', id: 'convImportSelected', onClick: async (close, wrap) => {
        const indices = Array.from(wrap.querySelectorAll('[data-conv-check]:checked')).map(el => Number(el.dataset.convCheck));
        const exclude = wrap.querySelector('#convExcludeSensitive').checked;
        const errBox = wrap.querySelector('#convSelectError');
        if (!indices.length) { errBox.textContent = '가져올 대화를 하나 이상 선택하세요.'; errBox.hidden = false; return; }
        const res = await importConversations(result, rows, indices, exclude, file.name);
        if (res.ok) { close(); }
        else { errBox.textContent = res.message || '가져오지 못했습니다.'; errBox.hidden = false; }
      } }
    ],
    onMount: (b, wrap) => {
      wrap.querySelectorAll('[data-conv-preview]').forEach(btn => btn.addEventListener('click', () => {
        const i = Number(btn.dataset.convPreview);
        openPreviewModal(result, rows, i, file.name, selectModal);
      }));
    }
  });
}

function openPreviewModal(result, rows, i, fileName, selectModal) {
  const row = rows.find(r => r.i === i);
  const conv = row.c;
  const sensTypes = {};
  for (const n of conv.nodes || []) for (const s of (n.sensitive || [])) sensTypes[s.type] = (sensTypes[s.type] || 0) + 1;
  const samples = [];
  for (const n of conv.nodes || []) for (const s of (n.sensitive || [])) if (samples.length < 8) samples.push(s);
  const body = `
    <div class="kv">
      <dt>제목</dt><dd>${esc(conv.title)}</dd>
      <dt>기간</dt><dd>${esc(fmtDate(conv.start))} ~ ${esc(fmtDate(conv.end))}</dd>
      <dt>메시지</dt><dd>${conv.messageCount}개${conv.branchCount ? ' · 분기 ' + conv.branchCount + '개' : ''} · 시간 순서${conv.branchCount ? ' · 가지 보존' : ''}</dd>
      <dt>민감정보</dt><dd>${conv.sensitiveCount ? `<span class="chip bad">${conv.sensitiveCount}개 메시지 탐지</span> ${esc(Object.entries(sensTypes).map(([k, v]) => k + ' ' + v).join(' · '))}` : '<span class="chip good">탐지 없음</span>'}</dd>
    </div>
    ${samples.length ? `<div class="msg-sens" style="margin:.3rem 0">${samples.map(s => `<span class="chip bad">${esc(s.type)} ${esc(s.sample)}</span>`).join('')}</div>` : ''}
    <label class="check-row"><input type="checkbox" id="previewExclude" checked><span>민감정보가 포함된 메시지 제외하고 가져오기</span></label>
    <div id="previewMessages" style="margin-top:.4rem; max-height:44vh; overflow:auto"></div>`;
  const m = openModal({
    title: '미리보기 — ' + conv.title,
    bodyHtml: body,
    buttons: [
      { label: '닫기', kind: 'btn-soft' },
      { label: '이 대화 가져오기', kind: 'btn-primary', id: 'convImportOne', onClick: async (close, wrap) => {
        const exclude = wrap.querySelector('#previewExclude').checked;
        const res = await importConversations(result, rows, [i], exclude, fileName);
        if (res.ok) { close(); if (selectModal) selectModal.close(); }
      } }
    ]
  });
  const renderMsgs = () => {
    const exclude = m.body.querySelector('#previewExclude').checked;
    m.body.querySelector('#previewMessages').innerHTML = messagesPreviewHtml(conv, exclude);
  };
  m.body.querySelector('#previewExclude').addEventListener('change', renderMsgs);
  renderMsgs();
}

async function importConversations(result, rows, indices, excludeSensitive, fileName) {
  if (S.conflict) { toast('다른 탭에서 변경되어 가져오기가 차단되었습니다.'); return { ok: false, message: '충돌' }; }
  const existing = new Set(S.conversations.map(c => c.fingerprint));
  const convRecords = [], msgRecords = [];
  let excludedTotal = 0, dupSkipped = 0, msgTotal = 0;
  for (const i of indices) {
    const row = rows.find(r => r.i === i);
    if (!row) continue;
    const c = row.c;
    if (existing.has(c._fingerprint) || row.c._dup) { dupSkipped++; continue; }
    existing.add(c._fingerprint);
    const convId = uid('conv');
    let importedCount = 0, excludedCount = 0;
    for (const n of c.nodes || []) {
      const hasSens = n.sensitive && n.sensitive.length;
      if (excludeSensitive && hasSens) { excludedCount++; continue; }
      msgRecords.push({
        id: uid('msg'), projectId: S.project.id, convId, nodeId: n.nodeId, parentId: n.parentId || null,
        children: n.children || [], role: n.role, authorName: n.authorName || null, text: n.text,
        time: n.time || null, order: n.order, activeBranch: n.activeBranch !== false, branchLabel: n.branchLabel || null,
        label: null, sensitiveTypes: hasSens ? n.sensitive.map(s => s.type) : []
      });
      importedCount++;
    }
    excludedTotal += excludedCount; msgTotal += importedCount;
    convRecords.push({
      id: convId, projectId: S.project.id, externalId: c.externalId || null, title: c.title,
      start: c.start || null, end: c.end || null, messageCount: c.messageCount, importedCount, excludedCount,
      branchCount: c.branchCount || 0, fingerprint: c._fingerprint, sourceFile: fileName, format: result.format,
      importedAt: Date.now(), rawUnknown: false
    });
  }
  if (!convRecords.length) return { ok: false, message: '선택한 대화가 이미 모두 가져온 항목입니다(중복 방지).' };
  const ok = await commit(`대화 가져오기: ${convRecords.length}개 · 메시지 ${msgTotal}개 · 민감정보 제외 ${excludedTotal}개`, ['conversations', 'messages'], (ctx) => {
    for (const c of convRecords) ctx.put('conversations', c);
    for (const msg of msgRecords) ctx.put('messages', msg);
  });
  if (!ok) return { ok: false, message: '저장에 실패했습니다. 재시도하거나 JSON으로 내보내세요.' };
  S.conversations = [...convRecords, ...S.conversations].sort((a, b) => (b.start || b.importedAt || 0) - (a.start || a.importedAt || 0));
  S.messages = [...S.messages, ...msgRecords];
  toast(`대화 ${convRecords.length}개 가져옴 · 메시지 ${msgTotal}개${excludedTotal ? ' · 민감정보 ' + excludedTotal + '개 제외' : ''}${dupSkipped ? ' · 중복 ' + dupSkipped + '개 건너뜀' : ''}`, 3600);
  rerender();
  return { ok: true };
}

// ---------------------------------------------------------------------------
export function renderConv(view) {
  const convs = S.conversations || [];
  view.innerHTML = `<div id="banners"></div>
    <div class="banner info"><strong>수동 가져오기 전용</strong> — 계정 로그인·쿠키·자동 수집을 하지 않습니다. 내보낸 파일을 직접 선택하세요. <strong>이 채팅과 자동 동기화되지 않습니다.</strong></div>
    <section class="card">
      <div class="card-head"><h2>대화</h2><span class="chip right" id="convCount">${convs.length}개</span></div>
      <p class="card-sub">ChatGPT 내보내기 <b>conversations.json</b> 또는 <b>TXT</b>. 제목·기간 선택 → 미리보기 → 민감정보 제외 → 추가. 연결된 대화 가지와 시간 순서를 보존합니다.</p>
      <button type="button" class="btn btn-primary btn-block" data-act="import-chat" id="btnImportChat">＋ 대화 가져오기 (JSON · TXT)</button>
    </section>
    <div class="list" id="convList">
      ${convs.length ? convs.map(c => `<div class="card tight" data-conv-card="${esc(c.id)}">
        <div class="row-top">
          <div class="grow">
            <div class="row-title">${esc(c.title)}</div>
            <div class="row-meta">${c.rawUnknown ? '원본 보관' : `${esc(fmtDate(c.start))} ~ ${esc(fmtDate(c.end))} · 메시지 ${c.importedCount}/${c.messageCount}${c.excludedCount ? ' · 민감정보 ' + c.excludedCount + '건 제외' : ''}`}</div>
            <div class="chips" style="margin-top:.35rem">
              <span class="chip ${c.rawUnknown ? 'warn' : 'teal'}">${esc(c.rawUnknown ? '알 수 없는 형식' : (FORMAT_KO[c.format] || c.format))}</span>
              ${c.branchCount ? `<span class="chip accent">분기 ${c.branchCount}</span>` : ''}
              ${c.excludedCount ? `<span class="chip bad">민감정보 제외 ${c.excludedCount}</span>` : ''}
              ${c.rawUnknown ? '<span class="chip warn">원본 보존</span>' : ''}
            </div>
            <div class="row-meta" style="margin-top:.25rem">가져온 시각 ${esc(fmtDateTime(c.importedAt))} · 파일 ${esc(c.sourceFile || '—')}</div>
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-soft" data-conv-view="${esc(c.id)}" id="btnConvView-${esc(c.id)}">보기</button>
          <button type="button" class="btn btn-sm btn-danger" data-conv-del="${esc(c.id)}">삭제</button>
        </div>
      </div>`).join('') : '<div class="empty" id="noConvs">가져온 대화가 없습니다.</div>'}
    </div>`;

  view.querySelector('#btnImportChat').addEventListener('click', () => startChatImport());
  view.querySelectorAll('[data-conv-view]').forEach(b => b.addEventListener('click', () => openConvViewer(b.dataset.convView)));
  view.querySelectorAll('[data-conv-del]').forEach(b => b.addEventListener('click', () => {
    const conv = S.conversations.find(c => c.id === b.dataset.convDel);
    if (!conv) return;
    confirmModal({
      title: '대화 삭제',
      bodyHtml: `<div class="banner warn"><strong>${esc(conv.title)}</strong> 대화와 저장된 메시지가 삭제됩니다.</div>`,
      confirmLabel: '삭제', kind: 'btn-danger', requireCheck: '이 대화를 삭제하면 되돌릴 수 없음을 확인했습니다',
      onConfirm: async (close) => {
        if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다.'); close(); return; }
        const msgs = S.messages.filter(m => m.convId === conv.id);
        S.messages = S.messages.filter(m => m.convId !== conv.id);
        S.conversations = S.conversations.filter(c => c.id !== conv.id);
        await commit('대화 삭제: ' + conv.title.slice(0, 40), ['conversations', 'messages'], (ctx) => {
          ctx.del('conversations', conv.id);
          for (const m of msgs) ctx.del('messages', m.id);
        });
        close();
        toast('대화를 삭제했습니다.');
        rerender();
      }
    });
  }));
}

function openConvViewer(convId) {
  const conv = S.conversations.find(c => c.id === convId);
  if (!conv) return;
  if (conv.rawUnknown) {
    const m = openModal({
      title: '원본 보관 — ' + conv.title,
      bodyHtml: `<div class="banner warn">${esc(conv.unknownReason || '알 수 없는 형식')}<br><small>원본 내용을 해석하지 않고 그대로 보관했습니다. 아래는 저장된 원본 텍스트입니다(실행되지 않음).</small></div>
        <pre class="textbox" id="rawConvText" style="max-height:55vh"></pre>`,
      buttons: [{ label: '닫기', kind: 'btn-soft' }]
    });
    m.body.querySelector('#rawConvText').textContent = conv.rawText || '';
    return;
  }
  const msgs = S.messages.filter(m => m.convId === conv.id).sort((a, b) => (a.order || 0) - (b.order || 0));
  const byNode = new Map(msgs.map(m => [m.nodeId, m]));
  const depthOfMsg = (m) => {
    let cur = m, d = 0, guard = 0;
    while (cur && cur.parentId && byNode.has(cur.parentId) && guard++ < 100) { cur = byNode.get(cur.parentId); d++; }
    return Math.min(d, 6);
  };
  const roleKo = (r) => r === 'user' ? '사용자' : r === 'assistant' ? 'ChatGPT' : (r || '기타');
  const body = `<div class="kv" style="margin-bottom:.5rem">
      <dt>제목</dt><dd>${esc(conv.title)}</dd>
      <dt>기간</dt><dd>${esc(fmtDate(conv.start))} ~ ${esc(fmtDate(conv.end))}</dd>
      <dt>메시지</dt><dd>${msgs.length}개${conv.excludedCount ? ' · 민감정보 ' + conv.excludedCount + '건 제외됨' : ''}${conv.branchCount ? ' · 분기 ' + conv.branchCount : ''}</dd>
    </div>
    <p class="card-sub">구분 선택은 즉시 저장됩니다: ${Object.values(LABELS).map(l => l.ko).join(' · ')}</p>
    <div id="convMessages" style="max-height:50vh; overflow:auto"></div>`;
  const m = openModal({ title: '대화 보기', bodyHtml: body, buttons: [{ label: '닫기', kind: 'btn-soft' }] });
  const box = m.body.querySelector('#convMessages');
  box.innerHTML = msgs.map(msg => `<div class="msg-block ${msg.role === 'user' ? 'is-user' : 'is-assistant'} ${depthOfMsg(msg) ? 'branch' : ''}" style="margin-left:${Math.min(depthOfMsg(msg) * 0.75, 4.5)}rem" data-msg-id="${esc(msg.id)}">
    <div class="msg-head">
      <span class="chip ${msg.role === 'user' ? 'accent' : 'teal'}">${esc(roleKo(msg.role))}</span>
      ${msg.time ? `<span>${esc(fmtDateTime(msg.time))}</span>` : ''}
      ${msg.branchLabel ? `<span class="chip warn">${esc(msg.branchLabel)}</span>` : ''}
      ${msg.activeBranch === false ? '<span class="chip">숨은 가지</span>' : ''}
      ${(msg.sensitiveTypes || []).map(t => `<span class="chip bad">${esc(t)}</span>`).join('')}
    </div>
    <div class="msg-text">${esc(truncate(msg.text, 2000))}</div>
    <div class="row-actions">
      <select data-msg-label="${esc(msg.id)}" aria-label="메시지 구분" style="width:auto; min-height:44px; flex:0 0 auto">
        <option value="">구분 없음</option>
        ${Object.entries(LABELS).map(([k, v]) => `<option value="${k}" ${msg.label === k ? 'selected' : ''}>${v.ko}</option>`).join('')}
      </select>
    </div>
  </div>`).join('') || '<div class="empty">메시지가 없습니다.</div>';

  box.querySelectorAll('[data-msg-label]').forEach(sel => sel.addEventListener('change', async () => {
    const msg = S.messages.find(x => x.id === sel.dataset.msgLabel);
    if (!msg) return;
    if (S.conflict) { toast('다른 탭에서 변경되어 차단되었습니다.'); return; }
    msg.label = sel.value || null;
    const rec = { ...msg };
    const ok = await commit('메시지 구분 변경: ' + (LABELS[msg.label] ? LABELS[msg.label].ko : '없음'), ['messages'], (ctx) => { ctx.put('messages', rec); });
    if (ok) toast('구분을 저장했습니다: ' + (LABELS[msg.label] ? LABELS[msg.label].ko : '없음'));
  }));
}
