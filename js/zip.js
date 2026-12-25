// RES-Q AI Hub Mobile · 순수 JS ZIP 엔진 (외부 라이브러리 없음)
// - store(0) / deflate(8) 읽기·쓰기
// - 읽기: DecompressionStream('deflate-raw') 우선 + 순수 JS inflate 폴백
// - 쓰기: CompressionStream('deflate-raw') 우선 + store(비압축) 폴백
// - UTF-8 한글 파일명(플래그 비트 11), 비플래그 시 UTF-8→EUC-KR 시도
// - 경로 이탈(../, 절대경로, 드라이브, 제어문자), 중복 엔트리, 암호화,
//   과도한 압축 해제(헤더 선언값 + 실제 해제량 이중 차단) 거부
// - CRC-32 검증

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

export const ZIP_LIMITS = {
  maxEntries: 2500,
  maxEntryUncompressed: 64 * 1024 * 1024,   // 엔트리 1개 선언 해제 한도
  maxTotalUncompressed: 150 * 1024 * 1024,  // 전체 선언 해제 한도
  maxCompressionRatio: 1000,                // 1MB 초과 엔트리의 선언 해제/압축 비율 한도(기본)
  maxCompressionRatioLarge: 200,            // 16MB 초과 엔트리의 비율 한도(더 엄격)
  maxInputBytes: 128 * 1024 * 1024           // 입력 ZIP 크기 한도
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const utf8Decoder = new TextDecoder('utf-8');
let legacyDecoder = null;
try { legacyDecoder = new TextDecoder('euc-kr'); } catch (e) { legacyDecoder = null; }

function decodeName(bytes, utf8Flag) {
  if (utf8Flag) return utf8Decoder.decode(bytes);
  const u = utf8Decoder.decode(bytes);
  if (!u.includes('\uFFFD')) return u;
  if (legacyDecoder) {
    try {
      const k = legacyDecoder.decode(bytes);
      if (!k.includes('\uFFFD')) return k;
    } catch (e) { /* ignore */ }
  }
  return u;
}

/** 엔트리 이름 검증. 문제 있으면 사유 문자열, 정상이면 null. */
export function validateEntryName(rawName) {
  if (typeof rawName !== 'string' || !rawName.length) return '빈 파일 이름';
  if (rawName.length > 300) return '파일 이름이 너무 깁니다(300자 초과)';
  if (/[\x00-\x1f\x7f]/.test(rawName)) return '파일 이름에 제어 문자가 있습니다';
  const name = rawName.replace(/\\/g, '/');
  if (name.startsWith('/')) return '절대경로 엔트리 금지';
  if (/^[A-Za-z]:/.test(name)) return '드라이브 경로 엔트리 금지';
  const parts = name.split('/');
  for (const p of parts) {
    if (p === '..') return '상위 경로 이탈(..) 엔트리 금지';
    if (p === '.' ) return '현재 경로(.) 엔트리 금지';
    if (p === '') return '빈 경로 구간 엔트리 금지';
    if (p === '__proto__' || p === 'constructor' || p === 'prototype') return '예약된 이름 엔트리 금지';
  }
  return null;
}

function u16(dv, off) { return dv.getUint16(off, true); }
function u32(dv, off) { return dv.getUint32(off, true); }

function findEocd(bytes, dv) {
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const commentLen = u16(dv, i + 20);
      if (i + 22 + commentLen <= bytes.length) return i;
    }
  }
  return -1;
}

