import { $, isValidISODate, todayISO, toISODate } from './util.js';
import { onAgendas, eventInstant } from './reminders.js';
import { DAY, MINUTE } from './schedule.js';

/**
 * Destaque "Nas próximas 24 horas", acima do quadro: mostra os compromissos
 * de todas as agendas que começam em menos de um dia (e os de dia inteiro de
 * hoje e de amanhã), com quanto falta. Atualiza sozinho a cada 30 segundos.
 * Tocar num compromisso abre a agenda dele naquele dia.
 */

const SHOW_MAX = 3;
const ONGOING_MS = 15 * MINUTE; // continua aparecendo logo depois de começar
const SOON_MS = 60 * MINUTE;

const state = {
  boards: [],
  items: new Map(),
  expanded: false,
  onOpen: () => {},
  colorOf: () => '',
  tick: null,
};

function upcomingEvents(now) {
  const today = todayISO();
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = toISODate(tomorrowDate);

  const list = [];
  for (const board of state.boards) {
    for (const item of state.items.get(board.id) || []) {
      if (item.done || !item.text || !isValidISODate(item.date)) continue;
      const hasTime = /^\d{2}:\d{2}$/.test(item.time);
      if (hasTime) {
        const at = eventInstant(item);
        if (at < now - ONGOING_MS || at > now + DAY) continue;
        list.push({ board, item, at, hasTime });
      } else if (item.date === today || item.date === tomorrow) {
        // Dia inteiro: ordena pelo começo do dia.
        const [y, m, d] = item.date.split('-').map(Number);
        list.push({ board, item, at: new Date(y, m - 1, d).getTime(), hasTime, isToday: item.date === today });
      }
    }
  }
  // Os com horário primeiro (são os que têm hora para começar); dia inteiro no fim.
  return list.sort((a, b) => (b.hasTime - a.hasTime) || a.at - b.at || a.item.text.localeCompare(b.item.text));
}

/** "em 3 h 20 min", "em 12 min", "agora", "começou há 5 min". */
function countdown(ms) {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 0) return `começou há ${-minutes} min`;
  if (minutes === 0) return 'agora';
  if (minutes < 60) return `em ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `em ${h} h ${m} min` : `em ${h} h`;
}

function whenLabel(entry) {
  const day = entry.item.date === todayISO() ? 'Hoje' : 'Amanhã';
  return entry.hasTime ? `${day} às ${entry.item.time}` : `${day} · dia todo`;
}

function buildCard(entry, now) {
  const { board, item, at, hasTime } = entry;
  const li = document.createElement('li');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'up-card';
  const color = state.colorOf(board);
  if (color) btn.style.setProperty('--chip', color);
  if (hasTime && at - now <= SOON_MS) btn.classList.add('soon');

  const when = document.createElement('span');
  when.className = 'up-when';
  when.textContent = hasTime ? countdown(at - now) : (entry.isToday ? 'hoje' : 'amanhã');

  const text = document.createElement('span');
  text.className = 'up-text';
  text.textContent = `${board.icon || '📅'} ${item.text}`;

  const meta = document.createElement('span');
  meta.className = 'up-meta';
  meta.textContent = `${whenLabel(entry)} · ${board.name}`;

  btn.append(when, text, meta);
  btn.setAttribute('aria-label', `${item.text}, ${whenLabel(entry)}, ${when.textContent}, em ${board.name}`);
  btn.addEventListener('click', () => state.onOpen(board.id, item.date));
  li.append(btn);
  return li;
}

export function renderUpcoming() {
  const section = $('upcoming');
  const now = Date.now();
  const events = upcomingEvents(now);
  section.hidden = events.length === 0;
  if (!events.length) return;

  const shown = state.expanded ? events : events.slice(0, SHOW_MAX);
  const list = $('upcoming-list');
  list.textContent = '';
  for (const entry of shown) list.append(buildCard(entry, now));

  const more = $('upcoming-more');
  const hidden = events.length - shown.length;
  more.hidden = events.length <= SHOW_MAX;
  more.textContent = hidden > 0 ? `Ver mais ${hidden}` : 'Mostrar menos';
}

/**
 * `onOpen(boardId, date)` abre a agenda no dia; `colorOf(board)` devolve a cor
 * do quadro no tema atual.
 */
export function setupUpcoming({ onOpen, colorOf }) {
  state.onOpen = onOpen;
  state.colorOf = colorOf;
  $('upcoming-more').addEventListener('click', () => {
    state.expanded = !state.expanded;
    renderUpcoming();
  });
  onAgendas((boards, items) => {
    state.boards = boards;
    state.items = items;
    renderUpcoming();
  });
  // Mantém o "quanto falta" em dia; sem trabalho com a aba escondida.
  state.tick = setInterval(() => {
    if (!document.hidden) renderUpcoming();
  }, 30 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderUpcoming();
  });
}
