// RES-Q AI Hub Mobile · 탭 간 동기화 (BroadcastChannel + localStorage 이벤트)
export class TabSync {
  constructor(tabId, onRemote) {
    this.tabId = tabId;
    this.onRemote = onRemote;
    this.channel = null;
    this.bcSupported = typeof BroadcastChannel !== 'undefined';
    if (this.bcSupported) {
      try {
        this.channel = new BroadcastChannel('resq-hub');
        this.channel.onmessage = (e) => this._handle(e.data, 'broadcast-channel');
      } catch (e) { this.channel = null; }
    }
    window.addEventListener('storage', (e) => {
      if (e.key !== 'resq-hub-msg' || !e.newValue) return;
      try { this._handle(JSON.parse(e.newValue), 'localStorage-event'); } catch (err) { /* ignore */ }
    });
  }

  post(msg) {
    const m = { ...msg, tabId: this.tabId, at: Date.now(), nonce: Math.random().toString(36).slice(2) };
    if (this.channel) { try { this.channel.postMessage(m); } catch (e) { /* ignore */ } }
    // 리스너가 없는 환경(또는 BC 실패)에서도 storage 이벤트로 전달되도록 항상 기록
    try { localStorage.setItem('resq-hub-msg', JSON.stringify(m)); } catch (e) { /* ignore */ }
  }

  _handle(m, via) {
    if (!m || typeof m !== 'object' || m.tabId === this.tabId) return;
    try { this.onRemote(m, via); } catch (e) { /* ignore */ }
  }

  close() { if (this.channel) { try { this.channel.close(); } catch (e) { /* ignore */ } } }
}