/** 중앙 디렉터리만 읽어 엔트리 목록을 만든다(압축 해제 전 사전 차단). */
export function listZipEntries(input, options = {}) {
  const limits = { ...ZIP_LIMITS, ...(options.limits || {}) };
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > limits.maxInputBytes) throw new ZipError('TOO_LARGE', '입력 ZIP 한도 ' + limits.maxInputBytes / 1048576 + ' MiB를 초과했습니다.');
  if (bytes.length < 22) throw new ZipError('CORRUPT', '손상된 ZIP입니다(헤더가 너무 짧음)');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(bytes, dv);
  if (eocd < 0) throw new ZipError('CORRUPT', '손상된 ZIP입니다(중앙 디렉터리 끝을 찾을 수 없음)');
  const diskNo = u16(dv, eocd + 4), cdDisk = u16(dv, eocd + 6);
  const diskEntries = u16(dv, eocd + 8), totalEntries = u16(dv, eocd + 10);
  const cdSize = u32(dv, eocd + 12), cdOffset = u32(dv, eocd + 16);
  if (diskNo !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) throw new ZipError('MULTI_DISK', '분할 ZIP은 지원하지 않습니다');
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('ZIP64', 'ZIP64 형식은 지원하지 않습니다');
  if (totalEntries > limits.maxEntries) throw new ZipError('TOO_MANY', 'ZIP 엔트리 수가 한도(' + limits.maxEntries + ')를 초과했습니다');
  if (cdOffset + cdSize > bytes.length || cdOffset > eocd) throw new ZipError('CORRUPT', '손상된 ZIP입니다(중앙 디렉터리 위치 오류)');

  const entries = [];
  const seen = new Set();
  let p = cdOffset, totalUncomp = 0, totalComp = 0, count = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > cdOffset + cdSize) throw new ZipError('CORRUPT', '손상된 ZIP입니다(중앙 디렉터리 항목 잘림)');
    if (u32(dv, p) !== 0x02014b50) throw new ZipError('CORRUPT', '손상된 ZIP입니다(중앙 디렉터리 서명 오류)');
    const flags = u16(dv, p + 8);
    const method = u16(dv, p + 10);
    const crc = u32(dv, p + 16);
    const compSize = u32(dv, p + 20);
    const uncompSize = u32(dv, p + 24);
    const nameLen = u16(dv, p + 28), extraLen = u16(dv, p + 30), commentLen = u16(dv, p + 32);
    const localOffset = u32(dv, p + 42);
    const nameStart = p + 46;
    if (nameStart + nameLen + extraLen + commentLen > cdOffset + cdSize) throw new ZipError('CORRUPT', '손상된 ZIP입니다(이름 길이 오류)');
    const rawNameBytes = bytes.subarray(nameStart, nameStart + nameLen);
    const rawName = decodeName(rawNameBytes, (flags & 0x0800) !== 0);
    p = nameStart + nameLen + extraLen + commentLen;
    count++;

    if (flags & 0x0001) throw new ZipError('ENCRYPTED', '암호화된 ZIP 엔트리는 지원하지 않습니다: ' + rawName);
    if (method !== 0 && method !== 8) throw new ZipError('METHOD', '지원하지 않는 압축 방식(' + method + ')입니다: ' + rawName);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) throw new ZipError('ZIP64', 'ZIP64 형식은 지원하지 않습니다');

    const isDir = rawName.endsWith('/');
    if (!isDir) {
      const nameErr = validateEntryName(rawName);
      if (nameErr) throw new ZipError('UNSAFE_PATH', '안전하지 않은 경로 엔트리 차단 — ' + nameErr + ': ' + rawName.slice(0, 120));
    }
    // macOS 메타데이터는 조용히 건너뛴다.
    if (isDir || rawName.startsWith('__MACOSX/')) {
      // 디렉터리/메타 엔트리도 크기 검사에는 포함하지 않음
      continue;
    }
    const normName = rawName.replace(/\\/g, '/');
    if (seen.has(normName)) throw new ZipError('DUPLICATE', '중복 엔트리 차단: ' + normName.slice(0, 120));
    seen.add(normName);

    if (uncompSize > limits.maxEntryUncompressed) {
      throw new ZipError('BOMB', '압축 해제 폭탄 의심 — 엔트리 하나의 선언 크기(' + Math.round(uncompSize / 1048576) + 'MB)가 한도를 초과했습니다: ' + normName.slice(0, 120));
    }
    totalUncomp += uncompSize;
    totalComp += compSize;
    if (totalUncomp > limits.maxTotalUncompressed) {
      throw new ZipError('BOMB', '압축 해제 폭탄 의심 — 전체 선언 해제 크기(' + Math.round(totalUncomp / 1048576) + 'MB)가 한도를 초과했습니다');
    }
    if (uncompSize > 1024 * 1024) {
      const ratio = compSize === 0 ? Infinity : uncompSize / compSize;
      const ratioLimit = uncompSize > 16 * 1024 * 1024 ? limits.maxCompressionRatioLarge : limits.maxCompressionRatio;
      if (ratio > ratioLimit) {
        throw new ZipError('BOMB', '압축 해제 폭탄 의심 — 압축률이 비정상적으로 높습니다(선언 ' + Math.round(uncompSize / 1048576) + 'MB / 압축 ' + Math.max(1, Math.round(compSize / 1024)) + 'KB): ' + normName.slice(0, 120));
      }
    }
    if (compSize === 0 && uncompSize > 0) throw new ZipError('CORRUPT', '손상된 ZIP입니다(압축 데이터 없음): ' + normName.slice(0, 120));

    // 로컬 헤더 검사
    if (localOffset + 30 > bytes.length || u32(dv, localOffset) !== 0x04034b50) {
      throw new ZipError('CORRUPT', '손상된 ZIP입니다(로컬 헤더 오류): ' + normName.slice(0, 120));
    }
    const lFlags = u16(dv, localOffset + 6), lMethod = u16(dv, localOffset + 8);
    const lNameLen = u16(dv, localOffset + 26), lExtraLen = u16(dv, localOffset + 28);
    if (lMethod !== method) throw new ZipError('CORRUPT', '손상된 ZIP입니다(압축 방식 불일치): ' + normName.slice(0, 120));
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) throw new ZipError('CORRUPT', '손상된 ZIP입니다(파일 데이터 잘림): ' + normName.slice(0, 120));
    entries.push({
      name: normName, rawName, flags, lFlags, method, crc, compSize, uncompSize, dataStart, dataEnd, localOffset
    });
  }
  if (count > limits.maxEntries) throw new ZipError('TOO_MANY', 'ZIP 엔트리 수가 한도를 초과했습니다');
  return { entries, totalUncompressed: totalUncomp, totalCompressed: totalComp, limits };
}

