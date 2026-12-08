import {
  $, toast, describeError, initialOf, normalizeEmail, isValidEmail,
  todayISO, parseISO, eventOrder, isValidISODate,
  monthMatrix, weekdayNames, formatMonthYear, formatDayLong,
  setupTimeInput, parseTimeInput, newId, REPEATS, repeatInfo, repeatDates, boardType,
} from './util.js';
import { createLocalStore } from './local-store.js';
import { createCloudStore } from './cloud-store.js';
import { isConfigured, loadFirebase, signIn, signOutUser, watchUser } from './firebase.js';
import { setupReminders, useRemindersStore, beforeSignOut } from './reminders.js';
import { setupSettings, isDarkTheme, onThemeChange } from './settings.js';
import { setupUpcoming, renderUpcoming } from './upcoming.js';
import { setupGcal, useGcal } from './gcal.js';

const EMOJIS = [
  '📝', '📅', '🛒', '🏠', '💼', '✈️', '🎁', '📚', '💪', '🍽️', '🎬', '💡',
  '🎯', '🧹', '🐶', '🌱', '🎉', '💰', '🎮', '🎵', '❤️', '⭐', '🚗', '🔐',
];

/** Ícone sugerido para cada tipo de quadro ao criar. */
const TYPE_EMOJI = { list: EMOJIS[0], agenda: '📅', notes: '🔐' };

/** Cores dos quadros: uma versão para o tema claro e outra para o escuro. */
const PALETTE = [
  { id: 'blue', name: 'Azul', light: '#2f6fed', dark: '#5a8dff' },
  { id: 'violet', name: 'Roxo', light: '#7048e8', dark: '#9d85ff' },
  { id: 'pink', name: 'Rosa', light: '#d6336c', dark: '#ff6f9f' },
  { id: 'orange', name: 'Laranja', light: '#e8590c', dark: '#ff9a5c' },
  { id: 'amber', name: 'Amarelo', light: '#c27c00', dark: '#f5c03a' },
  { id: 'green', name: 'Verde', light: '#2b8a3e', dark: '#4cd17f' },
  { id: 'teal', name: 'Turquesa', light: '#0c8599', dark: '#3cc9dc' },
  { id: 'slate', name: 'Grafite', light: '#495577', dark: '#9aa6c4' },
];

const ROLE_LABEL = { owner: 'Dono', editor: 'Pode editar', viewer: 'Só ver' };

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const app = {
  mode: 'local',
  store: null,
  localStore: null,
  user: null,
  boards: [],
  items: [],
  activeId: null,
  subscribedId: null,
  loaded: false,
  editingId: null,
  dragging: false,
  pendingItemsRender: false,
  seenIds: null,
  unsubBoards: null,
  unsubItems: null,
  boardDialogMode: 'create',
  pickedEmoji: EMOJIS[0],
  pickedColor: PALETTE[0].id,
  calSelected: null,
  calMonth: null,
  formAllDay: false,
  formRepeat: '',
  suppressClickUntil: 0,
  showDone: readPref('showDone', true),
};

const LAST_USER_KEY = 'quadro-branco:last-user';
const SIGNIN_FALLBACK_MS = 12000;

/** Quem estava logado da última vez: o app abre já com a cara da conta. */
function readLastUser() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_USER_KEY) || 'null');
    return raw && typeof raw.email === 'string' && raw.email ? raw : null;
  } catch {
    return null;
  }
}

