// RES-Q AI Hub Mobile · JSON 기록 / 파일 포함 ZIP 백업·복원
// API 키는 앱이 저장하지 않으며 백업 대상에도 없다.
import { createProject, runWrite, dbGet, dbGetAll } from './db.js';
import { readZip, writeZip } from './zip.js';
import { uid, downloadBytes, readFileBytes, readFileText, fmtDate } from './core.js';
import { S, findDuplicateImport, loadProjects } from './state.js';

export const BACKUP_FORMAT = 'resq-ai-hub-backup';
export const BACKUP_VERSION = 1;

export function looksLikeBackupObject(obj) {
  return !!(obj && typeof obj === 'object' && obj.format === BACKUP_FORMAT);
}

export async function buildBackupObject() {
  const backupId = uid('bk');
  const record = {
    project: {
      title: S.project.title,
      createdAt: S.project.createdAt,
      updatedAt: S.project.updatedAt
    },
    data: JSON.parse(JSON.stringify(S.pd)),
    conversations: S.conversations.map(c => ({ ...c })),
    messages: S.messages.map(m => ({ ...m })),
    filesets: S.filesets.map(f => ({ ...f })),
    files: S.filesets.flatMap(fs => (fs.files || []).map(f => ({ setId: fs.id, path: f.path, sha256: f.sha256, size: f.size, stored: !!f.stored }))),
    snapshots: S.snapshots.map(x => ({ ...x })),
    prompts: S.prompts.map(x => ({ ...x })),
    logs: S.logs.slice(0, 80).map(x => ({ ...x }))
  };
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, backupId,
    exportedAt: new Date().toISOString(), app: 'RES-Q AI Hub', appVersion: '1.1.0',
    record
  };
}

export async function exportRecordJson() {
  if (!S.project) return null;
  const obj = await buildBackupObject();
  const name = `RESQ_Hub_${S.project.title}_기록_${fmtDate(Date.now())}.json`;
  downloadBytes(JSON.stringify(obj, null, 1), name, 'application/json');
  return { name, obj };
}

export async function exportBackupZip() {
  if (!S.project) return null;
  const obj = await buildBackupObject();
  const entries = [{ name: 'resq-backup.json', data: JSON.stringify(obj, null, 1) }];
  const missing = [];
  for (const fs of S.filesets) {
    for (const f of (fs.files || [])) {
      if (!f.stored) { missing.push({ ...f, setId: fs.id }); continue; }
      const rec = await dbGet('files', fs.id + '::' + f.path);
      if (rec && rec.data) {
        entries.push({ name: `files/${fs.id}/${f.path}`, data: new Uint8Array(rec.data) });
      } else missing.push({ ...f, setId: fs.id });
    }
  }
  const zip = await writeZip(entries);
  const name = `RESQ_Hub_${S.project.title}_백업_${fmtDate(Date.now())}.zip`;
  downloadBytes(zip, name, 'application/zip');
  return { name, missing, size: zip.length, backupId: obj.backupId };
}

function remapRestore(record) {
  // setId 재매핑 + convId/messageId 재발급으로 다른 프로젝트와의 키 충돌 방지
  const setMap = new Map();
  const convMap = new Map();
  for (const fs of record.filesets || []) {
    if (fs && fs.id) setMap.set(fs.id, uid('set'));
  }
  for (const c of record.conversations || []) {
    if (c && c.id) convMap.set(c.id, uid('conv'));
  }
  const mapSet = (id) => (id && setMap.has(id) ? setMap.get(id) : id);
  return { setMap, convMap, mapSet };
}

