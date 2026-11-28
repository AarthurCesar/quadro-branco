import { $ } from './util.js';
import { renderRemindersPanel } from './reminders.js';
import { renderGcalPanel } from './gcal.js';

/**
 * Tela de Configurações (⚙️): avisos da agenda e tema claro/escuro.
 * Novas preferências entram aqui como mais uma <section> no diálogo.
 */

const THEME_KEY = 'quadro-branco:theme';
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeListeners = new Set();

function loadTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

let theme = loadTheme();

/** O app está no tema escuro agora? (escolha da pessoa ou do sistema) */
export function isDarkTheme() {
  return theme === 'dark' || (theme === 'auto' && darkQuery.matches);
}

/** Avisa quando o tema efetivo muda (pela escolha ou pelo sistema). */
export function onThemeChange(cb) {
  themeListeners.add(cb);
  return () => themeListeners.delete(cb);
}

function emitTheme() {
  for (const cb of themeListeners) cb(isDarkTheme());
}

function setTheme(value) {
  theme = value;
  try {
    if (value === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, value);
  } catch { /* vale só nesta sessão */ }
  if (value === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  emitTheme();
}

function renderTheme() {
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.checked = radio.value === theme;
  }
}

export function setupSettings() {
  $('btn-settings').addEventListener('click', () => {
    renderTheme();
    renderRemindersPanel();
    renderGcalPanel();
    $('dlg-settings').showModal();
  });

  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) setTheme(radio.value);
    });
  }

  darkQuery.addEventListener('change', () => {
    if (theme === 'auto') emitTheme();
  });
}