// ---------------------------------------------------------------------------
// 순수 JS raw DEFLATE(inflate) 폴백 — RFC 1951
// ---------------------------------------------------------------------------
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildTree(lengths) {
  const counts = new Array(16).fill(0);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (l < 0 || l > 15) throw new ZipError('CORRUPT', '손상된 압축 데이터(허프만 길이 오류)');
    if (l) counts[l]++;
  }
  const offs = new Array(16).fill(0);
  for (let i = 1; i < 15; i++) offs[i + 1] = offs[i] + counts[i];
  const symbols = new Array(lengths.length).fill(0);
  const cur = offs.slice();
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[cur[lengths[s]]++] = s;
  return { counts, symbols };
}

let fixedLitTree = null, fixedDistTree = null;
function getFixedTrees() {
  if (!fixedLitTree) {
    const lit = new Array(288);
    for (let i = 0; i < 288; i++) lit[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
    fixedLitTree = buildTree(lit);
    fixedDistTree = buildTree(new Array(32).fill(5));
  }
  return [fixedLitTree, fixedDistTree];
}

/** 순수 JS raw-deflate 해제. maxOut 바이트를 넘으면 ZipError('BOMB'). */
export function inflateRaw(input, maxOut = ZIP_LIMITS.maxEntryUncompressed) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let pos = 0, bitBuf = 0, bitCnt = 0;
  function bits(n) {
    while (bitCnt < n) {
      if (pos >= bytes.length) throw new ZipError('CORRUPT', '손상된 압축 데이터(예상보다 일찍 끝남)');
      bitBuf |= bytes[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  }
  let outBuf = new Uint8Array(Math.min(maxOut, 65536));
  let outLen = 0;
  function ensure(n) {
    if (outLen + n > maxOut) throw new ZipError('BOMB', '압축 해제 폭탄 차단 — 실제 해제량이 한도(' + maxOut + '바이트)를 초과했습니다');
    if (outLen + n > outBuf.length) {
      let cap = outBuf.length || 1;
      while (cap < outLen + n) cap = Math.min(maxOut, cap * 2);
      const nb = new Uint8Array(cap);
      nb.set(outBuf.subarray(0, outLen));
      outBuf = nb;
    }
  }
  function decodeSym(tree) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= bits(1);
      const count = tree.counts[len];
      if (code - count < first) {
        const idx = index + (code - first);
        if (idx >= tree.symbols.length || tree.symbols[idx] === undefined) throw new ZipError('CORRUPT', '손상된 압축 데이터(허프만 코드 오류)');
        return tree.symbols[idx];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new ZipError('CORRUPT', '손상된 압축 데이터(허프만 코드 초과)');
  }
  let final = 0;
  do {
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0; // 바이트 경계 정렬
      if (pos + 4 > bytes.length) throw new ZipError('CORRUPT', '손상된 압축 데이터(저장 블록 헤더 잘림)');
      const len = bytes[pos] | (bytes[pos + 1] << 8);
      const nlen = bytes[pos + 2] | (bytes[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new ZipError('CORRUPT', '손상된 압축 데이터(저장 블록 길이 오류)');
      if (pos + len > bytes.length) throw new ZipError('CORRUPT', '손상된 압축 데이터(저장 블록 잘림)');
      ensure(len);
      outBuf.set(bytes.subarray(pos, pos + len), outLen);
      outLen += len; pos += len;
    } else if (type === 1 || type === 2) {
      let litTree, distTree;
      if (type === 1) {
        [litTree, distTree] = getFixedTrees();
      } else {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        if (hlit > 286 || hdist > 30) throw new ZipError('CORRUPT', '손상된 압축 데이터(동적 테이블 크기 오류)');
        const clLens = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
        const clTree = buildTree(clLens);
        const lens = [];
        while (lens.length < hlit + hdist) {
          const sym = decodeSym(clTree);
          if (sym < 16) lens.push(sym);
          else if (sym === 16) {
            if (!lens.length) throw new ZipError('CORRUPT', '손상된 압축 데이터(반복 참조 오류)');
            const prev = lens[lens.length - 1];
            const rep = 3 + bits(2);
            for (let i = 0; i < rep; i++) lens.push(prev);
          } else if (sym === 17) {
            const rep = 3 + bits(3);
            for (let i = 0; i < rep; i++) lens.push(0);
          } else if (sym === 18) {
            const rep = 11 + bits(7);
            for (let i = 0; i < rep; i++) lens.push(0);
          } else throw new ZipError('CORRUPT', '손상된 압축 데이터(코드 길이 기호 오류)');
          if (lens.length > hlit + hdist) throw new ZipError('CORRUPT', '손상된 압축 데이터(코드 길이 초과)');
        }
        litTree = buildTree(lens.slice(0, hlit));
        distTree = buildTree(lens.slice(hlit));
      }
      for (;;) {
        const sym = decodeSym(litTree);
        if (sym < 256) { ensure(1); outBuf[outLen++] = sym; }
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li >= 29) throw new ZipError('CORRUPT', '손상된 압축 데이터(길이 기호 초과)');
          const len = LEN_BASE[li] + (LEN_EXTRA[li] ? bits(LEN_EXTRA[li]) : 0);
          const ds = decodeSym(distTree);
          if (ds >= 30) throw new ZipError('CORRUPT', '손상된 압축 데이터(거리 기호 초과)');
          const dist = DIST_BASE[ds] + (DIST_EXTRA[ds] ? bits(DIST_EXTRA[ds]) : 0);
          if (dist > outLen || dist <= 0) throw new ZipError('CORRUPT', '손상된 압축 데이터(거리 참조 오류)');
          ensure(len);
          for (let i = 0; i < len; i++) { outBuf[outLen] = outBuf[outLen - dist]; outLen++; }
        }
      }
    } else {
      throw new ZipError('CORRUPT', '손상된 압축 데이터(블록 형식 오류)');
    }
  } while (!final);
  return outBuf.slice(0, outLen);
}

async function inflateWithStream(comp, maxOut) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = (async () => { await writer.write(comp); await writer.close(); })();
  writePromise.catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxOut) {
        try { await reader.cancel(); } catch (e) { /* ignore */ }
        throw new ZipError('BOMB', '압축 해제 폭탄 차단 — 실제 해제량이 한도(' + maxOut + '바이트)를 초과했습니다');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ZipError) throw e;
    throw new ZipError('CORRUPT', '손상된 압축 데이터: ' + (e && e.message ? e.message : e));
  }
  try { await writePromise; } catch (e) { /* reader error already surfaced */ }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/** 엔트리 하나 해제. method 0/8. 한도 초과·CRC 불일치 거부. */
