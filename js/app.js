import {
  $, toast, describeError, initialOf, normalizeEmail,
  todayISO, parseISO, toISODate, eventOrder, isValidISODate,
  monthMatrix, weekdayNames, formatMonthYear, formatDayLong,
} from './util.js';
import { createLocalStore } from './local-store.js';
import { createCloudStore } from './cloud-store.js';
import { isConfigured, loadFirebase, signIn, signOutUser, watchUser } from './firebase.js';

const EMOJIS = ['📝', '📅', '🎁', '🛒', '🏠', '💼', '✈️', '📚', '💪', '🍽️', '🎬', '💡'];
const ROLE_LABEL = { owner: 'Dono', editor: 'Pode editar', viewer: 'Somente leitura' };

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
  pendingItemsRender: false,
  unsubBoards: null,
  unsubItems: null,
  boardDialogMode: 'create',
  pickedEmoji: EMOJIS[0],
  calSelected: null,
  calMonth: null,
};

const activeKey = () => `quadro-branco:active:${app.mode}`;
const importKey = (uid) => `quadro-branco:imported:${uid}`;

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
  renderHint();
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

function renderHint() {
  const hint = $('hint');
  if (!isConfigured()) {
    hint.textContent = 'Modo local: tudo fica salvo neste navegador. Para entrar com o Google e compartilhar quadros, preencha firebase-config.js (instruções no README).';
  } else if (app.mode === 'cloud') {
    hint.textContent = `Sincronizado na conta ${app.user?.email}. Toque duas vezes em um item para editá-lo.`;
  } else {
    hint.textContent = 'Modo local: tudo fica salvo neste navegador. Entre com o Google para sincronizar entre dispositivos e compartilhar.';
  }
}

function renderBoards() {
  const nav = $('boards');
  nav.textContent = '';

  for (const board of app.boards) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'tab';
    tab.dataset.id = board.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'panel');
    tab.setAttribute('aria-selected', String(board.id === app.activeId));
    tab.tabIndex = board.id === app.activeId ? 0 : -1;

    const icon = document.createElement('span');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = board.icon;

    const name = document.createElement('span');
    name.textContent = board.name;

    tab.append(icon, name);

    if (board.shared) {
      const mark = document.createElement('span');
      mark.className = 'share-mark';
      mark.textContent = '👥';
      mark.title = 'Quadro compartilhado';
      tab.append(mark);
    }

    tab.addEventListener('click', () => selectBoard(board.id));
    nav.append(tab);
  }
}

function renderPanel() {
  const board = activeBoard();
  if (!board) return;

  $('board-title').textContent = `${board.icon} ${board.name}`;

  const shared = $('shared-tag');
  shared.hidden = !board.shared;
  if (board.shared) {
    const count = board.memberEmails.length;
    shared.textContent = `${count} pessoa${count === 1 ? '' : 's'}`;
  }

  const editable = canEdit();
  const isAgenda = board.type === 'agenda';

  $('agenda').hidden = !isAgenda;
  $('list').hidden = isAgenda;
  $('composer').hidden = isAgenda || !editable;
  $('readonly-note').hidden = editable;
  $('btn-board-edit').hidden = board.myRole !== 'owner';

  if (isAgenda) {
    $('empty').hidden = true;
    $('footer').hidden = true;
  }

  renderContent();
}

/** Decide entre a visão de lista e a visão de agenda do quadro ativo. */
function renderContent() {
  const board = activeBoard();
  if (board && board.type === 'agenda') {
    renderAgenda();
  } else {
    renderItems();
    renderFooter();
  }
}

function renderItems() {
  if (app.editingId) {
    app.pendingItemsRender = true;
    return;
  }
  const list = $('list');
  list.textContent = '';
  for (const item of app.items) list.append(buildItem(item));
  $('empty').hidden = app.items.length > 0;
}

