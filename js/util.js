export const $ = (id) => document.getElementById(id);

export function newId() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

let lastStamp = 0;

/**
 * Carimbo de tempo estritamente crescente. Date.now() sozinho repete o valor
 * quando dois itens entram no mesmo milissegundo, e aí a ordenação por `order`
 * empata — o item restaurado pelo "Desfazer" reapareceria no lugar errado.
 */
export function monotonicNow() {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Validação simples: algo@dominio.tld, sem espaços. */
export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || ''));
}

/* ---------------------------------------------------------------- Datas
 * Datas de agenda são guardadas como texto 'AAAA-MM-DD' e a hora como 'HH:MM',
 * sempre montados a partir dos componentes locais — nunca de UTC — para o dia
 * escolhido não "escorregar" um dia por causa do fuso.
 */

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEKDAYS_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const pad2 = (n) => String(n).padStart(2, '0');

export function toISODate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function todayISO() {
  return toISODate(new Date());
}

/** Converte 'AAAA-MM-DD' em Date local (meia-noite). */
export function parseISO(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

/** Timestamp do compromisso — usado como `order` para ordenar por data e hora. */
export function eventOrder(iso, time) {
  const [y, mo, d] = String(iso || '').split('-').map(Number);
  const [h, mi] = String(time || '00:00').split(':').map(Number);
  return new Date(y || 1970, (mo || 1) - 1, d || 1, h || 0, mi || 0).getTime();
}

export function isValidISODate(iso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''));
}

/** Matriz de semanas (começando no domingo) cobrindo o mês inteiro. */
export function monthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const weeks = [];
  const cursor = new Date(start);
  for (let w = 0; w < 6; w += 1) {
    const week = [];
    for (let d = 0; d < 7; d += 1) {
      week.push({
        iso: toISODate(cursor),
        day: cursor.getDate(),
        inMonth: cursor.getMonth() === month,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
    if (cursor.getMonth() !== month && w >= 4) break;
  }
  return weeks;
}

export const weekdayNames = () => WEEKDAYS;

export function formatMonthYear(year, month) {
  const name = MONTHS[month] || '';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} de ${year}`;
}

/** Ex.: "Hoje, 6 de agosto" / "Segunda, 7 de agosto". */
export function formatDayLong(iso) {
  const date = parseISO(iso);
  const label = iso === todayISO() ? 'Hoje' : capitalize(WEEKDAYS_LONG[date.getDay()]);
  return `${label}, ${date.getDate()} de ${MONTHS[date.getMonth()]}`;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function initialOf(text) {
  return (String(text || '?').trim()[0] || '?').toUpperCase();
}

/** Remove uma chave de um objeto sem alterar o original. */
export function omit(obj, key) {
  const copy = { ...(obj || {}) };
  delete copy[key];
  return copy;
}

/** Emissor mínimo usado pelas stores para avisar a interface sobre mudanças. */
export function createEmitter() {
  const listeners = new Set();
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(value) {
      for (const fn of [...listeners]) fn(value);
    },
    get size() {
      return listeners.size;
    },
  };
}

let toastTimer;

export function hideToast() {
  $('toast').classList.remove('show');
}

export function toast(message, action) {
  const box = $('toast');
  box.textContent = '';

  const span = document.createElement('span');
  span.textContent = message;
  box.append(span);

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-btn';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      hideToast();
      action.run();
    });
    box.append(btn);
  }

  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6000 : 3500);
}

/** Mensagem amigável para erros vindos do Firebase. */
export function describeError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code.includes('permission-denied')) return 'Você não tem permissão para isso.';
  if (code.includes('unavailable')) return 'Sem conexão. A alteração será enviada quando voltar.';
  if (code.includes('popup-blocked')) return 'O navegador bloqueou a janela de login.';
  if (code.includes('popup-closed-by-user')) return 'Login cancelado.';
  if (code.includes('network-request-failed')) return 'Falha de rede ao falar com o servidor.';
  if (code.includes('unauthorized-domain')) return 'Este domínio não está autorizado no Firebase.';
  const message = String(err?.message || '');
  if (/dynamically imported module|importing a module script failed|failed to fetch/i.test(message)) {
    return 'Sem conexão agora. Seus quadros continuam salvos neste aparelho.';
  }
  return err && err.message ? err.message : 'Algo deu errado.';
}

/**
 * Campo de horário digitado (teclado numérico, "1430" vira "14:30").
 * Usamos isso no lugar de <input type="time"> porque o relógio nativo do
 * Android sai cortado quando a fonte do aparelho está grande.
 */
export function setupTimeInput(input, value = '') {
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.maxLength = 5;
  input.placeholder = '--:--';
  input.value = value || '';
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 4);
    input.value = digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
  });
}

/** "9" → "09:00", "930" → "09:30", "1430" → "14:30"; '' se vazio; null se inválido. */
export function parseTimeInput(text) {
  const digits = String(text || '').replace(/\D/g, '');
  if (!digits) return '';
  let h;
  let m;
  if (digits.length <= 2) { h = digits; m = '0'; }
  else if (digits.length === 3) { h = digits.slice(0, 1); m = digits.slice(1); }
  else { h = digits.slice(0, 2); m = digits.slice(2, 4); }
  const hh = Number(h);
  const mm = Number(m);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