export async function inflateEntry(bytes, entry, opts = {}) {
  const maxOut = Math.min(entry.uncompSize, opts.maxOut != null ? opts.maxOut : ZIP_LIMITS.maxEntryUncompressed);
  if (entry.uncompSize > maxOut) throw new ZipError('BOMB', '압축 해제 폭탄 차단 — 선언 해제 크기가 한도를 초과했습니다');
  const comp = bytes.subarray(entry.dataStart, entry.dataEnd);
  let out;
  if (entry.method === 0) {
    if (comp.length !== entry.uncompSize) throw new ZipError('CORRUPT', '손상된 ZIP입니다(비압축 크기 불일치): ' + entry.name.slice(0, 120));
    out = comp.slice();
  } else if (entry.method === 8) {
    if (opts.forceFallback || typeof DecompressionStream === 'undefined') {
      out = inflateRaw(comp, maxOut);
    } else {
      try {
        out = await inflateWithStream(comp, maxOut);
      } catch (e) {
        if (e instanceof ZipError && e.code === 'BOMB') throw e;
        if (opts.noFallback) throw e;
        out = inflateRaw(comp, maxOut);
      }
    }
  } else {
    throw new ZipError('METHOD', '지원하지 않는 압축 방식: ' + entry.method);
  }
  if (out.length !== entry.uncompSize) throw new ZipError('CORRUPT', '손상된 ZIP입니다(해제 크기 불일치): ' + entry.name.slice(0, 120));
  const c = crc32(out);
  if (c !== entry.crc) throw new ZipError('CORRUPT', '손상된 ZIP입니다(CRC 불일치): ' + entry.name.slice(0, 120));
  return out;
}

