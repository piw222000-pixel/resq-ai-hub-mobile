// RES-Q AI Hub Mobile · 담당별 지시문 생성 (선별 요약만 포함 · 긴 대화 전체 반복 첨부 금지)
import { PROMPT_SIZE_LIMIT, bytesToString } from './core.js';

export const DEFAULT_ASSIGNEES = [
  { name: 'ChatGPT', scope: '통합과 변경 검토', keywords: '환자 저장 기록 통합 인계 사고 다수 GPS', defaultOn: true },
  { name: 'Muse', scope: '카메라·화면·교육영상·병원 검색 UI', keywords: '카메라 사진 영상 화면 버튼 글자 모바일 디자인 터치 병원 검색 UI', defaultOn: true },
  { name: 'Pickle', scope: '독립 QA·병원 자료 대조·별도 Hub 개발', keywords: '검증 시험 테스트 QA 대조 병원 자료 허브 Hub', defaultOn: true },
  { name: 'Gemini', scope: '의료상담·지침·잠수의학', keywords: '상담 문진 의료 처치 증상 지침 위험징후 약물 잠수', defaultOn: true },
  { name: 'Dot', scope: '야간 검증 결과 대조', keywords: '야간 검증 대조 테스트 QA', defaultOn: false },
  { name: 'ChatGPT Work', scope: '통합 검토·워크 기반 작업 실행·파일 정리', keywords: '워크 Work 통합 검토 작업 실행 파일 정리 문서 자동화 보고서', defaultOn: true },
  { name: 'Antigravity', scope: '코드 직접 수정·파일 작업·로컬 실행 검증', keywords: '코드 수정 파일 패치 로컬 실행 검증 빌드 리팩터 버그 테스트', defaultOn: true }
];

export function assigneesFromRoles(roles) {
  const out = [];
  const obj = roles && typeof roles === 'object' ? roles : {};
  for (const [name, scope] of Object.entries(obj)) {
    const def = DEFAULT_ASSIGNEES.find(a => a.name === name);
    out.push({ name, scope: String(scope || (def ? def.scope : '')), keywords: def ? def.keywords : name, defaultOn: def ? def.defaultOn : true, builtin: !!def });
  }
  for (const def of DEFAULT_ASSIGNEES) {
    if (!out.find(a => a.name === def.name)) out.push({ ...def, builtin: true });
  }
  return out;
}

/**
 * 이미 저장된 프로젝트의 담당자 목록에 빠진 기본 프리셋만 비파괴적으로 덧붙인다.
 * 기존 담당자(사용자 추가 포함)와 순서는 그대로 두고, pd.roles 는 건드리지 않는다.
 */
export function mergeDefaultAssignees(assignees) {
  const out = (Array.isArray(assignees) ? assignees : []).filter(a => a && a.name).map(a => ({ ...a }));
  for (const def of DEFAULT_ASSIGNEES) {
    if (!out.some(a => a.name === def.name)) out.push({ ...def, builtin: true });
  }
  return out;
}

