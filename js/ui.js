// RES-Q AI Hub Mobile · UI 공통(토스트, 모달, 확인창) — 모든 동적 텍스트는 esc() 또는 textContent로만 표시
import { esc } from './core.js';

export { esc };

export function toast(text, ms = 2600) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = String(text);
  root.appendChild(el);
  setTimeout(() => { try { el.remove(); } catch (e) { /* ignore */ } }, ms);
}

export function announce(text) {
  const el = document.getElementById('srStatus');
  if (el) el.textContent = String(text);
}

let modalSeq = 0;

/**
 * 모달 열기. bodyHtml은 호출자가 esc()로 안전하게 만든 HTML이어야 한다.
 * buttons: [{label, kind, id, onClick(close, wrap), disabled}]
 * onMount(bodyEl, wrap, close)
 */
export function openModal({ title, bodyHtml = '', buttons = [], onMount = null, dismissible = true }) {
  const root = document.getElementById('modalRoot');
  const wrap = document.createElement('div');
  wrap.className = 'modal-root';
  const mid = 'modal-' + (++modalSeq);
  wrap.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop></div>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="${mid}-title" data-modal>
      <div class="modal-head">
        <h2 id="${mid}-title"></h2>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-modal-close aria-label="닫기">✕</button>
      </div>
      <div class="modal-body"></div>
      <div class="modal-foot"></div>
    </div>`;
  wrap.querySelector('h2').textContent = String(title || '');
  const body = wrap.querySelector('.modal-body');
  body.innerHTML = bodyHtml;
  const foot = wrap.querySelector('.modal-foot');

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    wrap.remove();
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) {
    if (e.key === 'Escape' && dismissible) {
      // 가장 위 모달만 닫기
      const all = root.querySelectorAll('.modal-root');
      if (all.length && all[all.length - 1] === wrap) close();
    }
    if (e.key === 'Tab') {
      const foc = Array.from(wrap.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(el => !el.disabled && el.offsetParent !== null);
      if (!foc.length) return;
      const first = foc[0], last = foc[foc.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  document.addEventListener('keydown', onKey);

  const btnList = buttons.length ? buttons : [{ label: '닫기', kind: 'btn-soft' }];
  for (const b of btnList) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'btn ' + (b.kind || 'btn-soft');
    el.textContent = b.label;
    if (b.id) el.id = b.id;
    if (b.disabled) el.disabled = true;
    el.addEventListener('click', () => {
      if (b.onClick) b.onClick(close, wrap);
      else close();
    });
    foot.appendChild(el);
  }
  wrap.querySelector('[data-modal-close]').addEventListener('click', close);
  if (dismissible) wrap.querySelector('[data-modal-backdrop]').addEventListener('click', close);
  root.appendChild(wrap);
  if (onMount) { try { onMount(body, wrap, close); } catch (e) { console.error(e); } }
  // 첫 입력/버튼으로 포커스 (이미 모달 안 입력란에 포커스되어 입력 중이면 가로채지 않음)
  setTimeout(() => {
    try {
      if (wrap.contains(document.activeElement)) return;
      const target = wrap.querySelector('.modal-body input:not([type=hidden]):not([type=checkbox]), .modal-body textarea, .modal-body select') || foot.querySelector('button');
      if (target) target.focus({ preventScroll: true });
    } catch (e) { /* ignore */ }
  }, 30);
  return { close, wrap, body, foot };
}

export function closeAllModals() {
  const root = document.getElementById('modalRoot');
  if (root) root.innerHTML = '';
}

export function modalAlert(title, message, opts = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      bodyHtml: `<div class="banner ${opts.kind || 'bad'}" data-alert-message>${esc(message)}</div>`,
      buttons: [{ label: opts.okLabel || '확인', kind: 'btn-primary', id: 'modalAlertOk', onClick: (close) => { close(); resolve(true); } }]
    });
  });
}

export function modalError(title, err) {
  const msg = err && err.message ? err.message : String(err);
  return modalAlert(title, msg);
}

/** 범용 확인 모달: 체크박스 확인 필수 옵션 지원 */
export function confirmModal({ title, bodyHtml, confirmLabel = '확인', kind = 'btn-primary', requireCheck = null, onConfirm }) {
  const checkHtml = requireCheck ? `<label class="check-row"><input type="checkbox" id="confirmCheck"><span>${esc(requireCheck)}</span></label>` : '';
  const m = openModal({
    title,
    bodyHtml: bodyHtml + checkHtml,
    buttons: [
      { label: '취소', kind: 'btn-soft', onClick: (close) => close() },
      {
        label: confirmLabel, kind, id: 'confirmModalOk',
        onClick: async (close, wrap) => {
          if (requireCheck) {
            const cb = wrap.querySelector('#confirmCheck');
            if (!cb || !cb.checked) { toast('확인 항목에 체크해야 진행할 수 있습니다.'); return; }
          }
          try { await onConfirm(close, wrap); } catch (e) { toast('오류: ' + (e && e.message ? e.message : e)); }
        }
      }
    ],
    onMount: (body, wrap) => {
      if (requireCheck) {
        const ok = wrap.querySelector('#confirmModalOk');
        const cb = wrap.querySelector('#confirmCheck');
        const sync = () => { ok.disabled = !cb.checked; };
        cb.addEventListener('change', sync); sync();
      }
    }
  });
  return m;
}

export function fieldValue(wrap, sel) {
  const el = wrap.querySelector(sel);
  return el ? String(el.value || '').trim() : '';
}
