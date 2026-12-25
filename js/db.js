// RES-Q AI Hub Mobile · IndexedDB 저장소
// 프로젝트별 projectId로 모든 레코드를 격리한다. 쓰기는 트랜잭션 oncomplete 확인 후에만 성공.

export const DB_NAME = 'resq_ai_hub';
export const DB_VERSION = 1;

export const STORES = {
  projects: { keyPath: 'id' },
  meta: { keyPath: 'key' },
  projectData: { keyPath: ['projectId', 'key'], index: { projectId: 'projectId' } },
  conversations: { keyPath: 'id', index: { projectId: 'projectId' } },
  messages: { keyPath: 'id', index: { projectId: 'projectId' } },
  files: { keyPath: 'id', index: { projectId: 'projectId' } },
  filesets: { keyPath: 'id', index: { projectId: 'projectId' } },
  snapshots: { keyPath: 'id', index: { projectId: 'projectId' } },
  prompts: { keyPath: 'id', index: { projectId: 'projectId' } },
  logs: { keyPath: 'id', index: { projectId: 'projectId' } }
};

export const PROJECT_STORES = ['conversations', 'messages', 'files', 'filesets', 'snapshots', 'prompts', 'logs', 'projectData'];

export class DbError extends Error {
  constructor(code, message, cause) { super(message); this.name = 'DbError'; this.code = code; if (cause) this.cause = cause; }
}

export class ConflictError extends Error {
  constructor(actualRev) { super('다른 탭에서 프로젝트가 변경되었습니다 (저장소 rev ' + actualRev + ').'); this.name = 'ConflictError'; this.code = 'CONFLICT'; this.actualRev = actualRev; }
}

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new DbError('NO_IDB', '이 브라우저에서는 IndexedDB를 사용할 수 없습니다.')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(new DbError('OPEN_FAIL', '로컬 저장소를 열지 못했습니다: ' + e.message, e)); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, def] of Object.entries(STORES)) {
        let store;
        if (!db.objectStoreNames.contains(name)) {
          store = db.createObjectStore(name, { keyPath: def.keyPath });
        } else store = req.transaction.objectStore(name);
        if (def.index) {
          for (const [idxName, keyPath] of Object.entries(def.index)) {
            if (!store.indexNames.contains(idxName)) store.createIndex(idxName, keyPath, { unique: false });
          }
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(new DbError('OPEN_FAIL', '로컬 저장소를 열지 못했습니다: ' + (req.error && req.error.message ? req.error.message : '알 수 없는 오류'), req.error)); };
    req.onblocked = () => { /* 다른 탭이 닫히면 진행 */ };
  });
  return dbPromise;
}

export function resetOpenState() { dbPromise = null; }

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new DbError('REQ_FAIL', '저장소 요청 실패'));
  });
}

export async function dbGet(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  const r = await reqP(tx.objectStore(store).get(key));
  return r;
}

export async function dbGetAll(store) {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqP(tx.objectStore(store).getAll());
}

export async function dbGetByProject(store, projectId) {
  const db = await openDB();
  const tx = db.transaction(store, 'readonly');
  return reqP(tx.objectStore(store).index('projectId').getAll(IDBKeyRange.only(projectId)));
}

export async function dbGetAllProjectData(projectId) {
  const rows = await dbGetByProject('projectData', projectId);
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/** 프로젝트 생성(초기 rev 1). 프로젝트 레코드와 초기 projectData를 한 트랜잭션으로. */
export async function createProject({ title, data = {} }) {
  const db = await openDB();
  const id = 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  const now = Date.now();
  const project = { id, title: String(title || '새 프로젝트').slice(0, 120), createdAt: now, updatedAt: now, rev: 1, lastOpenedAt: now };
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    let tx;
    try { tx = db.transaction(['projects', 'projectData'], 'readwrite'); } catch (e) { fail(new DbError('TX_FAIL', '프로젝트를 만들지 못했습니다: ' + e.message, e)); return; }
    tx.oncomplete = () => { if (!settled) { settled = true; resolve({ project, data }); } };
    tx.onabort = tx.onerror = () => fail(tx.error || new DbError('TX_ABORT', '프로젝트 생성이 중단되었습니다'));
    try {
      tx.objectStore('projects').put(project);
      const pds = tx.objectStore('projectData');
      for (const [k, v] of Object.entries(data)) pds.put({ projectId: id, key: k, value: v });
    } catch (e) { try { tx.abort(); } catch (_) { /* ignore */ } fail(e); }
  });
}