function writeLastUser(user) {
  try {
    if (user) localStorage.setItem(LAST_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(LAST_USER_KEY);
  } catch { /* sem armazenamento: só não lembra */ }
}

const activeKey = () => `quadro-branco:active:${app.mode}`;
const importKey = (uid) => `quadro-branco:imported:${uid}`;

function readPref(name, fallback) {
  try {
    const raw = localStorage.getItem(`quadro-branco:pref:${name}`);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writePref(name, value) {
  try {
    localStorage.setItem(`quadro-branco:pref:${name}`, JSON.stringify(value));
  } catch {
    /* preferências são opcionais */
  }
}

/* ----------------------------------------------------------------- Cores */

function colorOf(board) {
  const found = PALETTE.find((p) => p.id === board?.color);
  if (found) return found;
  // Quadros antigos não têm cor: escolhe uma estável a partir do id.
  const id = String(board?.id || '');
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

const hexOf = (color) => (isDarkTheme() ? color.dark : color.light);

function applyTheme() {
  const board = activeBoard();
  const hex = hexOf(board ? colorOf(board) : PALETTE[0]);
  document.documentElement.style.setProperty('--accent', hex);
  $('meta-theme').setAttribute('content', hex);
}

/* ---------------------------------------------------------------- Stores */

function useStore(store, mode) {
  app.unsubBoards?.();
  app.unsubItems?.();
  app.unsubBoards = app.unsubItems = null;
  app.subscribedId = null;

  app.store = store;
  app.mode = mode;
  app.boards = [];
  app.items = [];
  app.loaded = false;
  app.activeId = localStorage.getItem(activeKey());

  renderAccount();
  renderStatus();
  renderLayout();

  app.unsubBoards = store.onBoards(handleBoards, (err) => {
    console.error(err);
    toast(describeError(err));
  });
}

function handleBoards(boards) {
  app.boards = boards;
  app.loaded = true;

  if (!boards.some((b) => b.id === app.activeId)) {
    app.activeId = boards[0]?.id || null;
    if (app.activeId) localStorage.setItem(activeKey(), app.activeId);
  }

  syncItemsSubscription();
  renderBoards();
  renderLayout();
  renderPanel();
  if ($('dlg-members').open) renderMembersDialog();

  maybeShowNews();

  const board = activeBoard();
  if (board && app.store.registerProfile) {
    app.store.registerProfile(board).catch((err) => console.warn('Perfil não registrado.', err));
  }
}

function syncItemsSubscription() {
  if (app.subscribedId === app.activeId) return;
  app.unsubItems?.();
  app.unsubItems = null;
  app.items = [];
  app.seenIds = null;
  app.subscribedId = app.activeId;
  app.calSelected = null;
  app.calMonth = null;
  if (!app.activeId) return;

  app.unsubItems = app.store.onItems(
    app.activeId,
    (items) => {
      app.items = items;
      renderContent();
    },
    (err) => {
      console.error(err);
      toast(describeError(err));
    }
  );
}

function activeBoard() {
  return app.boards.find((b) => b.id === app.activeId) || null;
}

function canEdit() {
  const board = activeBoard();
  return Boolean(board) && (board.myRole === 'owner' || board.myRole === 'editor');
}

async function run(promise, successMessage) {
  try {
    await promise;
    if (successMessage) toast(successMessage);
    return true;
  } catch (err) {
    console.error(err);
    toast(describeError(err));
    return false;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reducedMotion.matches ? 0 : ms));

function svgIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/* ------------------------------------------------------------ Renderização */

function renderLayout() {
  const hasBoards = app.boards.length > 0;
  $('loading').hidden = app.loaded;
  $('no-boards').hidden = !app.loaded || hasBoards;
  $('panel').hidden = !app.loaded || !hasBoards;
}

function renderAccount() {
  const configured = isConfigured();
  const user = app.user;

  $('btn-signin').hidden = !configured || Boolean(user);
  $('btn-account').hidden = !user;

  if (user) {
    const img = $('avatar');
    const fallback = $('avatar-fallback');
    if (user.photo) {
      img.src = user.photo;
      img.hidden = false;
      fallback.hidden = true;
    } else {
      img.hidden = true;
      fallback.hidden = false;
      fallback.textContent = initialOf(user.name);
    }
    $('btn-account').title = `${user.name} (${user.email})`;
  }
}

/** Selo abaixo do título: diz onde os dados estão e se a sincronização está ativa. */
function renderStatus() {
  const pill = $('status');
  let state = 'local';
  let text = 'Salvo neste aparelho';

  if (app.mode === 'connecting') {
    state = 'cloud';
    text = 'Entrando na sua conta…';
  } else if (app.mode === 'cloud') {
    state = navigator.onLine ? 'cloud' : 'offline';
    text = navigator.onLine ? 'Sincronizado' : 'Offline — sincroniza quando voltar';
  } else if (isConfigured()) {
    text = 'Salvo só neste aparelho';
  }

  pill.dataset.state = state;
  $('status-text').textContent = text;
}

function handleStatusClick() {
  if (app.mode === 'cloud') {
    openAccountDialog();
  } else if (isConfigured()) {
    handleSignIn();
  } else {
    toast('Seus quadros ficam salvos neste navegador.');
  }
}

function renderBoards() {
  const nav = $('boards');
  nav.textContent = '';

  for (const board of app.boards) {
    const selected = board.id === app.activeId;
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.dataset.id = board.id;
    tab.style.setProperty('--chip', hexOf(colorOf(board)));
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'panel');
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;

    const icon = document.createElement('span');
    icon.className = 'tab-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = board.icon;

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = board.name;

    tab.append(icon, name);

    if (board.shared) {
      const mark = document.createElement('span');
      mark.className = 'share-mark';
      mark.title = 'Quadro compartilhado';
      mark.append(svgIcon('share'));
      tab.append(mark);
    }

    tab.addEventListener('click', () => selectBoard(board.id));
    nav.append(tab);
  }

  // Centraliza a aba ativa sem rolar a página inteira.
  const current = nav.querySelector('[aria-selected="true"]');
  if (current) {
    nav.scrollTo({
      left: current.offsetLeft - nav.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2,
      behavior: reducedMotion.matches ? 'auto' : 'smooth',
    });
  }
}

function renderPanel() {
  const board = activeBoard();
  if (!board) return;

  applyTheme();

  $('board-icon').textContent = board.icon;
  $('board-title').textContent = board.name;

  renderShareButton(board);

  const editable = canEdit();
  const isAgenda = board.type === 'agenda';
  const isNotes = board.type === 'notes';

  $('agenda').hidden = !isAgenda;
  $('notes').hidden = !isNotes;
  $('list').hidden = isAgenda || isNotes;
  $('composer').hidden = isAgenda || !editable;
  $('composer-input').placeholder = isNotes ? 'Nova anotação…' : 'Adicionar um item…';
  $('composer-input').setAttribute('aria-label', isNotes ? 'Título da nova anotação' : 'Novo item');
  $('readonly-note').hidden = editable;
  $('btn-board-edit').hidden = board.myRole !== 'owner';
  $('progress').hidden = isAgenda || isNotes;

  if (isAgenda || isNotes) {
    $('empty').hidden = true;
    $('done-section').hidden = true;
  }

  renderContent();
}

function renderShareButton(board) {
  const stack = $('avatar-stack');
  stack.textContent = '';
  const others = board.memberEmails.filter((email) => email !== app.store.me);

  for (const email of others.slice(0, 3)) {
    const profile = board.profiles?.[email];
    const bubble = document.createElement('span');
    if (profile?.photo) {
      const img = document.createElement('img');
      img.src = profile.photo;
      img.alt = '';
      bubble.append(img);
    } else {
      bubble.textContent = initialOf(profile?.name || email);
    }
    stack.append(bubble);
  }

  $('btn-members').classList.toggle('has-avatars', others.length > 0);
  $('share-label').textContent = others.length > 0
    ? `${board.memberEmails.length} pessoas`
    : 'Compartilhar';
  $('btn-members').setAttribute('aria-label', others.length > 0
    ? `Compartilhado com ${others.length} pessoa${others.length === 1 ? '' : 's'}. Gerenciar.`
    : 'Compartilhar quadro');
}

/** Decide entre a visão de lista e a visão de agenda do quadro ativo. */
function renderContent() {
  const board = activeBoard();
  if (board && board.type === 'agenda') {
    renderAgenda();
    $('count').textContent = countLabel(app.items.length, 'compromisso', 'compromissos');
  } else if (board && board.type === 'notes') {
    renderNotes();
    $('count').textContent = countLabel(app.items.length, 'anotação', 'anotações');
  } else {
    renderItems();
  }
}

function countLabel(n, singular, plural) {
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * Anima elementos que mudaram de lugar entre duas renderizações (técnica FLIP):
 * mede antes, deixa a lista ser reconstruída e desliza cada item da posição
 * antiga para a nova.
 */
function flip(containers, mutate) {
  if (reducedMotion.matches) {
    mutate();
    return;
  }
  const before = new Map();
  for (const container of containers) {
    for (const el of container.children) before.set(el.dataset.id, el.getBoundingClientRect());
  }
  mutate();
  for (const container of containers) {
    for (const el of container.children) {
      const prev = before.get(el.dataset.id);
      if (!prev || prev.width === 0) continue;
      const now = el.getBoundingClientRect();
      if (now.width === 0) continue;
      const dx = prev.left - now.left;
      const dy = prev.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      );
    }
  }
}

function renderItems() {
  if (app.editingId || app.dragging) {
    app.pendingItemsRender = true;
    return;
  }

  const pending = app.items.filter((i) => !i.done);
  const done = app.items.filter((i) => i.done);

  flip([$('list'), $('done-list')], () => {
    const list = $('list');
    const doneList = $('done-list');
    list.textContent = '';
    doneList.textContent = '';
    for (const item of pending) list.append(buildItem(item));
    for (const item of done) doneList.append(buildItem(item));
  });

  app.seenIds = new Set(app.items.map((i) => i.id));

  const total = app.items.length;
  $('empty').hidden = total > 0;
  $('empty-text').textContent = canEdit()
    ? 'Escreva acima e aperte Enter para adicionar.'
    : 'Quando alguém adicionar itens, eles aparecem aqui.';

  $('done-section').hidden = done.length === 0;
  $('done-label').textContent = `Concluídos (${done.length})`;
  $('done-toggle').setAttribute('aria-expanded', String(app.showDone));
  $('done-list').hidden = !app.showDone;
  $('btn-clear').hidden = !canEdit();

  $('progress-bar').style.width = total ? `${(done.length / total) * 100}%` : '0';
  $('count').textContent = total === 0
    ? 'Lista vazia'
    : done.length === total
      ? 'Tudo feito! 🎉'
      : `${done.length} de ${total} feitos`;
}

function buildItem(item) {
  const editable = canEdit();
  const li = document.createElement('li');
  li.className = item.done ? 'item done' : 'item';
  li.dataset.id = item.id;
  if (app.seenIds && !app.seenIds.has(item.id)) li.classList.add('enter');

  li.append(buildCheck(item, editable, li));

  const text = buildText(item, editable, li);
  li.append(text);

  if (editable && !item.done) {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'grip';
    grip.setAttribute('aria-label', `Arrastar "${item.text}" para mudar a ordem`);
    grip.title = 'Arraste para reordenar';
    grip.append(svgIcon('grip'));
    grip.addEventListener('pointerdown', (event) => startDrag(event, li, {
      list: $('list'),
      commit: (target) => commitMove(item, target),
    }));
    grip.addEventListener('keydown', (event) => moveWithKeyboard(event, item));
    li.append(grip);
  }

  if (editable) li.append(buildDelete(item, li));
  return li;
}

function buildCheck(item, editable, li) {
  const label = document.createElement('label');
  label.className = 'check';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.done;
  checkbox.disabled = !editable;
  checkbox.setAttribute('aria-label', item.text);
  checkbox.addEventListener('change', () => toggleItem(item, checkbox.checked, li));

  const box = document.createElement('span');
  box.className = 'box';
  box.setAttribute('aria-hidden', 'true');
  label.append(checkbox, box);
  return label;
}

function buildText(item, editable, li) {
  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = item.text;
  if (editable) {
    text.classList.add('editable');
    text.tabIndex = 0;
    text.setAttribute('role', 'button');
    text.setAttribute('aria-label', `Editar "${item.text}"`);
    text.title = 'Toque para editar';
    text.addEventListener('click', () => {
      // Soltar um compromisso arrastado não deve abrir a edição.
      if (Date.now() < app.suppressClickUntil) return;
      startEditing(li, item);
    });
    text.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        startEditing(li, item);
      }
    });
  }
  return text;
}

function buildDelete(item, li, onRemove = removeItem) {
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'del';
  del.append(svgIcon('trash'));
  del.setAttribute('aria-label', `Remover "${item.text}"`);
  del.title = 'Remover';
  del.addEventListener('click', () => onRemove(item, li));
  return del;
}

