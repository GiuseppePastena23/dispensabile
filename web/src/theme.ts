export type Theme = 'light' | 'dark' | 'auto';

const KEY = 'spesa-theme';

export function getTheme(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'auto') return stored;
  } catch {
    // localStorage può essere bloccato: uso automatico.
  }
  return 'auto';
}

export function applyTheme(theme: Theme) {
  const dark =
    theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Se non posso salvare, applico lo stesso per questa volta.
  }
  applyTheme(theme);
}

// Con "automatico" seguo il tema del telefono quando cambia.
export function watchSystemTheme() {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => applyTheme(getTheme());
  media.addEventListener('change', handler);
  return () => media.removeEventListener('change', handler);
}
