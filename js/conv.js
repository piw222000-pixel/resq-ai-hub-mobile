// RES-Q AI Hub Mobile · ChatGPT 내보내기(conversations.json / TXT) 수동 가져오기 파서
// 연결된 대화 가지(tree)와 시간 순서를 보존한다. 계정 로그인·네트워크 수집 없음.
import { MAX_CHAT_FILE } from './core.js';
import { sha256Hex } from './sha256.js';

const SENSITIVE_PATTERNS = [
  { type: '이메일', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { type: '전화번호', re: /(?:\+?82[-.\s]?)?(?:0\d{1,2})[-.\s]?\d{3,4}[-.\s]?\d{4}\b/g },
  { type: '주민등록번호', re: /(?<!\d)\d{6}[-‑–]\s?[1-8]\d{6}(?!\d)/g },
  { type: 'API 키', re: /\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/g },
  { type: '비밀값', re: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|password|passwd|비밀번호)\s*[:=]\s*['"]?[A-Za-z0-9._!@#$%^&*-]{6,}['"]?/gi }
];

function maskSample(s) {
  const str = String(s);
  if (str.length <= 6) return str.slice(0, 2) + '***';
  return str.slice(0, 3) + '***' + str.slice(-2);
}

/** 민감정보 탐지. 반환: [{type, sample(마스킹), index}] */
export function detectSensitive(text) {
  const s = String(text || '');
  const hits = [];
  const seen = new Set();
  for (const p of SENSITIVE_PATTERNS) {
    p.re.lastIndex = 0;
    let m;
    let guard = 0;
    while ((m = p.re.exec(s)) !== null && guard++ < 200) {
      const key = p.type + '|' + m.index + '|' + m[0].length;
      if (seen.has(key)) continue;
      seen.add(key);
      // 이메일이 '비밀값' 패턴에 중복되는 것은 제외하지 않고 유형을 함께 표시
      hits.push({ type: p.type, sample: maskSample(m[0]), index: m.index });
      if (m[0].length === 0) p.re.lastIndex++;
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits;
}

function toMillis(t) {
  if (t == null) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return n > 1e12 ? n : Math.round(n * 1000);
}

function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content.parts)) {
    return content.parts.map(p => {
      if (typeof p === 'string') return p;
      if (p && typeof p === 'object') return p.text || p.content || p.name || '';
      return '';
    }).filter(Boolean).join('\n');
  }
  if (typeof content.text === 'string') return content.text;
  if (typeof content.content === 'string') return content.content;
  if (Array.isArray(content.content)) return content.content.map(c => (typeof c === 'string' ? c : (c && c.text) || '')).filter(Boolean).join('\n');
  return '';
}

/** ChatGPT conversations.json 파싱. 알 수 없는 형식이면 {ok:false, unknown:true, reason}. */
export function parseConversationsExport(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) {
    return { ok: false, unknown: true, reason: 'JSON을 해석할 수 없습니다: ' + e.message };
  }
  let arr = null;
  if (Array.isArray(parsed)) arr = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.conversations)) arr = parsed.conversations;
  if (!arr) return { ok: false, unknown: true, reason: 'ChatGPT conversations.json 형식(대화 배열)이 아닙니다. 원본을 보관하고 수동 확인이 필요합니다.' };
  if (!arr.length) return { ok: false, unknown: true, reason: '대화가 0개입니다.' };
  const convs = [];
  let unknownCount = 0;
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    if (!c || typeof c !== 'object' || (!c.mapping && !Array.isArray(c.messages))) { unknownCount++; continue; }
    try {
      const conv = normalizeConversation(c, i);
      convs.push(conv);
    } catch (e) { unknownCount++; }
  }
  if (!convs.length) return { ok: false, unknown: true, reason: '알려진 대화 구조가 없습니다. 원본을 보관하고 수동 확인이 필요합니다.' };
  return { ok: true, format: 'chatgpt-json', conversations: convs, unknownCount };
}