/* ------------------------------------------------------------------ Itens */

async function toggleItem(item, done, li) {
  li.classList.toggle('done', done);
  const willFinishAll = done && app.items.length > 1 && app.items.every((i) => i.id === item.id || i.done);
  if (willFinishAll) celebrate(li.querySelector('.box'));
  // Uma pausa curta deixa o check aparecer antes de o item descer para "Concluídos".
  await wait(done ? 260 : 0);
  run(app.store.updateItem(app.activeId, item.id, { done }));
}

function startEditing(li, item) {
  if (li.querySelector('.edit-input')) return;
  const text = li.querySelector('.text');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'edit-input';
  input.value = item.text;
  input.maxLength = 200;
  input.enterKeyHint = 'done';
  input.setAttribute('aria-label', 'Editar item');

  app.editingId = item.id;
  let settled = false;

  const finish = (keepChanges) => {
    if (settled) return;
    settled = true;
    const next = input.value.trim();
    app.editingId = null;

    if (keepChanges && next && next !== item.text) {
      run(app.store.updateItem(app.activeId, item.id, { text: next }));
    }
    if (app.pendingItemsRender || !keepChanges || !next || next === item.text) {
      app.pendingItemsRender = false;
      renderContent();
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') finish(true);
    else if (event.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));

  text.replaceWith(input);
  input.focus();
  input.select();
}

async function removeItem(item, li) {
  const boardId = app.activeId;
  li?.classList.add('leaving');
  await wait(180);
  const ok = await run(app.store.removeItem(boardId, item.id));
  if (!ok) {
    li?.classList.remove('leaving');
    return;
  }
  toast('Item removido', {
    label: 'Desfazer',
    run: () => run(app.store.restoreItem(boardId, item)),
  });
}

/* -------------------------------------------------------------- Anotações */

const SECRET_MASK = '••••••••';
const REVEAL_MS = 20000;

/** Senhas à mostra nesta tela; voltam a esconder sozinhas depois de um tempo. */
const revealed = new Map();

function renderNotes() {
  const list = $('notes-list');
  const editable = canEdit();
  // A mais nova aparece primeiro.
  const notes = [...app.items].reverse();
  list.textContent = '';
  for (const note of notes) list.append(buildNote(note, editable));
  $('notes-empty').hidden = notes.length > 0;
  $('notes-empty-text').textContent = editable
    ? 'Guarde senhas, códigos e lembretes. Escreva um título acima para começar.'
    : 'Quando alguém adicionar anotações, elas aparecem aqui.';
}

function buildNote(note, editable) {
  const li = document.createElement('li');
  li.className = 'note';
  li.dataset.id = note.id;

  const main = document.createElement(editable ? 'button' : 'div');
  main.className = 'note-main';
  if (editable) {
    main.type = 'button';
    main.title = 'Toque para abrir';
    main.addEventListener('click', () => openNoteDialog(note));
  }

  const title = document.createElement('strong');
  title.className = 'note-title';
  title.textContent = note.text;
  main.append(title);

  if (note.body) {
    const body = document.createElement('p');
    body.className = 'note-body';
    body.textContent = note.body;
    main.append(body);
  }
  li.append(main);

  if (note.secret) li.append(buildSecretRow(note));
  return li;
}

function buildSecretRow(note) {
  const row = document.createElement('div');
  row.className = 'note-secret';

  const key = document.createElement('span');
  key.className = 'note-secret-key';
  key.setAttribute('aria-hidden', 'true');
  key.textContent = '🔑';

  const value = document.createElement('span');
  value.className = 'note-secret-value';

  const eye = document.createElement('button');
  eye.type = 'button';
  eye.className = 'secret-btn';

  const paint = () => {
    const shown = revealed.has(note.id);
    value.textContent = shown ? note.secret : SECRET_MASK;
    value.classList.toggle('shown', shown);
    eye.textContent = '';
    eye.append(svgIcon(shown ? 'eye-off' : 'eye'));
    eye.setAttribute('aria-label', shown ? `Esconder senha de "${note.text}"` : `Mostrar senha de "${note.text}"`);
    eye.title = shown ? 'Esconder' : 'Mostrar';
  };

  eye.addEventListener('click', () => {
    if (revealed.has(note.id)) {
      clearTimeout(revealed.get(note.id));
      revealed.delete(note.id);
    } else {
      revealed.set(note.id, setTimeout(() => {
        revealed.delete(note.id);
        if (row.isConnected) paint();
      }, REVEAL_MS));
    }
    paint();
  });

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secret-btn';
  copy.append(svgIcon('copy'));
  copy.setAttribute('aria-label', `Copiar senha de "${note.text}"`);
  copy.title = 'Copiar';
  copy.addEventListener('click', () => copySecret(note.secret));

  paint();
  row.append(key, value, eye, copy);
  return row;
}

async function copySecret(secret) {
  try {
    await navigator.clipboard.writeText(secret);
    toast('Senha copiada');
  } catch {
    toast('Não deu para copiar. Toque no olho para ver a senha.');
  }
}

let editingNote = null;

function setSecretVisible(on) {
  const input = $('note-secret');
  const btn = $('note-secret-toggle');
  input.classList.toggle('masked', !on);
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Esconder senha' : 'Mostrar senha');
  btn.title = on ? 'Esconder senha' : 'Mostrar senha';
  btn.textContent = '';
  btn.append(svgIcon(on ? 'eye-off' : 'eye'));
}

/** Abre a anotação para editar, ou uma nova já com o título digitado. */
function openNoteDialog(note, title = '') {
  editingNote = note || null;
  $('dlg-note-title').textContent = note ? 'Anotação' : 'Nova anotação';
  $('note-title').value = note ? note.text : title;
  $('note-body').value = note?.body || '';
  $('note-secret').value = note?.secret || '';
  $('note-delete').hidden = !note;
  setSecretVisible(false);
  const board = activeBoard();
  $('note-privacy').textContent = app.mode === 'cloud'
    ? (board?.shared
      ? '🔒 Fica salvo na sua conta. As pessoas com acesso a este quadro também conseguem ver.'
      : '🔒 Fica salvo na sua conta e só aparece para você.')
    : '🔒 Fica salvo só neste aparelho, neste navegador.';
  $('dlg-note').style.setProperty('--accent', hexOf(colorOf(board)));
  $('dlg-note').showModal();
  const focusTarget = note ? null : (title ? $('note-body') : $('note-title'));
  focusTarget?.focus();
}

async function submitNoteDialog() {
  const text = $('note-title').value.trim();
  if (!text) return;
  const body = $('note-body').value.replace(/\s+$/, '');
  const secret = $('note-secret').value.trim();
  const boardId = app.activeId;
  if (editingNote) {
    const patch = {};
    if (text !== editingNote.text) patch.text = text;
    if (body !== (editingNote.body || '')) patch.body = body;
    if (secret !== (editingNote.secret || '')) patch.secret = secret;
    if (Object.keys(patch).length) run(app.store.updateItem(boardId, editingNote.id, patch));
  } else {
    run(app.store.addItem(boardId, text, { body, secret }));
  }
}

async function deleteEditingNote() {
  const note = editingNote;
  if (!note) return;
  $('dlg-note').close();
  const boardId = app.activeId;
  const ok = await run(app.store.removeItem(boardId, note.id));
  if (!ok) return;
  toast('Anotação removida', {
    label: 'Desfazer',
    run: () => run(app.store.restoreItem(boardId, note)),
  });
}

/* -------------------------------------------------------------- Novidade */

const NEWS_ID = 'notes';
let newsTimer = null;

/** Mostra o aviso da novidade uma vez por aparelho, sem atropelar outro diálogo. */
function maybeShowNews() {
  if (newsTimer || readPref('newsSeen', '') === NEWS_ID) return;
  newsTimer = setTimeout(() => {
    newsTimer = null;
    if (readPref('newsSeen', '') === NEWS_ID || document.querySelector('dialog[open]')) return;
    $('dlg-news').showModal();
  }, 900);
}

/* ------------------------------------------------- Reordenar (arrastar) */

/** Calcula um `order` entre os vizinhos para pôr o item na posição `index`. */
function orderForPosition(list, index) {
  const prev = list[index - 1];
  const next = list[index];
  if (prev && next) return (prev.order + next.order) / 2;
  if (prev) return prev.order + 1000;
  if (next) return next.order - 1000;
  return Date.now();
}

function commitMove(item, targetIndex) {
  const others = app.items.filter((i) => !i.done && i.id !== item.id);
  const order = orderForPosition(others, targetIndex);
  return run(app.store.updateItem(app.activeId, item.id, { order })).then((ok) => {
    if (!ok) renderContent();
  });
}

/**
 * Arrasta a linha `li` dentro de `list`. `commit(target)` grava a nova posição.
 * `capture` é o elemento que segue o dedo (o botão de arrastar, ou a própria
 * linha quando o arraste começa segurando o compromisso).
 */
function startDrag(event, li, { list, commit, capture }) {
  if (!canEdit() || event.button > 0) return;
  event.preventDefault();

  const rows = [...list.children];
  const index = rows.indexOf(li);
  if (index === -1) return;

  const rects = rows.map((row) => row.getBoundingClientRect());
  const step = rects.length > 1 ? rects[1].top - rects[0].top : rects[0].height;
  const startY = event.clientY;
  let target = index;

  app.dragging = true;
  li.classList.add('dragging');
  list.classList.add('is-dragging');
  const grip = capture || event.currentTarget;
  try { grip.setPointerCapture?.(event.pointerId); } catch { /* o dedo já saiu */ }

  const onMove = (e) => {
    const dy = e.clientY - startY;
    li.style.transform = `translateY(${dy}px) scale(1.02)`;
    const center = rects[index].top + rects[index].height / 2 + dy;

    target = index;
    for (let i = 0; i < rows.length; i += 1) {
      if (i === index) continue;
      const mid = rects[i].top + rects[i].height / 2;
      if (i > index && center > mid) target = i;
      if (i < index && center < mid && target >= index) target = i;
    }
    for (let i = 0; i < rows.length; i += 1) {
      if (i === index) continue;
      let shift = 0;
      if (index < target && i > index && i <= target) shift = -step;
      if (index > target && i >= target && i < index) shift = step;
      rows[i].style.transform = shift ? `translateY(${shift}px)` : '';
    }
  };

  const onUp = () => {
    grip.removeEventListener('pointermove', onMove);
    grip.removeEventListener('pointerup', onUp);
    grip.removeEventListener('pointercancel', onUp);
    list.classList.remove('is-dragging');
    li.classList.remove('dragging');
    app.dragging = false;
    app.suppressClickUntil = Date.now() + 400;

    if (target === index) {
      for (const row of rows) row.style.transform = '';
      if (app.pendingItemsRender) {
        app.pendingItemsRender = false;
        renderContent();
      }
      return;
    }
    // As linhas ficam deslocadas até a lista ser redesenhada; o FLIP parte
    // dessas posições e o movimento termina sem salto.
    app.pendingItemsRender = false;
    commit(target);
  };

  grip.addEventListener('pointermove', onMove);
  grip.addEventListener('pointerup', onUp);
  grip.addEventListener('pointercancel', onUp);
}

/** Setas ↑ ↓ no botão de arrastar movem o item sem precisar do mouse. */
function moveWithKeyboard(event, item) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const pending = app.items.filter((i) => !i.done);
  const index = pending.findIndex((i) => i.id === item.id);
  const target = index + (event.key === 'ArrowUp' ? -1 : 1);
  if (index === -1 || target < 0 || target >= pending.length) return;
  commitMove(item, target).then(() => {
    $('list').querySelector(`[data-id="${item.id}"] .grip`)?.focus();
  });
}

