// RES-Q AI Hub Mobile · 프로젝트 생성·01_RESQ_project.json 요약 가져오기
import { createProject, dbGetAll } from './db.js';
import { sha256Hex } from './sha256.js';
import { uid } from './core.js';
import { assigneesFromRoles } from './prompt.js';

export const SUMMARY_BADGE = '선별 요약이며 전체 대화가 아님 · 이 채팅과 자동 동기화되지 않음';

export function validateSummaryJson(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 'JSON 객체가 아닙니다.';
  if (!obj.baseline || typeof obj.baseline !== 'object') return 'RES-Q 프로젝트 요약 형식이 아닙니다(baseline 없음).';
  if (!Array.isArray(obj.openIssues)) return 'RES-Q 프로젝트 요약 형식이 아닙니다(openIssues 없음).';
  if (!Array.isArray(obj.decisions)) return 'RES-Q 프로젝트 요약 형식이 아닙니다(decisions 없음).';
  if (!Array.isArray(obj.next)) return 'RES-Q 프로젝트 요약 형식이 아닙니다(next 없음).';
  if (!obj.title || typeof obj.title !== 'string') return 'RES-Q 프로젝트 요약 형식이 아닙니다(title 없음).';
  return null;
}

export function looksLikeSummaryJson(obj) {
  return !!(obj && typeof obj === 'object' && obj.baseline && Array.isArray(obj.openIssues) && (Array.isArray(obj.decisions) || Array.isArray(obj.next)));
}

export function looksLikeChatGptJson(obj) {
  if (Array.isArray(obj) && obj.some(c => c && (c.mapping || Array.isArray(c.messages)))) return true;
  return !!(obj && typeof obj === 'object' && Array.isArray(obj.conversations));
}

export function mapSummaryToProjectData(obj) {
  const baseline = obj.baseline || {};
  const roles = obj.roles && typeof obj.roles === 'object' ? { ...obj.roles } : {};
  return {
    info: {
      isSummary: true,
      badgeText: SUMMARY_BADGE,
      asOf: obj.asOf || '',
      source: obj.source || '',
      schemaVersion: obj.schemaVersion || 1,
      originId: obj.id || '',
      originTitle: obj.title,
      importedAt: Date.now(),
      importedFrom: '01_RESQ_project.json'
    },
    baseline: {
      version: baseline.version || '미등록',
      build: baseline.build || '',
      file: baseline.file || '',
      sha256: baseline.sha256 || '',
      indexSha256: baseline.indexSha256 || '',
      status: baseline.status || '',
      declaredFromJson: true
    },
    goals: Array.isArray(obj.goals) ? obj.goals.map(String) : [],
    items: (obj.decisions || []).map(t => ({ id: uid('item'), text: String(t), label: 'decision', createdAt: Date.now(), source: '01_RESQ_project.json' })),
    openIssues: (obj.openIssues || []).map(o => ({
      id: String(o.id || uid('issue')), status: String(o.status || '미해결'), note: String(o.note || ''),
      label: 'unverified', resolved: false, evidence: null, resolvedAt: null
    })),
    nextTasks: (obj.next || []).map(t => ({ id: uid('task'), text: String(t), done: false, createdAt: Date.now(), doneAt: null })),
    roles,
    assignees: assigneesFromRoles(roles),
    baselineHistory: [],
    issueHistory: [],
    imports: [],
    activeSetId: null
  };
}

/** 01_RESQ_project.json 텍스트를 새 프로젝트로 가져온다. fingerprint 중복은 호출자가 먼저 검사. */
export async function importSummaryProject(text, fileName, fingerprint) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error('JSON을 해석할 수 없습니다: ' + e.message); }
  const err = validateSummaryJson(obj);
  if (err) throw new Error(err);
  const data = mapSummaryToProjectData(obj);
  const fp = fingerprint || await sha256Hex(text);
  data.imports.push({ type: 'project-json', fingerprint: fp, at: Date.now(), title: obj.title, sourceName: fileName || '01_RESQ_project.json' });
  const { project } = await createProject({ title: obj.title, data });
  return { project, data };
}

export async function createBlankProject({ title, version, build }) {
  if (!title || !String(title).trim()) throw new Error('프로젝트 이름을 입력하세요.');
  const t = String(title).trim().slice(0, 120);
  const data = {
    info: { isSummary: false, source: '직접 생성', importedAt: Date.now() },
    baseline: {
      version: String(version || '').trim() || '미등록',
      build: String(build || '').trim(),
      file: '', sha256: '', indexSha256: '',
      status: version ? '기준본 파일 미등록' : ''
    },
    goals: [], items: [], openIssues: [],
    nextTasks: [],
    roles: {},
    assignees: assigneesFromRoles({}),
    baselineHistory: [], issueHistory: [],
    imports: [{ type: 'new-project', fingerprint: uid('np'), at: Date.now(), title: t }],
    activeSetId: null
  };
  const { project } = await createProject({ title: t, data });
  return { project, data };
}

export async function listProjects() { return dbGetAll('projects'); }