function normalizeConversation(c, idx) {
  const title = String(c.title || c.name || ('제목 없는 대화 ' + (idx + 1))).slice(0, 200);
  const createTime = toMillis(c.create_time != null ? c.create_time : c.createTime);
  const updateTime = toMillis(c.update_time != null ? c.update_time : c.updateTime);
  const externalId = c.id != null ? String(c.id) : (c.conversation_id != null ? String(c.conversation_id) : null);
  const mapping = c.mapping && typeof c.mapping === 'object' ? c.mapping : null;
  const nodes = [];
  const activeIds = new Set();
  let currentNode = c.current_node || c.currentNode || null;

  if (mapping) {
    let rootId = null;
    for (const [nodeId, node] of Object.entries(mapping)) {
      if (!node || typeof node !== 'object') continue;
      if (!node.parent && rootId == null) rootId = nodeId;
    }
    // current_node → root 경로를 활성 가지로
    if (!currentNode) {
      // 자식이 없는 노드 중 update/create가 가장 늦은 것
      let best = null, bestT = -1;
      for (const [nodeId, node] of Object.entries(mapping)) {
        if (!node || typeof node !== 'object') continue;
        const kids = Array.isArray(node.children) ? node.children : [];
        const t = node.message ? (toMillis(node.message.create_time) || 0) : 0;
        if (!kids.length && t >= bestT) { best = nodeId; bestT = t; }
      }
      currentNode = best || rootId;
    }
    if (currentNode && mapping[currentNode]) {
      let cur = currentNode, guard = 0;
      while (cur && mapping[cur] && guard++ < 100000) {
        activeIds.add(cur);
        cur = mapping[cur].parent;
      }
    }
    for (const [nodeId, node] of Object.entries(mapping)) {
      if (!node || typeof node !== 'object') continue;
      const msg = node.message;
      if (!msg) continue;
      const role = (msg.author && msg.author.role) || 'unknown';
      if (role === 'system') continue;
      const text = contentToText(msg.content);
      if (!text || !text.trim()) continue;
      const kids = Array.isArray(node.children) ? node.children.filter(k => mapping[k]) : [];
      nodes.push({
        nodeId,
        parentId: node.parent || null,
        children: kids,
        role,
        authorName: (msg.author && msg.author.name) || null,
        text,
        time: toMillis(msg.create_time),
        activeBranch: activeIds.size ? activeIds.has(nodeId) : true,
        contentType: msg.content && msg.content.content_type ? msg.content.content_type : null,
        recipient: msg.recipient || null
      });
    }
  } else if (Array.isArray(c.messages)) {
    // 간단한 {messages:[{role, content}]} 형태도 허용
    let prev = null;
    c.messages.forEach((m, i) => {
      if (!m || typeof m !== 'object') return;
      const role = m.author && m.author.role ? m.author.role : (m.role || 'unknown');
      if (role === 'system') return;
      const text = contentToText(m.content != null ? m.content : m.text);
      if (!text || !text.trim()) return;
      const nodeId = m.id != null ? String(m.id) : ('m' + i);
      nodes.push({
        nodeId, parentId: prev, children: [], role, authorName: null, text,
        time: toMillis(m.create_time != null ? m.create_time : m.timestamp), activeBranch: true, contentType: null, recipient: null
      });
      if (prev) { const p = nodes.find(n => n.nodeId === prev); if (p) p.children.push(nodeId); }
      prev = nodeId;
    });
  }

  // 시간 순서 부여(시간 없으면 부모 다음)
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const sorted = nodes.slice().sort((a, b) => {
    const ta = a.time, tb = b.time;
    if (ta != null && tb != null && ta !== tb) return ta - tb;
    if (ta != null && tb == null) return -1;
    if (ta == null && tb != null) return 1;
    return a.nodeId.localeCompare(b.nodeId);
  });
  sorted.forEach((n, i) => { n.order = i; });

  // 분기 표시: 부모의 자식이 2개 이상이면 자식 순서를 A/B/C
  const branchLabel = new Map();
  for (const n of sorted) {
    if (n.parentId) {
      const parent = byId.get(n.parentId);
      if (!parent) continue;
      const sibs = nodes.filter(x => x.parentId === n.parentId).sort((a, b) => (a.order - b.order));
      if (sibs.length > 1) {
        const idx2 = sibs.findIndex(x => x.nodeId === n.nodeId);
        branchLabel.set(n.nodeId, '분기 ' + String.fromCharCode(65 + Math.min(idx2, 25)));
      }
    }
  }
  for (const n of nodes) {
    n.branchLabel = branchLabel.get(n.nodeId) || null;
    n.sensitive = detectSensitive(n.text);
    n.time = n.time || (sorted.length ? (sorted[0].time || 0) : 0);
  }
  const times = nodes.map(n => n.time).filter(t => t != null && t > 0);
  const fingerprintSource = [externalId || '', title, createTime || '', updateTime || '', nodes.length, nodes.length ? nodes[0].text.slice(0, 64) : ''].join('|');
  return {
    externalId, title, createTime, updateTime,
    start: times.length ? Math.min(...times) : createTime,
    end: times.length ? Math.max(...times) : (updateTime || createTime),
    messageCount: nodes.length,
    branchCount: Math.max(0, branchLabel.size ? branchLabel.size : 0),
    sensitiveCount: nodes.filter(n => n.sensitive.length).length,
    nodes: sorted,
    fingerprintSource,
    rawUnknown: false
  };
}