/* ----------------------------------------------------------- Comemoração */

function celebrate(origin) {
  toast('Tudo feito! 🎉');
  if (reducedMotion.matches || !origin) return;
  const rect = origin.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const colors = PALETTE.map(hexOf);

  for (let i = 0; i < 36; i += 1) {
    const piece = document.createElement('span');
    piece.className = 'confetti';
    piece.style.background = colors[i % colors.length];
    document.body.append(piece);

    const angle = Math.random() * Math.PI * 2;
    const speed = 80 + Math.random() * 160;
    const dx = Math.cos(angle) * speed;
    const dy = Math.sin(angle) * speed - 120;
    const spin = (Math.random() - 0.5) * 720;

    piece.animate([
      { transform: `translate(${x}px, ${y}px) rotate(0deg)`, opacity: 1 },
      { transform: `translate(${x + dx}px, ${y + dy}px) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${x + dx * 1.2}px, ${y + dy + 260}px) rotate(${spin}deg)`, opacity: 0 },
    ], { duration: 1200 + Math.random() * 500, easing: 'cubic-bezier(0.2, 0.7, 0.4, 1)' })
      .finished.finally(() => piece.remove());
  }
}

/* --------------------------------------------------------- Trocar quadro */

function selectBoard(id) {
  if (app.activeId === id) return;
  app.activeId = id;
  localStorage.setItem(activeKey(), id);
  syncItemsSubscription();
  renderBoards();
  renderPanel();

  const panel = $('panel');
  panel.classList.remove('switching');
  void panel.offsetWidth;
  panel.classList.add('switching');
  $('board-icon').classList.remove('pop');
  void $('board-icon').offsetWidth;
  $('board-icon').classList.add('pop');

  maybeShowNews();

  const board = activeBoard();
  if (board && app.store.registerProfile) {
    app.store.registerProfile(board).catch(() => {});
  }
}

/* ----------------------------------------------------------------- Agenda */

/** Abre uma agenda num dia (usado pelo destaque "Nas próximas 24 horas"). */
function openAgendaDay(boardId, date) {
  if (!app.boards.some((b) => b.id === boardId) || !isValidISODate(date)) return;
  app.calSelected = date;
  const d = parseISO(date);
  app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  if (app.activeId === boardId) {
    renderCalendar();
    renderAgendaDay();
  } else {
    selectBoard(boardId);
  }
  $('agenda-day-title').scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'center' });
}

function ensureCalState() {
  if (!app.calSelected || !isValidISODate(app.calSelected)) app.calSelected = todayISO();
  if (!app.calMonth) {
    const d = parseISO(app.calSelected);
    app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  }
}

function renderAgenda() {
  if (app.editingId || app.dragging) {
    app.pendingItemsRender = true;
    return;
  }
  ensureCalState();
  renderCalendar();
  renderAgendaDay();
  app.seenIds = new Set(app.items.map((i) => i.id));
}

function renderCalendar(direction = 0) {
  const { year, month } = app.calMonth;
  $('cal-label').textContent = formatMonthYear(year, month);

  const wk = $('cal-weekdays');
  if (!wk.dataset.filled) {
    for (const name of weekdayNames()) {
      const cell = document.createElement('span');
      cell.textContent = name;
      wk.append(cell);
    }
    wk.dataset.filled = '1';
  }

  // Por dia: quantos compromissos há e quantos ainda estão por vir. Dia em que
  // tudo já passou ou foi concluído fica com a bolinha apagada.
  const counts = new Map();
  const now = new Date();
  for (const item of app.items) {
    if (!isValidISODate(item.date)) continue;
    const c = counts.get(item.date) || { total: 0, ahead: 0 };
    c.total += 1;
    if (!item.done && !isPastEvent(item, now)) c.ahead += 1;
    counts.set(item.date, c);
  }

  const grid = $('cal-grid');
  grid.textContent = '';
  const today = todayISO();

  if (direction) {
    grid.style.setProperty('--from', `${direction * 16}px`);
    grid.classList.remove('slide');
    void grid.offsetWidth;
    grid.classList.add('slide');
  }

  for (const week of monthMatrix(year, month)) {
    for (const cell of week) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-day';
      btn.setAttribute('role', 'gridcell');
      if (!cell.inMonth) btn.classList.add('cal-out');
      if (cell.iso === today) btn.classList.add('cal-today');
      if (cell.iso === app.calSelected) btn.classList.add('cal-selected');

      const num = document.createElement('span');
      num.className = 'cal-num';
      num.textContent = cell.day;
      btn.append(num);

      const c = counts.get(cell.iso);
      if (c) {
        const dot = document.createElement('span');
        dot.className = c.ahead ? 'cal-dot' : 'cal-dot cal-dot-off';
        dot.textContent = c.ahead > 1 ? String(c.ahead) : '';
        btn.append(dot);
        btn.setAttribute('aria-label', c.ahead
          ? `${cell.day}: ${c.ahead} compromisso${c.ahead === 1 ? '' : 's'} pela frente`
          : `${cell.day}: ${c.total === 1 ? 'compromisso já passou ou foi concluído' : 'compromissos já passaram ou foram concluídos'}`);
      }

      btn.addEventListener('click', () => {
        app.calSelected = cell.iso;
        const d = parseISO(cell.iso);
        const changedMonth = d.getMonth() !== app.calMonth.month;
        const dir = d < new Date(app.calMonth.year, app.calMonth.month, 1) ? -1 : 1;
        app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
        renderCalendar(changedMonth ? dir : 0);
        renderAgendaDay();
      });

      grid.append(btn);
    }
  }
}