/** 프로젝트 삭제 + 모든 하위 레코드 삭제 */
export async function deleteProject(projectId) {
  const db = await openDB();
  const stores = ['projects', ...PROJECT_STORES];
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => { if (!settled) { settled = true; resolve(); } };
    tx.onabort = tx.onerror = () => fail(tx.error || new DbError('TX_ABORT', '프로젝트 삭제가 중단되었습니다'));
    try {
      tx.objectStore('projects').delete(projectId);
      for (const s of PROJECT_STORES) {
        const src = tx.objectStore(s);
        const idx = src.index('projectId');
        const cur = idx.openCursor(IDBKeyRange.only(projectId));
        cur.onsuccess = () => { const c = cur.result; if (c) { c.delete(); c.continue(); } };
      }
    } catch (e) { try { tx.abort(); } catch (_) { /* ignore */ } fail(e); }
  });
}

/**
 * 프로젝트 변경 트랜잭션.
 * - 기대 rev와 저장소 rev가 다르면 ConflictError(덮어쓰기 차단)
 * - mutate({tx, project, newRev, putProjectData, put})에서 동기적으로 IDB 요청 예약
 * - tx.oncomplete에서만 resolve
 */
export async function runWrite(projectId, expectedRev, storeNames, mutate) {
  const db = await openDB();
  const names = Array.from(new Set(['projects', ...storeNames]));
  return new Promise((resolve, reject) => {
    let settled = false;
    let newRev = null, projectRef = null;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    let tx;
    try { tx = db.transaction(names, 'readwrite'); } catch (e) { fail(new DbError('TX_FAIL', '저장 트랜잭션을 열지 못했습니다: ' + e.message, e)); return; }
    tx.oncomplete = () => { if (!settled) { settled = true; resolve({ rev: newRev, project: projectRef, updatedAt: projectRef ? projectRef.updatedAt : Date.now() }); } };
    tx.onabort = tx.onerror = () => fail(tx.error || new DbError('TX_ABORT', '저장 트랜잭션이 중단되었습니다'));
    let getReq;
    try { getReq = tx.objectStore('projects').get(projectId); } catch (e) { fail(e); return; }
    getReq.onerror = () => { const e = getReq.error || new DbError('READ_FAIL', '프로젝트를 읽지 못했습니다'); try { tx.abort(); } catch (_) { /* ignore */ } fail(e); };
    getReq.onsuccess = () => {
      const project = getReq.result;
      if (!project) { try { tx.abort(); } catch (_) { /* ignore */ } fail(new DbError('NOT_FOUND', '프로젝트를 찾을 수 없습니다.')); return; }
      if (expectedRev != null && project.rev !== expectedRev) {
        try { tx.abort(); } catch (_) { /* ignore */ }
        fail(new ConflictError(project.rev));
        return;
      }
      newRev = project.rev + 1;
      const ctx = {
        tx, project, newRev,
        put: (storeName, record) => tx.objectStore(storeName).put(record),
        putPd: (key, value) => tx.objectStore('projectData').put({ projectId, key, value }),
        del: (storeName, key) => tx.objectStore(storeName).delete(key)
      };
      try { mutate(ctx); } catch (e) { try { tx.abort(); } catch (_) { /* ignore */ } fail(e); return; }
      project.rev = newRev;
      project.updatedAt = Date.now();
      projectRef = project;
      try { tx.objectStore('projects').put(project); } catch (e) { try { tx.abort(); } catch (_) { /* ignore */ } fail(e); }
    };
  });
}

export async function getMeta(key) {
  const r = await dbGet('meta', key);
  return r ? r.value : undefined;
}

export async function setMeta(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    let settled = false;
    const tx = db.transaction('meta', 'readwrite');
    tx.oncomplete = () => { if (!settled) { settled = true; resolve(); } };
    tx.onabort = tx.onerror = () => { if (!settled) { settled = true; reject(tx.error || new DbError('TX_ABORT', '메타 저장 실패')); } };
    try { tx.objectStore('meta').put({ key, value }); } catch (e) { try { tx.abort(); } catch (_) { /* ignore */ } reject(e); }
  });
}