/** ChatGPT TXT(다른 앱의 내보내기 TXT 포함) 파싱. 알 수 없는 형식은 원본 보관. */
export function parseTxtExport(text, fileName = 'chat.txt') {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const roleRe = /^\s*(User|You|사용자|나|질문|ChatGPT|Assistant|AI|어시스턴트|답변)\s*[:：]\s*(.*)$/i;
  const nodes = [];
  let cur = null, matched = 0, seq = 0;
  const flush = () => { if (cur && cur.text.trim()) { cur.text = cur.text.trim(); nodes.push(cur); cur = null; } };
  for (const line of lines) {
    const m = line.match(roleRe);
    if (m) {
      matched++;
      flush();
      let role = m[1].toLowerCase();
      role = /user|you|사용자|나|질문/.test(role) ? 'user' : 'assistant';
      cur = { nodeId: 't' + (seq++), parentId: nodes.length ? nodes[nodes.length - 1].nodeId : null, children: [], role, authorName: null, text: m[2] + '\n', time: null, activeBranch: true, contentType: null, recipient: null };
    } else if (cur) {
      cur.text += line + '\n';
    }
  }
  flush();
  if (matched === 0 || !nodes.length) {
    return { ok: false, unknown: true, reason: '역할 표시(User:/ChatGPT: 등)를 찾지 못해 대화 형식을 인식하지 못했습니다. 원본을 그대로 보관합니다.' };
  }
  const base = Date.parse('2000-01-01T00:00:00Z');
  nodes.forEach((n, i) => {
    n.order = i; n.time = base + i * 1000;
    if (i > 0) nodes[i - 1].children.push(n.nodeId);
    n.sensitive = detectSensitive(n.text);
    n.branchLabel = null;
  });
  const title = String(fileName || 'TXT 대화').replace(/\.[^.]+$/, '').slice(0, 200) || 'TXT 대화';
  const start = Date.parse('2000-01-01T00:00:00Z');
  return {
    ok: true, format: 'chatgpt-txt',
    conversations: [{
      externalId: null, title, createTime: null, updateTime: null,
      start, end: start + (nodes.length - 1) * 1000,
      messageCount: nodes.length, branchCount: 0,
      sensitiveCount: nodes.filter(n => n.sensitive.length).length,
      nodes, fingerprintSource: 'txt|' + title + '|' + nodes.length + '|' + (nodes[0] ? nodes[0].text.slice(0, 64) : ''),
      rawUnknown: false
    }],
    unknownCount: 0
  };
}

/** 알 수 없는 형식 원본 보관용 레코드 */
export async function makeUnknownRecord(fileName, text, reason) {
  const fp = await sha256Hex('unknown|' + fileName + '|' + text);
  return {
    externalId: null, title: String(fileName || '알 수 없는 형식').slice(0, 200),
    createTime: null, updateTime: null, start: null, end: null,
    messageCount: 0, branchCount: 0, sensitiveCount: 0, nodes: [],
    fingerprintSource: fp, rawUnknown: true, unknownReason: reason,
    rawText: String(text).slice(0, 2 * 1024 * 1024)
  };
}

export async function conversationFingerprint(conv) {
  return sha256Hex(String(conv.fingerprintSource || '') + '|' + (conv.nodes || []).length);
}

export function validateChatFile(file) {
  if (!file) return '파일이 없습니다.';
  if (file.size > MAX_CHAT_FILE) return '대화 파일이 너무 큽니다(' + Math.round(file.size / 1048576) + 'MB · 최대 25MB).';
  if (file.size === 0) return '빈 파일입니다.';
  return null;
}

export function fileExt(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}