function renderAgendaDay() {
  const editable = canEdit();
  $('agenda-day-title').textContent = formatDayLong(app.calSelected);
  $('agenda-form').hidden = !editable;

  const dateInput = $('agenda-date');
  if (document.activeElement !== dateInput) dateInput.value = app.calSelected;

  const events = app.items.filter((item) => item.date === app.calSelected);
  const list = $('agenda-list');
  flip([list], () => {
    list.textContent = '';
    for (const event of events) list.append(buildEvent(event, editable));
  });
  $('agenda-empty').hidden = events.length > 0;
  $('agenda-reorder-tip').hidden = !editable || events.length < 2 || readPref('reorderTipSeen', false);
}

/** O compromisso já passou? (dia anterior, ou hoje com horário que já foi) */
function isPastEvent(item, now = new Date()) {
  const today = todayISO();
  if (item.date < today) return true;
  if (item.date > today || !/^\d{2}:\d{2}$/.test(item.time || '')) return false;
  const [h, m] = item.time.split(':').map(Number);
  return h * 60 + m < now.getHours() * 60 + now.getMinutes();
}

/** Segurar o compromisso (≈ 0,4 s) e arrastar para cima ou para baixo. */
function setupLongPressDrag(li, item) {
  li.addEventListener('pointerdown', (down) => {
    if (!canEdit() || down.button > 0 || app.dragging) return;
    if (down.target.closest('input, button, label, .edit-input')) return;

    const cleanup = () => {
      clearTimeout(timer);
      li.removeEventListener('pointermove', onMove);
      li.removeEventListener('pointerup', cleanup);
      li.removeEventListener('pointercancel', cleanup);
      li.classList.remove('pressing');
    };
    const onMove = (e) => {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 8) cleanup();
    };
    const timer = setTimeout(() => {
      cleanup();
      navigator.vibrate?.(15);
      if (!readPref('reorderTipSeen', false)) {
        writePref('reorderTipSeen', true);
        $('agenda-reorder-tip').hidden = true;
      }
      startDrag(down, li, {
        list: $('agenda-list'),
        commit: (target) => commitEventMove(item, target),
        capture: li,
      });
    }, 380);

    li.classList.add('pressing');
    li.addEventListener('pointermove', onMove);
    li.addEventListener('pointerup', cleanup);
    li.addEventListener('pointercancel', cleanup);
  });
  // Enquanto arrasta, o dedo move o compromisso e não rola a página.
  li.addEventListener('touchmove', (e) => { if (app.dragging) e.preventDefault(); }, { passive: false });
  li.addEventListener('contextmenu', (e) => { if (canEdit()) e.preventDefault(); });
}

function commitEventMove(item, targetIndex) {
  const others = app.items.filter((i) => i.date === item.date && i.id !== item.id);
  const order = orderForPosition(others, targetIndex);
  return run(app.store.updateItem(app.activeId, item.id, { order })).then((ok) => {
    if (!ok) renderContent();
  });
}

function buildEvent(item, editable) {
  const li = document.createElement('li');
  li.className = item.done ? 'event done' : 'event';
  if (!item.done && isPastEvent(item)) li.classList.add('past');
  li.dataset.id = item.id;
  if (app.seenIds && !app.seenIds.has(item.id)) li.classList.add('enter');

  li.append(buildCheck(item, editable, li));

  let timeEl;
  if (editable) {
    timeEl = document.createElement('input');
    timeEl.className = 'event-time';
    setupTimeInput(timeEl, item.time || '', { onInvalid: (tries) => { shake(timeEl); if (tries >= 2) toast(TIME_HINT); } });
    timeEl.placeholder = 'Dia todo';
    timeEl.setAttribute('aria-label', 'Horário');
    timeEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') timeEl.blur(); });
    timeEl.addEventListener('change', () => {
      const time = parseTimeInput(timeEl.value);
      if (time === null) {
        timeEl.value = item.time || '';
        shake(timeEl);
        return;
      }
      timeEl.value = time;
      if (time === (item.time || '')) return;
      run(app.store.updateItem(app.activeId, item.id, { time, order: eventOrder(item.date, time) }));
    });
  } else {
    timeEl = document.createElement('span');
    timeEl.className = 'event-time';
    timeEl.textContent = item.time || 'Dia todo';
  }

  li.append(timeEl, buildText(item, editable, li));
  if (item.series) {
    const badge = document.createElement('span');
    badge.className = 'event-repeat';
    badge.textContent = '🔁';
    const label = `Repete ${repeatInfo(item.repeat).short || ''}`.trim();
    badge.title = label;
    badge.setAttribute('aria-label', label);
    li.append(badge);
  }
  if (editable) {
    li.append(buildDelete(item, li, item.series ? removeEvent : removeItem));
    setupLongPressDrag(li, item);
  }
  return li;
}

async function addEvent(event) {
  event.preventDefault();
  if (!canEdit() || !app.activeId) return;

  const text = $('agenda-text').value.trim();
  const date = $('agenda-date').value || app.calSelected;
  const time = app.formAllDay ? '' : parseTimeInput($('agenda-time').value);
  if (time === null) {
    $('agenda-time').focus();
    shake($('agenda-time'));
    showTimeHint(true);
    return;
  }
  if (!text) {
    $('agenda-text').focus();
    shake($('agenda-text'));
    return;
  }
  if (!isValidISODate(date)) return;

  $('agenda-text').value = '';
  $('agenda-time').value = '';
  showTimeHint(false);

  app.calSelected = date;
  const d = parseISO(date);
  app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar();
  renderAgendaDay();

  const repeat = app.formRepeat;
  if (repeat) cycleFormRepeat(''); // volta para "Não repete"
  if (app.formAllDay) setFormAllDay(false);
  if (repeat) {
    const series = newId();
    const list = repeatDates(date, repeat).map((d) => ({ text, date: d, time, order: eventOrder(d, time), series, repeat }));
    const ok = await run(app.store.addItems(app.activeId, list));
    if (ok) toast(`Repete ${repeatInfo(repeat).short}: ${list.length} datas na agenda`);
  } else {
    await run(app.store.addItem(app.activeId, text, { date, time, order: eventOrder(date, time) }));
  }
  $('agenda-text').focus();
}

/** Liga/desliga "Dia todo" no formulário: sem horário, o campo some. */
function setFormAllDay(on) {
  app.formAllDay = on;
  $('agenda-allday').setAttribute('aria-pressed', String(on));
  $('agenda-time').hidden = on;
  if (on) {
    $('agenda-time').value = '';
    showTimeHint(false);
  }
}

/** Cada toque em "Repetir" passa para a próxima opção. */
function cycleFormRepeat(to) {
  const index = REPEATS.findIndex((r) => r.id === app.formRepeat);
  const next = typeof to === 'string' ? repeatInfo(to) : REPEATS[(index + 1) % REPEATS.length];
  app.formRepeat = next.id;
  $('agenda-repeat-label').textContent = next.label;
  $('agenda-repeat').setAttribute('aria-pressed', String(Boolean(next.id)));
}