/** ZIP 전체 읽기. 반환: { entries:[{name,size,data}], map:{name:Uint8Array}, totalSize } */
export async function readZip(input, opts = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { entries } = listZipEntries(bytes, opts);
  const out = [];
  const map = Object.create(null);
  let totalSize = 0;
  const totalCap = opts.limits && opts.limits.maxTotalUncompressed != null ? opts.limits.maxTotalUncompressed : ZIP_LIMITS.maxTotalUncompressed;
  for (const e of entries) {
    const data = await inflateEntry(bytes, e, opts);
    totalSize += data.length;
    if (totalSize > totalCap) throw new ZipError('BOMB', '압축 해제 폭탄 차단 — 전체 해제량 한도 초과');
    out.push({ name: e.name, size: data.length, data });
    map[e.name] = data;
  }
  return { entries: out, map, totalSize };
}

// ---------------------------------------------------------------------------
// ZIP 쓰기 — UTF-8 파일명 + deflate(CompressionStream) / store 폴백
// ---------------------------------------------------------------------------
function dosDateTime(date = new Date()) {
  const y = Math.max(1980, date.getFullYear());
  const dt = ((y - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const tm = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dt: dt & 0xffff, tm: tm & 0xffff };
}

async function deflateWithStream(data) {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const readPromise = (async () => {
    const reader = cs.readable.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); total += value.length;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  })();
  await writer.write(data);
  await writer.close();
  return readPromise;
}

