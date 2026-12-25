// RES-Q AI Hub Mobile · 파일 세트 해시·비교·병합 도우미
import { listZipEntries, inflateEntry, ZIP_LIMITS, ZipError } from './zip.js';
import { sha256Hex } from './sha256.js';
import { bytesToString, isTextPath, lineDiffSummary, STORE_FILE_BYTE_LIMIT, STORE_SET_TOTAL_LIMIT } from './core.js';

/** ZIP에서 파일 세트 읽기(경로 접두사 정리 포함). 반환 {files:[{path,size,sha256,data}], zipSha256, prefix} */
export async function readSetFromZip(zipBytes, opts = {}) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const { entries } = listZipEntries(bytes, opts);
  const zipSha256 = await sha256Hex(bytes);
  let retained = 0, expanded = 0;
  const cap = opts.limits?.maxTotalUncompressed ?? ZIP_LIMITS.maxTotalUncompressed;
  if (opts.compact) entries.sort((a,b) => Number(isTextPath(b.name)) - Number(isTextPath(a.name)));
  if (!entries.length) throw new ZipError('EMPTY', 'ZIP에 파일이 없습니다.');
  let names = entries.map(e => e.name);
  let prefix = '';
  // changed/ 폴더 우선(PC 규칙), 없으면 단일 최상위 폴더 + 내부 index.html
  if (names.every(n => n.startsWith('changed/'))) prefix = 'changed/';
  else {
    const firstSeg = names[0].split('/')[0];
    if (firstSeg && names.every(n => n.startsWith(firstSeg + '/')) && names.some(n => n === firstSeg + '/index.html')) prefix = firstSeg + '/';
  }
  const files = [];
  for (const e of entries) {
    let path = e.name;
    if (prefix && path.startsWith(prefix)) path = path.slice(prefix.length);
    path = path.replace(/^\/+/, '');
    if (!path) continue;
    const data = await inflateEntry(bytes, e, opts);
    const size = data.length;
    expanded += size;
    if (expanded > cap) throw new ZipError('BOMB', '전체 압축 해제 한도 초과');
    const sha256 = await sha256Hex(data);
    const keep = !opts.compact || fits(size, retained);
    if (keep) retained += size;
    files.push({ path, size, sha256, data: keep ? data : null });
    if (opts.onProgress) {
      opts.onProgress(files.length, entries.length);
      if (files.length % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  if (!files.length) throw new ZipError('EMPTY', 'ZIP에 사용할 파일이 없습니다.');
  return { files, zipSha256, prefix };
}

export function setHashFromFiles(files) {
  const lines = files.map(f => f.path + '\t' + f.sha256 + '\t' + f.size).sort().join('\n');
  return sha256Hex(lines);
}

export async function setHash(files) { return setHashFromFiles(files); }

/** 파일 바이트 보관 정책: 작은 파일만 기기에 보관, 대용량은 해시만 두고 재첨부 안내 */
function fits(size, total) {
  return size <= STORE_FILE_BYTE_LIMIT && total + size <= STORE_SET_TOTAL_LIMIT;
}
export function indexHash(files) {
  return files.find(f => f.path === 'index.html')?.sha256 || '';
}
export function planStorage(files) {
  let total = 0;
  const out = [];
  for (const f of files) {
    const canStore = f.data !== null && fits(f.size, total);
    if (canStore) total += f.size;
    out.push({ ...f, stored: canStore });
  }
  return out;
}

/** 기준 세트 대비 결과 세트 비교. files: [{path, sha256, size}] */
export function diffSets(baseFiles, resultFiles) {
  const baseMap = new Map((baseFiles || []).map(f => [f.path, f]));
  const resMap = new Map((resultFiles || []).map(f => [f.path, f]));
  const added = [], modified = [], unchanged = [], deleted = [];
  for (const [path, rf] of resMap) {
    const bf = baseMap.get(path);
    if (!bf) added.push({ path, newFile: rf });
    else if (bf.sha256 !== rf.sha256) modified.push({ path, baseFile: bf, newFile: rf });
    else unchanged.push({ path, file: rf });
  }
  for (const [path, bf] of baseMap) {
    if (!resMap.has(path)) deleted.push({ path, baseFile: bf });
  }
  added.sort((a, b) => a.path.localeCompare(b.path));
  modified.sort((a, b) => a.path.localeCompare(b.path));
  deleted.sort((a, b) => a.path.localeCompare(b.path));
  unchanged.sort((a, b) => a.path.localeCompare(b.path));
  return {
    added, modified, deleted, unchanged,
    hasChanges: added.length + modified.length + deleted.length > 0
  };
}

/** 두 파일 내용 비교(텍스트면 라인 diff, 아니면 크기·해시 안내) */
export function makeFileDiffPreview(path, baseBytes, resultBytes) {
  if (baseBytes == null || resultBytes == null) return { type: 'nobytes' };
  if (!isTextPath(path)) return { type: 'binary', baseSize: baseBytes.length, resultSize: resultBytes.length };
  const a = bytesToString(baseBytes);
  const b = bytesToString(resultBytes);
  if (a.length > 500000 || b.length > 500000) {
    return { type: 'toolarge', baseSize: baseBytes.length, resultSize: resultBytes.length };
  }
  const s = lineDiffSummary(a, b);
  return { type: 'text', ...s };
}

/** 여러 결과 세트 병합 계획: 충돌(같은 경로를 서로 다르게 수정) 탐지 */
export function detectConflicts(baseFiles, resultSets) {
  // resultSets: [{id, name, files:[{path,sha256,size}]}]
  const baseMap = new Map((baseFiles || []).map(f => [f.path, f]));
  const seen = new Map(); // path -> Map(sha -> [result names])
  const conflicts = [];
  for (const rs of resultSets) {
    for (const f of rs.files) {
      const bf = baseMap.get(f.path);
      if (bf && bf.sha256 === f.sha256) continue; // 변경 없음
      if (!seen.has(f.path)) seen.set(f.path, new Map());
      const m = seen.get(f.path);
      if (!m.has(f.sha256)) m.set(f.sha256, []);
      m.get(f.sha256).push(rs.name || rs.id);
    }
  }
  for (const [path, m] of seen) {
    if (m.size > 1) conflicts.push({ path, variants: Array.from(m.entries()).map(([sha, names]) => ({ sha, names })) });
  }
  return conflicts;
}

export function textPreview(bytes, maxChars = 6000) {
  const s = bytesToString(bytes);
  return s.length > maxChars ? s.slice(0, maxChars) + '\n… (이하 ' + (s.length - maxChars) + '자 생략)' : s;
}