/** Apagar um compromisso que se repete: só este, ou este e os próximos. */
async function removeEvent(item, li) {
  const boardId = app.activeId;
  const rest = app.items.filter((i) => i.series === item.series && i.date >= item.date);
  let gone = [item];
  if (rest.length > 1) {
    const answer = await confirmAction({
      title: 'Compromisso que se repete',
      text: `"${item.text}" se repete ${repeatInfo(item.repeat).short || ''}. O que você quer apagar?`,
      ok: 'Este e os próximos',
      alt: 'Só este',
    });
    if (!answer) return;
    if (answer === true) gone = rest;
  }
  li?.classList.add('leaving');
  await wait(180);
  const ok = await run(app.store.removeItems(boardId, gone.map((i) => i.id)));
  if (!ok) {
    li?.classList.remove('leaving');
    return;
  }
  toast(gone.length > 1 ? `${gone.length} compromissos removidos` : 'Item removido', {
    label: 'Desfazer',
    run: () => run(app.store.restoreItems(boardId, gone)),
  });
}

function shiftMonth(delta) {
  ensureCalState();
  const d = new Date(app.calMonth.year, app.calMonth.month + delta, 1);
  app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar(delta);
}

const TIME_HINT = 'Esse horário não existe. Use de 0:00 a 23:59, como 6:30 ou 14:45.';

function showTimeHint(show) {
  const hint = $('agenda-time-hint');
  hint.textContent = show ? TIME_HINT : '';
  hint.hidden = !show;
}

function shake(el) {
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

/* ------------------------------------------------------- Confirmação */

/** Substitui o confirm() do navegador por um diálogo com a cara do app. */
function confirmAction({ title, text, ok = 'Excluir', alt = '' }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-confirm');
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = ok;
    $('confirm-alt').textContent = alt;
    $('confirm-alt').hidden = !alt;

    let answered = false;
    const answer = (value) => {
      if (answered) return;
      answered = true;
      if (dlg.open) dlg.close();
      resolve(value);
    };

    $('confirm-ok').onclick = () => answer(true);
    $('confirm-alt').onclick = () => answer('alt');
    $('confirm-cancel').onclick = () => answer(false);
    dlg.addEventListener('close', () => answer(false), { once: true });
    dlg.showModal();
    $('confirm-cancel').focus();
  });
}

/* --------------------------------------------------------- Quadro: diálogo */

function buildEmojiPicker() {
  const picker = $('emoji-picker');
  picker.textContent = '';
  const choices = EMOJIS.includes(app.pickedEmoji) ? EMOJIS : [app.pickedEmoji, ...EMOJIS];
  for (const emoji of choices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emoji';
    btn.textContent = emoji;
    btn.dataset.emoji = emoji;
    btn.setAttribute('aria-label', `Ícone ${emoji}`);
    btn.setAttribute('aria-pressed', String(emoji === app.pickedEmoji));
    btn.addEventListener('click', () => {
      app.pickedEmoji = emoji;
      for (const other of picker.children) {
        other.setAttribute('aria-pressed', String(other.dataset.emoji === emoji));
      }
      renderBoardPreview();
    });
    picker.append(btn);
  }
}

function buildColorPicker() {
  const picker = $('color-picker');
  picker.textContent = '';
  for (const color of PALETTE) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch';
    btn.dataset.color = color.id;
    btn.style.setProperty('--swatch', hexOf(color));
    btn.title = color.name;
    btn.setAttribute('aria-label', `Cor ${color.name}`);
    btn.setAttribute('aria-pressed', String(color.id === app.pickedColor));
    btn.addEventListener('click', () => {
      app.pickedColor = color.id;
      for (const other of picker.children) {
        other.setAttribute('aria-pressed', String(other.dataset.color === color.id));
      }
      renderBoardPreview();
    });
    picker.append(btn);
  }
}

/** A prévia e o próprio diálogo assumem a cor escolhida enquanto se edita. */
function renderBoardPreview() {
  const color = PALETTE.find((p) => p.id === app.pickedColor) || PALETTE[0];
  $('dlg-board').style.setProperty('--accent', hexOf(color));
  $('preview-icon').textContent = app.pickedEmoji;
  $('preview-name').textContent = $('board-name').value.trim()
    || (app.boardDialogMode === 'edit' ? 'Sem nome' : 'Novo quadro');
}

function selectedBoardType() {
  return boardType(document.querySelector('input[name="board-type"]:checked')?.value);
}

function nextFreeColor() {
  const used = new Set(app.boards.map((b) => colorOf(b).id));
  return (PALETTE.find((p) => !used.has(p.id)) || PALETTE[app.boards.length % PALETTE.length]).id;
}

function openBoardDialog(mode) {
  const board = activeBoard();
  app.boardDialogMode = mode;
  const editing = mode === 'edit' && board;

  // O tipo só é escolhido na criação; um quadro existente não muda de tipo.
  $('type-field').hidden = Boolean(editing);
  const typeValue = editing ? boardType(board.type) : 'list';
  const radio = document.querySelector(`input[name="board-type"][value="${typeValue}"]`);
  if (radio) radio.checked = true;

  app.pickedEmoji = editing ? board.icon : EMOJIS[0];
  app.pickedColor = editing ? colorOf(board).id : nextFreeColor();

  $('dlg-board-title').textContent = editing ? 'Editar quadro' : 'Novo quadro';
  $('board-name').value = editing ? board.name : '';
  $('board-delete').hidden = !editing;

  buildEmojiPicker();
  buildColorPicker();
  renderBoardPreview();
  $('dlg-board').showModal();
  if (!editing) $('board-name').focus();
}

async function submitBoardDialog() {
  const name = $('board-name').value.trim();
  if (!name) return;

  if (app.boardDialogMode === 'edit') {
    await run(app.store.updateBoard(app.activeId, { name, icon: app.pickedEmoji, color: app.pickedColor }));
    return;
  }

  try {
    const id = await app.store.createBoard({
      name,
      icon: app.pickedEmoji,
      color: app.pickedColor,
      type: selectedBoardType(),
    });
    selectBoard(id);
    if (selectedBoardType() !== 'agenda') $('composer-input').focus();
  } catch (err) {
    console.error(err);
    toast(describeError(err));
  }
}

async function deleteActiveBoard() {
  const board = activeBoard();
  if (!board) return;
  const ok = await confirmAction({
    title: `Excluir "${board.name}"?`,
    text: board.shared
      ? 'O quadro e todos os itens somem para você e para todas as pessoas com quem ele foi compartilhado. Não dá para desfazer.'
      : 'O quadro e todos os itens serão apagados. Não dá para desfazer.',
    ok: 'Excluir quadro',
  });
  if (!ok) return;
  $('dlg-board').close();
  await run(app.store.deleteBoard(board.id), 'Quadro excluído');
}

async function clearDone() {
  const count = app.items.filter((i) => i.done).length;
  if (!count) return;
  const ok = await confirmAction({
    title: 'Limpar concluídos?',
    text: `${countLabel(count, 'item concluído será apagado', 'itens concluídos serão apagados')}.`,
    ok: 'Limpar',
  });
  if (!ok) return;
  for (const li of $('done-list').children) li.classList.add('leaving');
  await wait(180);
  await run(app.store.clearDone(app.activeId), 'Concluídos apagados');
}

/* ---------------------------------------------------- Compartilhar: diálogo */

function inviteMessage(board, email) {
  const url = `${location.origin}${location.pathname}`;
  return `Oi! Te convidei para o quadro "${board.icon} ${board.name}" no Quadro Branco. ` +
    `É só abrir ${url} e entrar com a conta Google ${email} — o quadro já vai estar lá.`;
}

function openMembersDialog() {
  const board = activeBoard();
  if (!board) return;
  $('invite-sent').hidden = true;
  $('invite-error').hidden = true;
  $('invite-email').value = '';
  renderMembersDialog();
  $('dlg-members').showModal();
  if (!$('form-invite').hidden && matchMedia('(hover: hover)').matches) $('invite-email').focus();
}

