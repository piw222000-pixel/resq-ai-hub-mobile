// RES-Q AI Hub Mobile · 테마 (밝게 / 어둡게 / 고대비·야외)
export const THEMES = [
  { id: 'light', ko: '밝게', icon: '☀' },
  { id: 'dark', ko: '어둡게', icon: '☾' },
  { id: 'contrast', ko: '고대비(야외)', icon: '◐' }
];

export function getTheme() {
  try {
    const t = localStorage.getItem('resq-theme');
    if (t === 'light' || t === 'dark' || t === 'contrast') return t;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch (e) { /* ignore */ }
  return 'light';
}

export function applyTheme(id) {
  const t = (id === 'light' || id === 'dark' || id === 'contrast') ? id : 'light';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('resq-theme', t); } catch (e) { /* ignore */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'light' ? '#0c2140' : t === 'dark' ? '#0b1524' : '#000000');
  return t;
}

export function cycleTheme() {
  const order = ['light', 'dark', 'contrast'];
  const cur = document.documentElement.dataset.theme || getTheme();
  const next = order[(order.indexOf(cur) + 1) % order.length];
  return applyTheme(next);
}