function buildItem(item) {
  const editable = canEdit();
  const li = document.createElement('li');
  li.className = item.done ? 'item done' : 'item';
  li.dataset.id = item.id;

  const label = document.createElement('label');
  label.className = 'check';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.done;
  checkbox.disabled = !editable;
  checkbox.setAttribute('aria-label', item.text);
  checkbox.addEventListener('change', () => {
    run(app.store.updateItem(app.activeId, item.id, { done: checkbox.checked }));
  });

  const box = document.createElement('span');
  box.className = 'box';
  box.setAttribute('aria-hidden', 'true');
  label.append(checkbox, box);

  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = item.text;
  if (editable) {
    text.title = 'Toque duas vezes para editar';
    text.addEventListener('dblclick', () => startEditing(li, item));
  }

  li.append(label, text);

  if (editable) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Remover "${item.text}"`);
    del.addEventListener('click', () => removeItem(item));
    li.append(del);
  }

  return li;
}

function renderFooter() {
  const total = app.items.length;
  const done = app.items.filter((i) => i.done).length;
  $('footer').hidden = total === 0;
  $('count').textContent = `${done} de ${total} concluído${total === 1 ? '' : 's'}`;
  $('btn-clear').hidden = done === 0 || !canEdit();
}

/* ------------------------------------------------------------------ Itens */

function startEditing(li, item) {
  if (li.querySelector('.edit-input')) return;
  const text = li.querySelector('.text');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'edit-input';
  input.value = item.text;
  input.maxLength = 200;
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

function removeItem(item) {
  const boardId = app.activeId;
  run(app.store.removeItem(boardId, item.id)).then((ok) => {
    if (!ok) return;
    toast('Item removido', {
      label: 'Desfazer',
      run: () => run(app.store.restoreItem(boardId, item)),
    });
  });
}

function selectBoard(id) {
  if (app.activeId === id) return;
  app.activeId = id;
  localStorage.setItem(activeKey(), id);
  syncItemsSubscription();
  renderBoards();
  renderPanel();

  const board = activeBoard();
  if (board && app.store.registerProfile) {
    app.store.registerProfile(board).catch(() => {});
  }
}

/* ----------------------------------------------------------------- Agenda */

function ensureCalState() {
  if (!app.calSelected || !isValidISODate(app.calSelected)) app.calSelected = todayISO();
  if (!app.calMonth) {
    const d = parseISO(app.calSelected);
    app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  }
}

function renderAgenda() {
  if (app.editingId) {
    app.pendingItemsRender = true;
    return;
  }
  ensureCalState();
  renderCalendar();
  renderAgendaDay();
}

function renderCalendar() {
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

  const counts = new Map();
  for (const item of app.items) {
    if (isValidISODate(item.date)) counts.set(item.date, (counts.get(item.date) || 0) + 1);
  }

  const grid = $('cal-grid');
  grid.textContent = '';
  const today = todayISO();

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

      const n = counts.get(cell.iso) || 0;
      if (n > 0) {
        const dot = document.createElement('span');
        dot.className = 'cal-dot';
        dot.textContent = n > 1 ? String(n) : '';
        btn.append(dot);
        btn.setAttribute('aria-label', `${cell.day}: ${n} compromisso${n === 1 ? '' : 's'}`);
      }

      btn.addEventListener('click', () => {
        app.calSelected = cell.iso;
        const d = parseISO(cell.iso);
        app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
        renderCalendar();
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
  list.textContent = '';
  for (const event of events) list.append(buildEvent(event, editable));
  $('agenda-empty').hidden = events.length > 0;
}

function buildEvent(item, editable) {
  const li = document.createElement('li');
  li.className = item.done ? 'event done' : 'event';
  li.dataset.id = item.id;

  const label = document.createElement('label');
  label.className = 'check';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.done;
  checkbox.disabled = !editable;
  checkbox.setAttribute('aria-label', item.text);
  checkbox.addEventListener('change', () => {
    run(app.store.updateItem(app.activeId, item.id, { done: checkbox.checked }));
  });
  const box = document.createElement('span');
  box.className = 'box';
  box.setAttribute('aria-hidden', 'true');
  label.append(checkbox, box);

  let timeEl;
  if (editable) {
    timeEl = document.createElement('input');
    timeEl.type = 'time';
    timeEl.className = 'event-time';
    timeEl.value = item.time || '';
    timeEl.setAttribute('aria-label', 'Horário');
    timeEl.addEventListener('change', () => {
      const time = timeEl.value || '';
      run(app.store.updateItem(app.activeId, item.id, { time, order: eventOrder(item.date, time) }));
    });
  } else {
    timeEl = document.createElement('span');
    timeEl.className = 'event-time';
    timeEl.textContent = item.time || '—';
  }

  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = item.text;
  if (editable) {
    text.title = 'Toque duas vezes para editar';
    text.addEventListener('dblclick', () => startEditing(li, item));
  }

  li.append(label, timeEl, text);

  if (editable) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '×';
    del.setAttribute('aria-label', `Remover "${item.text}"`);
    del.addEventListener('click', () => removeItem(item));
    li.append(del);
  }

  return li;
}

async function addEvent(event) {
  event.preventDefault();
  if (!canEdit() || !app.activeId) return;

  const text = $('agenda-text').value.trim();
  const date = $('agenda-date').value || app.calSelected;
  const time = $('agenda-time').value || '';
  if (!text || !isValidISODate(date)) return;

  $('agenda-text').value = '';
  $('agenda-time').value = '';

  app.calSelected = date;
  const d = parseISO(date);
  app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar();
  renderAgendaDay();

  await run(app.store.addItem(app.activeId, text, { date, time, order: eventOrder(date, time) }));
  $('agenda-text').focus();
}

function shiftMonth(delta) {
  ensureCalState();
  const d = new Date(app.calMonth.year, app.calMonth.month + delta, 1);
  app.calMonth = { year: d.getFullYear(), month: d.getMonth() };
  renderCalendar();
}

/* --------------------------------------------------------- Quadro: diálogo */

function buildEmojiPicker() {
  const picker = $('emoji-picker');
  picker.textContent = '';
  for (const emoji of EMOJIS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emoji';
    btn.textContent = emoji;
    btn.dataset.emoji = emoji;
    btn.setAttribute('aria-pressed', String(emoji === app.pickedEmoji));
    btn.addEventListener('click', () => {
      app.pickedEmoji = emoji;
      for (const other of picker.children) {
        other.setAttribute('aria-pressed', String(other.dataset.emoji === emoji));
      }
    });
    picker.append(btn);
  }
}

function selectedBoardType() {
  return document.querySelector('input[name="board-type"]:checked')?.value === 'agenda' ? 'agenda' : 'list';
}

function openBoardDialog(mode) {
  const board = activeBoard();
  app.boardDialogMode = mode;
  const editingAgenda = mode === 'edit' && board ? board.type === 'agenda' : false;

  // O tipo só é escolhido na criação; um quadro existente não muda de tipo.
  $('type-field').hidden = mode === 'edit';
  const typeValue = editingAgenda ? 'agenda' : 'list';
  const radio = document.querySelector(`input[name="board-type"][value="${typeValue}"]`);
  if (radio) radio.checked = true;

  app.pickedEmoji = mode === 'edit' && board ? board.icon : (typeValue === 'agenda' ? '📅' : EMOJIS[0]);

  $('dlg-board-title').textContent = mode === 'edit' ? 'Editar quadro' : 'Novo quadro';
  $('board-name').value = mode === 'edit' && board ? board.name : '';
  $('board-delete').hidden = mode !== 'edit';

  buildEmojiPicker();
  $('dlg-board').showModal();
  $('board-name').focus();
}

async function submitBoardDialog() {
  const name = $('board-name').value.trim();
  if (!name) return;

  if (app.boardDialogMode === 'edit') {
    await run(app.store.updateBoard(app.activeId, { name, icon: app.pickedEmoji }));
    return;
  }

  try {
    const id = await app.store.createBoard({ name, icon: app.pickedEmoji, type: selectedBoardType() });
    app.activeId = id;
    localStorage.setItem(activeKey(), id);
    syncItemsSubscription();
    renderBoards();
    renderPanel();
  } catch (err) {
    console.error(err);
    toast(describeError(err));
  }
}

async function deleteActiveBoard() {
  const board = activeBoard();
  if (!board) return;
  if (!confirm(`Excluir o quadro "${board.name}" e todos os seus itens? Isso não pode ser desfeito.`)) return;
  $('dlg-board').close();
  await run(app.store.deleteBoard(board.id), 'Quadro excluído');
}

/* -------------------------------------------------------- Membros: diálogo */

function openMembersDialog() {
  const board = activeBoard();
  if (!board) return;

  const list = $('members-list');
  const intro = $('members-intro');
  list.textContent = '';

  if (!app.store.capabilities.sharing) {
    intro.textContent = 'O compartilhamento só funciona com a conta Google. Entre na sua conta para convidar outras pessoas para este quadro.';
    $('form-invite').hidden = true;
    $('btn-leave').hidden = true;
    $('dlg-members').showModal();
    return;
  }

  const isOwner = board.myRole === 'owner';
  intro.textContent = isOwner
    ? 'Convide pelo e-mail da conta Google. O quadro aparece para a pessoa assim que ela entrar.'
    : `Este quadro pertence a ${board.ownerEmail}.`;

  for (const email of board.memberEmails) {
    list.append(buildMemberRow(board, email, isOwner));
  }

  $('form-invite').hidden = !isOwner;
  $('btn-leave').hidden = isOwner;
  $('dlg-members').showModal();
}

function buildMemberRow(board, email, isOwner) {
  const role = board.roles[email] || 'viewer';
  const profile = board.profiles?.[email];
  const isMe = email === app.store.me;

  const li = document.createElement('li');
  li.className = 'member';

  const avatar = document.createElement('span');
  avatar.className = 'member-avatar';
  if (profile?.photo) {
    const img = document.createElement('img');
    img.src = profile.photo;
    img.alt = '';
    img.width = 34;
    img.height = 34;
    avatar.append(img);
  } else {
    avatar.textContent = initialOf(profile?.name || email);
  }

  const info = document.createElement('div');
  info.className = 'member-info';

  const name = document.createElement('strong');
  name.textContent = (profile?.name || email) + (isMe ? ' (você)' : '');

  const detail = document.createElement('span');
  detail.textContent = profile ? email : `${email} — ainda não entrou`;

  info.append(name, detail);
  li.append(avatar, info);

  if (role === 'owner') {
    const tag = document.createElement('span');
    tag.className = 'role-tag';
    tag.textContent = ROLE_LABEL.owner;
    li.append(tag);
    return li;
  }

  if (isOwner) {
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
    select.addEventListener('change', async () => {
      await run(app.store.setMemberRole(board, email, select.value));
      refreshMembersDialog();
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'del';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remover ${email}`);
    remove.addEventListener('click', async () => {
      await run(app.store.removeMember(board, email), 'Membro removido');
      refreshMembersDialog();
    });

    li.append(select, remove);
  } else {
    const tag = document.createElement('span');
    tag.className = 'role-tag';
    tag.textContent = ROLE_LABEL[role];
    li.append(tag);
  }

  return li;
}