function renderMembersDialog() {
  const board = activeBoard();
  if (!board) return;

  $('members-title').textContent = `Compartilhar "${board.name}"`;

  if (!app.store.capabilities.sharing) {
    $('share-locked').hidden = false;
    $('btn-share-signin').hidden = !isConfigured();
    $('share-locked-text').textContent = isConfigured()
      ? 'Entre com sua conta Google para convidar quem você quiser. O que um marcar aparece na hora para o outro.'
      : 'O compartilhamento precisa da conta Google, que ainda não foi configurada neste app (veja o README).';
    $('form-invite').hidden = true;
    $('members-block').hidden = true;
    $('btn-leave').hidden = true;
    $('members-actions').hidden = true;
    return;
  }
  $('members-actions').hidden = false;

  const isOwner = board.myRole === 'owner';
  $('share-locked').hidden = true;
  $('form-invite').hidden = !isOwner;
  $('members-block').hidden = false;
  $('btn-leave').hidden = isOwner;
  $('members-heading').textContent = `Quem tem acesso (${board.memberEmails.length})`;

  const list = $('members-list');
  list.textContent = '';
  const ordered = [...board.memberEmails].sort((a, b) => {
    const rank = (email) => (board.roles[email] === 'owner' ? 0 : email === app.store.me ? 1 : 2);
    return rank(a) - rank(b);
  });
  for (const email of ordered) list.append(buildMemberRow(board, email, isOwner));
}

function buildMemberRow(board, email, isOwner) {
  const role = board.roles[email] || 'viewer';
  const profile = board.profiles?.[email];
  const isMe = email === app.store.me;
  const pending = !profile;

  const li = document.createElement('li');
  li.className = pending ? 'member pending' : 'member';

  const avatar = document.createElement('span');
  avatar.className = 'member-avatar';
  if (profile?.photo) {
    const img = document.createElement('img');
    img.src = profile.photo;
    img.alt = '';
    img.width = 40;
    img.height = 40;
    avatar.append(img);
  } else {
    avatar.textContent = pending ? '✉️' : initialOf(profile?.name || email);
  }

  const info = document.createElement('div');
  info.className = 'member-info';

  const name = document.createElement('strong');
  name.textContent = (profile?.name || email) + (isMe ? ' (você)' : '');
  info.append(name);

  if (pending) {
    const badge = document.createElement('span');
    badge.className = 'pending-badge';
    badge.textContent = 'Ainda não entrou';
    if (isOwner) {
      const resend = document.createElement('button');
      resend.type = 'button';
      resend.textContent = 'Avisar de novo';
      resend.addEventListener('click', () => showInviteSent(board, email, true));
      badge.append(' · ', resend);
    }
    info.append(badge);
  } else {
    const detail = document.createElement('span');
    detail.textContent = email;
    info.append(detail);
  }

  li.append(avatar, info);

  if (role === 'owner') {
    const tag = document.createElement('span');
    tag.className = 'role-tag owner';
    tag.textContent = ROLE_LABEL.owner;
    li.append(tag);
    return li;
  }

  if (!isOwner) {
    const tag = document.createElement('span');
    tag.className = 'role-tag';
    tag.textContent = ROLE_LABEL[role];
    li.append(tag);
    return li;
  }

  const select = document.createElement('select');
  select.className = 'role-select';
  select.setAttribute('aria-label', `Permissão de ${email}`);
  for (const value of ['editor', 'viewer']) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = ROLE_LABEL[value];
    option.selected = value === role;
    select.append(option);
  }
  select.addEventListener('change', () => {
    run(app.store.setMemberRole(activeBoard() || board, email, select.value), 'Permissão atualizada');
  });

  // Remover pede um segundo toque: o botão vira "Remover?" por alguns segundos.
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'del';
  remove.append(svgIcon('close'));
  remove.setAttribute('aria-label', `Remover ${email}`);
  remove.title = 'Remover do quadro';
  let armed = null;
  remove.addEventListener('click', async () => {
    if (!armed) {
      remove.textContent = 'Remover?';
      remove.classList.add('confirming');
      armed = setTimeout(() => {
        armed = null;
        remove.textContent = '';
        remove.append(svgIcon('close'));
        remove.classList.remove('confirming');
      }, 3000);
      return;
    }
    clearTimeout(armed);
    li.classList.add('leaving');
    await run(app.store.removeMember(activeBoard() || board, email), 'Pessoa removida do quadro');
  });

  li.append(select, remove);
  return li;
}

function showInviteSent(board, email, isReminder = false) {
  const message = inviteMessage(board, email);
  $('invite-sent-title').textContent = isReminder ? `Avisar ${email}` : `Pronto! ${email} já tem acesso`;
  $('invite-sent-note').textContent = 'O app não manda e-mail sozinho. Mande o convite para a pessoa entrar com essa conta Google:';
  $('share-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(message)}`;

  const native = $('share-native');
  native.hidden = typeof navigator.share !== 'function';
  native.onclick = () => {
    navigator.share({ title: 'Quadro Branco', text: message }).catch(() => {});
  };

  $('share-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast('Convite copiado! Cole na conversa com a pessoa.');
    } catch {
      toast('Não deu para copiar automaticamente.');
    }
  };

  const box = $('invite-sent');
  box.hidden = true;
  void box.offsetWidth;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
}

function showInviteError(message) {
  const error = $('invite-error');
  error.textContent = message;
  error.hidden = false;
  shake($('invite-email'));
  $('invite-email').focus();
}

async function submitInvite(event) {
  event.preventDefault();
  const board = activeBoard();
  if (!board) return;

  const email = normalizeEmail($('invite-email').value);
  $('invite-error').hidden = true;

  if (!email) return showInviteError('Digite o e-mail da conta Google da pessoa.');
  if (!isValidEmail(email)) return showInviteError('Esse e-mail parece incompleto. Confira e tente de novo.');
  if (email === app.store.me) return showInviteError('Esse é o seu próprio e-mail. 🙂');
  if (board.memberEmails.includes(email)) return showInviteError('Essa pessoa já está no quadro.');

  const role = document.querySelector('input[name="invite-role"]:checked')?.value === 'viewer' ? 'viewer' : 'editor';
  const submit = $('invite-submit');
  submit.disabled = true;
  submit.textContent = 'Convidando…';

  const ok = await run(app.store.addMember(board, email, role));

  submit.disabled = false;
  submit.textContent = 'Convidar';
  if (!ok) return;

  $('invite-email').value = '';
  renderMembersDialog();
  showInviteSent(activeBoard() || board, email);
}

async function leaveBoard() {
  const board = activeBoard();
  if (!board) return;
  const ok = await confirmAction({
    title: `Sair de "${board.name}"?`,
    text: 'Você perde o acesso até ser convidado de novo.',
    ok: 'Sair do quadro',
  });
  if (!ok) return;
  $('dlg-members').close();
  await run(app.store.leaveBoard(board), 'Você saiu do quadro');
}

/* -------------------------------------------------------------- Conta */

async function handleSignIn() {
  try {
    await signIn();
  } catch (err) {
    console.error(err);
    toast(describeError(err));
  }
}

function openAccountDialog() {
  $('account-name').textContent = app.user?.name || '';
  $('account-email').textContent = app.user?.email || '';
  const photo = $('account-photo');
  photo.hidden = !app.user?.photo;
  if (app.user?.photo) photo.src = app.user.photo;
  $('dlg-account').showModal();
}

async function handleUser(user) {
  clearTimeout(app.signinFallback);
  app.user = user;
  writeLastUser(user);

  if (!user) {
    useStore(app.localStore, 'local');
    useRemindersStore(app.localStore, 'local');
    useGcal(null);
    return;
  }

  try {
    const fb = await loadFirebase();
    useStore(createCloudStore(fb, user), 'cloud');
    useRemindersStore(app.store, 'cloud', user, fb);
    useGcal(fb);
    maybeOfferImport(user);
  } catch (err) {
    console.error(err);
    toast(describeError(err));
    useStore(app.localStore, 'local');
    useRemindersStore(app.localStore, 'local');
  }
}