export async function restoreBackupObject(backup, fileMap = null) {
  if (!looksLikeBackupObject(backup)) throw new Error('RES-Q AI Hub 백업 형식이 아닙니다(format 불일치).');
  const record = backup.record;
  if (!record || typeof record !== 'object') throw new Error('백업 내용(record)이 비어 있습니다.');
  if (!backup.backupId) backup.backupId = uid('bk');

  const dup = await findDuplicateImport('backup', backup.backupId);
  if (dup) return { duplicate: dup };

  const pd = record.data && typeof record.data === 'object' ? JSON.parse(JSON.stringify(record.data)) : {};
  if (!Array.isArray(pd.imports)) pd.imports = [];
  pd.imports.push({ type: 'backup', fingerprint: backup.backupId, at: Date.now(), title: record.project && record.project.title ? record.project.title : (pd.info && pd.info.originTitle) || '복원 프로젝트' });
  if (!pd.info) pd.info = { isSummary: false, source: '백업 복원' };
  pd.info.restoredAt = Date.now();

  const title = (record.project && record.project.title) || (pd.info && (pd.info.originTitle || pd.info.title)) || '복원된 프로젝트';
  const { setMap, convMap, mapSet } = remapRestore(record);
  pd.activeSetId = pd.activeSetId ? mapSet(pd.activeSetId) : null;
  const { project } = await createProject({ title, data: pd });

  const filesMeta = Array.isArray(record.files) ? record.files : [];
  const filesets = (record.filesets || []).map(fs => ({
    ...fs, id: mapSet(fs.id), projectId: project.id,
    baseSetId: fs.baseSetId ? mapSet(fs.baseSetId) : fs.baseSetId,
    files: (fs.files || []).map(x => ({ ...x }))
  }));
  const snapshots = (record.snapshots || []).map(s => ({
    ...s, id: uid('snap'), projectId: project.id,
    beforeSetId: s.beforeSetId ? mapSet(s.beforeSetId) : s.beforeSetId,
    afterSetId: s.afterSetId ? mapSet(s.afterSetId) : s.afterSetId
  }));
  const conversations = (record.conversations || []).map(c => ({ ...c, id: convMap.get(c.id) || uid('conv'), projectId: project.id }));
  const messages = (record.messages || []).map(m => ({ ...m, id: uid('msg'), projectId: project.id, convId: convMap.get(m.convId) || m.convId }));
  const prompts = (record.prompts || []).map(p => ({ ...p, id: uid('prm'), projectId: project.id }));
  const logs = (record.logs || []).map(l => ({ ...l, id: uid('log'), projectId: project.id }));

  // pd 참조 재매핑(activeSetId는 createProject 전에 이미 매핑됨 — 다시 덮어쓰지 않는다)
  if (Array.isArray(pd.baselineHistory)) pd.baselineHistory = pd.baselineHistory.map(h => ({ ...h }));

  let restoredFiles = 0, missingFiles = 0;
  const fileRecords = [];
  for (const f of filesMeta) {
    const newSetId = mapSet(f.setId);
    const entryName = `files/${f.setId}/${f.path}`;
    let bytes = null;
    if (fileMap && fileMap[entryName]) bytes = fileMap[entryName];
    if (bytes && bytes.length) {
      restoredFiles++;
      fileRecords.push({
        id: newSetId + '::' + f.path, projectId: project.id, setId: newSetId, path: f.path,
        sha256: f.sha256, size: bytes.length, stored: true, data: bytes.slice().buffer
      });
    } else missingFiles++;
    // filesets 메타의 stored 갱신
    const fs = filesets.find(x => x.id === newSetId);
    if (fs) {
      const meta = (fs.files || []).find(x => x.path === f.path);
      if (meta) meta.stored = !!(bytes && bytes.length);
    }
  }

  await runWrite(project.id, 1, ['conversations', 'messages', 'files', 'filesets', 'snapshots', 'prompts', 'logs'], (ctx) => {
    for (const c of conversations) ctx.put('conversations', c);
    for (const m of messages) ctx.put('messages', m);
    for (const f of fileRecords) ctx.put('files', f);
    for (const fs of filesets) ctx.put('filesets', fs);
    for (const s of snapshots) ctx.put('snapshots', s);
    for (const p of prompts) ctx.put('prompts', p);
    for (const l of logs) ctx.put('logs', l);
  });
  await loadProjects();
  return {
    projectId: project.id, title,
    summary: {
      conversations: conversations.length, messages: messages.length,
      filesets: filesets.length, restoredFiles, missingFiles,
      snapshots: snapshots.length, prompts: prompts.length
    }
  };
}

export async function restoreBackupFromFile(file) {
  const name = (file && file.name) || '';
  if (/\.zip$/i.test(name)) {
    const bytes = await readFileBytes(file);
    const { map } = await readZip(bytes);
    const manifest = map['resq-backup.json'];
    if (!manifest) throw new Error('백업 ZIP이 아닙니다(resq-backup.json 없음). 프로젝트 결과 ZIP은 프로젝트의 [파일] 화면에서 등록하세요.');
    let obj;
    try { obj = JSON.parse(new TextDecoder().decode(manifest)); } catch (e) { throw new Error('백업 정의를 해석할 수 없습니다: ' + e.message); }
    return restoreBackupObject(obj, map);
  }
  if (/\.json$/i.test(name)) {
    const text = await readFileText(file);
    let obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error('JSON을 해석할 수 없습니다: ' + e.message); }
    if (!looksLikeBackupObject(obj)) throw new Error('RES-Q AI Hub 기록 백업 JSON이 아닙니다.');
    return restoreBackupObject(obj, null);
  }
  throw new Error('백업은 .zip 또는 .json 파일만 지원합니다.');
}
