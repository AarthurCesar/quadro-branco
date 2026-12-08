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
 * Divide os dígitos digitados em hora e minuto, do jeito que a gente escreve:
 * "630" → 6:30, "1430" → 14:30, "190" → 19:0 (indo para 19:05), "9" → 9.
 * Hora com um dígito quando não pode ter dois (3–9, ou 2 seguido de 4–9).
 */
function splitTimeDigits(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  const oneDigitHour = /^[3-9]/.test(digits) || /^2[4-9]/.test(digits);
  digits = digits.slice(0, oneDigitHour ? 3 : 4);
  if (digits.length <= 2 && !oneDigitHour) return { h: digits, m: null, digits };
  let hLen = 2;
  if (oneDigitHour) hLen = 1;
  else if (digits.length === 3 && Number(digits[1]) <= 5) hLen = 1; // 130 → 1:30
  const m = digits.slice(hLen);
  return { h: digits.slice(0, hLen), m: m || null, digits };
}

/** true se o que foi digitado ainda pode virar um horário de verdade. */
function isPossibleTime({ h, m }) {
  if (Number(h) > 23) return false;
  return m === null || Number(m[0]) <= 5;
}

/**
 * Campo de horário digitado (teclado numérico). Os dois-pontos entram
 * sozinhos enquanto digita: "630" aparece 6:30, "1430" aparece 14:30.
 * Um dígito que formaria um horário impossível (ex.: 2:9) nem entra:
 * o campo fica como estava e `onInvalid(tentativas)` é chamado; o app
 * só mostra o aviso quando a pessoa insiste (2ª tentativa seguida).
 * Usamos isso no lugar de <input type="time"> porque o relógio nativo do
 * Android sai cortado quando a fonte do aparelho está grande.
 */
export function setupTimeInput(input, value = '', { onInvalid, onValid } = {}) {
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.maxLength = 5;
  input.placeholder = '--:--';
  input.value = value || '';
  let last = input.value;
  let tries = 0;
  input.addEventListener('input', () => {
    const parts = splitTimeDigits(input.value);
    if (!isPossibleTime(parts)) {
      input.value = last;
      tries += 1;
      onInvalid?.(tries);
      return;
    }
    tries = 0;
    input.value = parts.m === null ? parts.h : `${parts.h}:${parts.m}`;
    last = input.value;
    onValid?.();
  });
  // Quando o app troca o valor por código (ex.: limpar o campo).
  input.addEventListener('focus', () => { last = input.value; });
}

/** "9" → "09:00", "630" → "06:30", "1430" → "14:30"; '' se vazio; null se inválido. */
export function parseTimeInput(text) {
  const parts = splitTimeDigits(text);
  if (!parts.digits) return '';
  if (!isPossibleTime(parts)) return null;
  const hh = Number(parts.h);
  const mm = parts.m === null ? 0 : Number(parts.m.length === 1 ? `${parts.m}0` : parts.m);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/* ---------------------------------------------- Compromissos que se repetem */

/** Opções de repetição, na ordem em que o botão "Repetir" vai passando. */
export const REPEATS = [
  { id: '', label: 'Não repete', short: '' },
  { id: 'daily', label: 'Todo dia', short: 'todo dia' },
  { id: 'weekly', label: 'Toda semana', short: 'toda semana' },
  { id: 'monthly', label: 'Todo mês', short: 'todo mês' },
  { id: 'yearly', label: 'Todo ano', short: 'todo ano' },
];

/** Quantas vezes cada repetição é criada de uma vez (cerca de 3 meses a 10 anos). */
const REPEAT_COUNT = { daily: 90, weekly: 52, monthly: 24, yearly: 10 };

export function repeatInfo(id) {
  return REPEATS.find((r) => r.id === id) || REPEATS[0];
}

/**
 * Datas (ISO) de uma série a partir de `iso`, incluindo ela. No mês sem o dia
 * (ex.: 31), vale o último dia do mês; em fevereiro, o 29 vira 28.
 */
export function repeatDates(iso, repeat) {
  const count = REPEAT_COUNT[repeat];
  if (!count || !isValidISODate(iso)) return [iso];
  const [y, m, d] = iso.split('-').map(Number);
  const out = [];
  for (let k = 0; k < count; k += 1) {
    let date;
    if (repeat === 'daily') date = new Date(y, m - 1, d + k);
    else if (repeat === 'weekly') date = new Date(y, m - 1, d + 7 * k);
    else {
      const year = repeat === 'yearly' ? y + k : y;
      const month = repeat === 'monthly' ? m - 1 + k : m - 1;
      const last = new Date(year, month + 1, 0).getDate();
      date = new Date(year, month, Math.min(d, last));
    }
    out.push(toISODate(date));
  }
  return out;
}

/** Tipos de quadro: lista de itens, agenda (calendário) e anotações. */
export const BOARD_TYPES = ['list', 'agenda', 'notes'];

export function boardType(value) {
  return BOARD_TYPES.includes(value) ? value : 'list';
}