function refreshMembersDialog() {
  if ($('dlg-members').open) openMembersDialog();
}

async function submitInvite(event) {
  event.preventDefault();
  const board = activeBoard();
  const email = normalizeEmail($('invite-email').value);
  if (!board || !email) return;

  if (board.memberEmails.includes(email)) {
    toast('Essa pessoa já está no quadro');
    return;
  }

  const ok = await run(app.store.addMember(board, email, $('invite-role').value), `${email} convidado`);
  if (ok) {
    $('invite-email').value = '';
    refreshMembersDialog();
  }
}

async function leaveBoard() {
  const board = activeBoard();
  if (!board) return;
  if (!confirm(`Sair do quadro "${board.name}"? Você perderá o acesso até ser convidado de novo.`)) return;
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

async function handleUser(user) {
  app.user = user;

  if (!user) {
    useStore(app.localStore, 'local');
    return;
  }

  try {
    const fb = await loadFirebase();
    useStore(createCloudStore(fb, user), 'cloud');
    maybeOfferImport(user);
  } catch (err) {
    console.error(err);
    toast(describeError(err));
    useStore(app.localStore, 'local');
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
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => {
      console.warn('Service worker não registrado.', err);
    });
  });
}

/* -------------------------------------------------------------- Início */

function bindUi() {
  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('composer-input');
    const text = input.value.trim();
    if (!text || !app.activeId) return;
    input.value = '';
    input.focus();
    run(app.store.addItem(app.activeId, text));
  });

  $('btn-clear').addEventListener('click', () => run(app.store.clearDone(app.activeId)));

  $('btn-new-board').addEventListener('click', () => openBoardDialog('create'));
  $('btn-first-board').addEventListener('click', () => openBoardDialog('create'));
  $('btn-board-edit').addEventListener('click', () => openBoardDialog('edit'));
  $('form-board').addEventListener('submit', () => submitBoardDialog());
  $('board-delete').addEventListener('click', deleteActiveBoard);

  // Ao alternar o tipo, sugere o ícone padrão correspondente.
  for (const radio of document.querySelectorAll('input[name="board-type"]')) {
    radio.addEventListener('change', () => {
      if (radio.value === 'agenda' && app.pickedEmoji === EMOJIS[0]) app.pickedEmoji = '📅';
      else if (radio.value === 'list' && app.pickedEmoji === '📅') app.pickedEmoji = EMOJIS[0];
      buildEmojiPicker();
    });
  }

  $('agenda-form').addEventListener('submit', addEvent);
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
  $('btn-leave').addEventListener('click', leaveBoard);

  $('btn-signin').addEventListener('click', handleSignIn);
  $('btn-account').addEventListener('click', () => {
    $('account-name').textContent = app.user?.name || '';
    $('account-email').textContent = app.user?.email || '';
    const photo = $('account-photo');
    photo.hidden = !app.user?.photo;
    if (app.user?.photo) photo.src = app.user.photo;
    $('dlg-account').showModal();
  });
  $('btn-signout').addEventListener('click', async () => {
    $('dlg-account').close();
    await run(signOutUser());
  });

  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }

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
}

function start() {
  bindUi();
  setupInstall();
  registerServiceWorker();

  app.localStore = createLocalStore();
  useStore(app.localStore, 'local');

  watchUser(handleUser).catch((err) => {
    console.error(err);
    toast(describeError(err));
  });
}

start();