function tokenize(text) {
  return String(text || '').toLowerCase().split(/[\s,.;:!?()\[\]{}"'`~<>/\\|+=*&^%$#@-]+/).filter(t => t.length >= 2);
}

function relevanceScore(text, queryTokens) {
  if (!queryTokens.length) return 0;
  const t = String(text || '').toLowerCase();
  let score = 0;
  for (const q of queryTokens) if (t.includes(q)) score += (q.length >= 3 ? 2 : 1);
  return score;
}

function selectRelevant(items, queryTokens, limit) {
  const scored = items.map((it, i) => ({ it, i, score: relevanceScore(it, queryTokens) }));
  scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
  return scored.slice(0, limit).filter(x => x.score > 0 || limit <= 8).map(x => x.it);
}

/**
 * 담당별 지시문 생성.
 * data: { title, baseline, decisions[], openIssues[], nextTasks[], goals[], conversations: [{title, nodes/messages}] }
 */
export function generatePrompt({ data, requestText, assignee, maxChars = 9000 }) {
  const requestLines = String(requestText || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const baseline = data.baseline || {};
  const queryTokens = tokenize(requestLines.join(' ') + ' ' + (assignee.keywords || ''));
  const decisions = (data.decisions || []).map(d => typeof d === 'string' ? d : d.text).filter(Boolean);
  const openIssues = (data.openIssues || []).filter(o => !o.resolved && !/해결\s*\(확인/.test(String(o.status || '')));
  const nextTasks = (data.nextTasks || []).filter(t => !t.done).map(t => t.text).filter(Boolean);
  const goals = data.goals || [];

  const relDecisions = selectRelevant(decisions, queryTokens, 5);
  const relIssues = selectRelevant(openIssues.map(o => `[${o.id}] ${o.status} — ${o.note || ''}`), queryTokens, 4);
  const relNext = selectRelevant(nextTasks, queryTokens, 4);

  // 관련 대화 발췌: 결정/미검증/제안 라벨이 붙은 항목 또는 요청 키워드와 겹치는 메시지만 최대 5건, 각 400자
  const convItems = [];
  for (const c of (data.conversations || [])) {
    for (const m of (c.messages || [])) {
      if (m.label === 'decision' || m.label === 'unverified' || m.label === 'proposal') {
        convItems.push({ text: m.text, tag: m.label, where: c.title });
      }
    }
  }
  for (const m of (data.labeledMessages || [])) {
    if (m.label) convItems.push({ text: m.text, tag: m.label, where: m.convTitle || '대화' });
  }
  const relConv = selectRelevant(convItems.map(x => x.text), queryTokens, 4)
    .map(t => convItems.find(x => x.text === t)).filter(Boolean).slice(0, 4);

  const labelKo = { decision: '결정', proposal: '제안', unverified: '미검증', done: '완료' };

  const parts = [];
  parts.push(`# RES-Q AI Hub · 담당별 작업 지시문`);
  parts.push(`프로젝트: ${data.title || '이름 없는 프로젝트'}`);
  parts.push(`기준본: ${baseline.version || '미등록'}${baseline.build ? ' (build ' + baseline.build + ')' : ''}`);
  parts.push(`기준 해시(SHA-256): ${baseline.sha256 || '없음'}`);
  parts.push(`담당: ${assignee.name} — ${assignee.scope || '역할 미지정'}`);
  parts.push(`전달 방식: 수동 전달 (이 앱은 외부로 자동 전송하지 않습니다 · API 키 없이 동작)`);
  parts.push('');
  parts.push(`## 이번 요청`);
  for (const l of requestLines) parts.push(`- ${l}`);
  parts.push('');
  if (goals.length) {
    parts.push(`## 프로젝트 목표 (요약)`);
    for (const g of goals.slice(0, 5)) parts.push(`- ${g}`);
    parts.push('');
  }
  parts.push(`## 관련 기준 (선별 요약 · 전체 대화 아님)`);
  if (relDecisions.length) for (const d of relDecisions) parts.push(`- [결정] ${d}`);
  else parts.push('- (요청과 직접 겹치는 결정 없음)');
  parts.push('');
  parts.push(`## 미해결 사항`);
  if (relIssues.length) for (const i of relIssues) parts.push(`- [미해결] ${i}`);
  else parts.push('- 없음');
  parts.push('');
  parts.push(`## 관련 다음 작업`);
  if (relNext.length) for (const t of relNext) parts.push(`- [ ] ${t}`);
  else parts.push('- 없음');
  parts.push('');
  if (relConv.length) {
    parts.push(`## 관련 대화 발췌 (${relConv.length}건 · 각 400자 이내)`);
    for (const c of relConv) {
      const body = String(c.text).replace(/\s+/g, ' ').trim().slice(0, 400);
      parts.push(`- [${labelKo[c.tag] || c.tag}] (${c.where}) ${body}${String(c.text).length > 400 ? '…' : ''}`);
    }
    parts.push('');
  }
  parts.push(`## 작업 규칙`);
  parts.push(`- 담당 범위(${assignee.scope || '지정 범위'})만 작업합니다. 기준본 버전·해시를 유지합니다.`);
  parts.push(`- 실제 환자 정보·기관 내부문서·개인정보·API 키를 포함하거나 외부로 전송하지 않습니다.`);
  parts.push(`- 결과는 변경한 파일만 기존 경로 그대로 changed/ 폴더에 담아 ZIP으로 반환합니다.`);
  parts.push(`- 실행하거나 검증하지 않은 내용을 완료로 표기하지 않습니다. 검사 결과와 한계를 구분합니다.`);

  let text = parts.join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n… (분량 한도로 이하 생략)';
  const byteSize = new TextEncoder().encode(text).length;
  return {
    assignee: assignee.name,
    text,
    byteSize,
    over20MB: byteSize > PROMPT_SIZE_LIMIT,
    included: { decisions: relDecisions.length, issues: relIssues.length, next: relNext.length, conv: relConv.length }
  };
}

/** 20MB 초과 지시문 안내(발생 시 분리·복원). */
export function splitPromptNotice(p) {
  if (!p.over20MB) return null;
  return `지시문이 20MB를 초과합니다(${Math.round(p.byteSize / 1048576)}MB). 담당자 전달용 파일은 20MB 이하로 나눠 보내고, 결과 ZIP에는 원래 경로(changed/…)를 유지해 복원하세요.`;
}

export function filesFromConversationText(text) {
  return bytesToString(new TextEncoder().encode(text));
}