/**
 * ZIP 생성. entries: [{name, data: Uint8Array|string}]
 * opts.method: 'deflate' (기본, CompressionStream 없으면 자동 store 폴백) | 'store'
 * opts.forceStore: true면 무조건 store
 */
export async function writeZip(entries, opts = {}) {
  const enc = new TextEncoder();
  const prepared = [];
  const seen = new Set();
  const now = opts.date || new Date();
  const { dt, tm } = dosDateTime(now);
  const useDeflate = !opts.forceStore && opts.method !== 'store' && typeof CompressionStream !== 'undefined';
  for (const item of entries) {
    const nameErr = validateEntryName(item.name);
    if (nameErr) throw new ZipError('UNSAFE_PATH', 'ZIP에 넣을 수 없는 파일 이름 — ' + nameErr + ': ' + String(item.name).slice(0, 120));
    const name = item.name.replace(/\\/g, '/');
    if (seen.has(name)) throw new ZipError('DUPLICATE', '중복 엔트리: ' + name);
    seen.add(name);
    const data = typeof item.data === 'string' ? enc.encode(item.data) : (item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data));
    if (data.length > 0xfffffffe) throw new ZipError('TOO_LARGE', '4GB 이상 파일은 ZIP에 담을 수 없습니다');
    let method = 0, comp = data;
    if (useDeflate && data.length > 0) {
      const z = await deflateWithStream(data);
      if (z.length < data.length) { method = 8; comp = z; }
    }
    prepared.push({
      nameBytes: enc.encode(name), method, crc: crc32(data), compSize: comp.length, uncompSize: data.length,
      comp, offset: 0, flags: 0x0800
    });
  }
  // 로컬 헤더 + 데이터
  let localTotal = 0;
  const localParts = [];
  for (const e of prepared) {
    e.offset = localTotal;
    const h = new Uint8Array(30 + e.nameBytes.length);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, e.flags, true);
    dv.setUint16(8, e.method, true);
    dv.setUint16(10, tm, true);
    dv.setUint16(12, dt, true);
    dv.setUint32(14, e.crc, true);
    dv.setUint32(18, e.compSize, true);
    dv.setUint32(22, e.uncompSize, true);
    dv.setUint16(26, e.nameBytes.length, true);
    dv.setUint16(28, 0, true);
    h.set(e.nameBytes, 30);
    localParts.push(h, e.comp);
    localTotal += h.length + e.comp.length;
  }
  // 중앙 디렉터리
  const cdParts = [];
  let cdTotal = 0;
  for (const e of prepared) {
    const h = new Uint8Array(46 + e.nameBytes.length);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 0x031e, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, e.flags, true);
    dv.setUint16(10, e.method, true);
    dv.setUint16(12, tm, true);
    dv.setUint16(14, dt, true);
    dv.setUint32(16, e.crc, true);
    dv.setUint32(20, e.compSize, true);
    dv.setUint32(24, e.uncompSize, true);
    dv.setUint16(28, e.nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, e.offset, true);
    h.set(e.nameBytes, 46);
    cdParts.push(h);
    cdTotal += h.length;
  }
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, prepared.length, true);
  edv.setUint16(10, prepared.length, true);
  edv.setUint32(12, cdTotal, true);
  edv.setUint32(16, localTotal, true);
  edv.setUint16(20, 0, true);
  const all = [...localParts, ...cdParts, eocd];
  let total = 0;
  for (const p of all) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of all) { out.set(p, off); off += p.length; }
  return out;
}

export function bytesToBlob(bytes, type = 'application/zip') {
  return new Blob([bytes], { type });
}