function maybeOfferImport(user) {
  if (localStorage.getItem(importKey(user.uid))) return;

  const boards = app.localStore.exportAll().filter((b) => b.items.length > 0);
  if (boards.length === 0) return;

  const items = boards.reduce((sum, b) => sum + b.items.length, 0);
  $('import-text').textContent =
    `Encontramos ${boards.length} quadro${boards.length === 1 ? '' : 's'} com ${items} item${items === 1 ? '' : 's'} salvos neste navegador. ` +
    'Quer copiar para a sua conta? Os dados locais continuam intactos.';

  $('btn-import').onclick = async () => {
    $('dlg-import').close();
    localStorage.setItem(importKey(user.uid), String(Date.now()));
    await run(app.store.importBoards(boards), 'Listas enviadas para a sua conta');
  };
  $('dlg-import').addEventListener('close', () => {
    localStorage.setItem(importKey(user.uid), String(Date.now()));
  }, { once: true });

  $('dlg-import').showModal();
}

/* --------------------------------------------------------------- PWA */

function setupInstall() {
  const button = $('btn-install');
  let deferred = null;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event;
    button.hidden = false;
  });

  button.addEventListener('click', async () => {
    if (!deferred) return;
    button.hidden = true;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    button.hidden = true;
    toast('Quadro Branco instalado!');
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  const hadController = Boolean(navigator.serviceWorker.controller);

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          worker?.addEventListener('statechange', () => {
            // Só avisa em atualizações, não na primeira instalação.
            if (worker.state === 'activated' && hadController) {
              toast('Nova versão do app disponível', { label: 'Atualizar', run: () => location.reload() });
            }
          });
        });
      })
      .catch((err) => {
        console.warn('Service worker não registrado.', err);
      });
  });
}

/* -------------------------------------------------------------- Início */

function bindUi() {
  const composer = $('composer');
  const composerInput = $('composer-input');
  const syncComposer = () => composer.classList.toggle('is-empty', !composerInput.value.trim());
  composerInput.addEventListener('input', syncComposer);
  syncComposer();

  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = composerInput.value.trim();
    if (!text || !app.activeId) {
      composerInput.focus();
      return;
    }
    composerInput.value = '';
    syncComposer();
    if (activeBoard()?.type === 'notes') {
      openNoteDialog(null, text);
      return;
    }
    composerInput.focus();
    run(app.store.addItem(app.activeId, text));
  });

  $('btn-clear').addEventListener('click', clearDone);
  $('done-toggle').addEventListener('click', () => {
    app.showDone = !app.showDone;
    writePref('showDone', app.showDone);
    renderContent();
  });

  $('btn-new-board').addEventListener('click', () => openBoardDialog('create'));
  $('btn-first-board').addEventListener('click', () => openBoardDialog('create'));
  $('btn-board-edit').addEventListener('click', () => openBoardDialog('edit'));
  $('form-board').addEventListener('submit', () => submitBoardDialog());
  $('board-delete').addEventListener('click', deleteActiveBoard);
  $('board-name').addEventListener('input', renderBoardPreview);

  // Ao alternar o tipo, sugere o ícone padrão correspondente.
  for (const radio of document.querySelectorAll('input[name="board-type"]')) {
    radio.addEventListener('change', () => {
      // Só troca se o ícone atual ainda for o sugerido de algum tipo.
      if (Object.values(TYPE_EMOJI).includes(app.pickedEmoji)) app.pickedEmoji = TYPE_EMOJI[boardType(radio.value)];
      buildEmojiPicker();
      renderBoardPreview();
    });
  }

  setupTimeInput($('agenda-time'), '', {
    onInvalid: (tries) => { shake($('agenda-time')); if (tries >= 2) showTimeHint(true); },
    onValid: () => showTimeHint(false),
  });
  $('agenda-time').placeholder = 'Horário (--:--)';
  $('agenda-form').addEventListener('submit', addEvent);
  $('agenda-allday').addEventListener('click', () => setFormAllDay(!app.formAllDay));
  $('agenda-repeat').addEventListener('click', () => cycleFormRepeat());
  // A bolinha de hoje apaga quando o horário passa: redesenha ao voltar ao app.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activeBoard()?.type === 'agenda' && !app.dragging) renderAgenda();
  });
  $('cal-prev').addEventListener('click', () => shiftMonth(-1));
  $('cal-next').addEventListener('click', () => shiftMonth(1));
  $('cal-today').addEventListener('click', () => {
    app.calSelected = todayISO();
    const d = parseISO(app.calSelected);
    app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
    renderCalendar();
    renderAgendaDay();
  });

  $('btn-members').addEventListener('click', openMembersDialog);
  $('form-invite').addEventListener('submit', submitInvite);
  $('invite-email').addEventListener('input', () => { $('invite-error').hidden = true; });
  $('btn-leave').addEventListener('click', leaveBoard);
  $('btn-share-signin').addEventListener('click', () => {
    $('dlg-members').close();
    handleSignIn();
  });

  $('status').addEventListener('click', handleStatusClick);
  $('btn-signin').addEventListener('click', handleSignIn);
  $('btn-account').addEventListener('click', openAccountDialog);
  $('btn-signout').addEventListener('click', async () => {
    $('dlg-account').close();
    await beforeSignOut();
    await run(signOutUser());
  });

  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }

  // Tocar fora de um diálogo (no fundo escurecido) fecha o diálogo.
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      if (!inside) dialog.close();
    });
  }

  $('dlg-board').addEventListener('close', () => $('dlg-board').style.removeProperty('--accent'));

  $('dlg-news').addEventListener('close', () => writePref('newsSeen', NEWS_ID));
  $('btn-news-try').addEventListener('click', () => {
    $('dlg-news').close();
    const existing = app.boards.find((b) => b.type === 'notes');
    if (existing) {
      selectBoard(existing.id);
      return;
    }
    openBoardDialog('create');
    const radio = document.querySelector('input[name="board-type"][value="notes"]');
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    $('board-name').value = 'Anotações';
    renderBoardPreview();
  });

  $('form-note').addEventListener('submit', () => submitNoteDialog());
  $('note-delete').addEventListener('click', deleteEditingNote);
  $('note-secret-toggle').addEventListener('click', () => setSecretVisible($('note-secret').classList.contains('masked')));
  $('dlg-note').addEventListener('close', () => {
    editingNote = null;
    $('note-secret').value = '';
    setSecretVisible(false);
  });

  $('boards').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const index = app.boards.findIndex((b) => b.id === app.activeId);
    if (index === -1) return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = app.boards[(index + step + app.boards.length) % app.boards.length];
    selectBoard(next.id);
    $('boards').querySelector(`[data-id="${next.id}"]`)?.focus();
  });

  window.addEventListener('online', renderStatus);
  window.addEventListener('offline', renderStatus);
  onThemeChange(() => {
    applyTheme();
    renderBoards();
    renderUpcoming();
  });
}

function start() {
  bindUi();
  setupInstall();
  registerServiceWorker();
  setupReminders();
  setupUpcoming({ onOpen: openAgendaDay, colorOf: (board) => hexOf(colorOf(board)) });
  setupSettings();
  setupGcal();

  app.localStore = createLocalStore();
  const lastUser = isConfigured() ? readLastUser() : null;
  if (lastUser) {
    // Estava logado: em vez de mostrar o modo local (parecia que tinha saído
    // da conta) enquanto o login carrega, mostra a conta e o "carregando".
    app.user = lastUser;
    app.mode = 'connecting';
    app.loaded = false;
    renderAccount();
    renderStatus();
    renderLayout();
    // Se o login não responder (sem rede na primeira abertura), segue local.
    app.signinFallback = setTimeout(() => {
      if (app.mode !== 'connecting') return;
      app.user = null;
      useStore(app.localStore, 'local');
      useRemindersStore(app.localStore, 'local');
      toast('Não deu para entrar na conta agora. Mostrando o que está salvo neste aparelho.');
    }, SIGNIN_FALLBACK_MS);
  } else {
    useStore(app.localStore, 'local');
    useRemindersStore(app.localStore, 'local');
  }

  watchUser(handleUser).catch((err) => {
    // Sem rede na primeira visita o SDK de login não carrega; o modo local segue normal.
    console.warn('Login indisponível agora.', err);
    if (app.mode === 'connecting') {
      clearTimeout(app.signinFallback);
      app.user = null;
      useStore(app.localStore, 'local');
      useRemindersStore(app.localStore, 'local');
    }
  });
}

start();
