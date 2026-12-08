import { boardType, createEmitter, monotonicNow, newId } from './util.js';

const KEY_V1 = 'quadro-branco:v1';
const KEY_V2 = 'quadro-branco:v2';

function read() {
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(KEY_V2) || 'null');
  } catch (err) {
    console.warn('Dados locais ilegíveis; recomeçando.', err);
  }
  if (raw && Array.isArray(raw.boards)) return { boards: raw.boards.map(sanitizeBoard) };
  return { boards: migrateFromV1() };
}

function sanitizeBoard(board) {
  return {
    id: typeof board?.id === 'string' ? board.id : newId(),
    name: typeof board?.name === 'string' ? board.name : 'Sem nome',
    icon: typeof board?.icon === 'string' ? board.icon : '📋',
    type: boardType(board?.type),
    color: typeof board?.color === 'string' ? board.color : '',
    createdAt: Number(board?.createdAt) || Date.now(),
    items: Array.isArray(board?.items) ? board.items.filter((i) => i && typeof i.text === 'string').map(sanitizeItem) : [],
  };
}

function sanitizeItem(item) {
  return {
    id: typeof item.id === 'string' ? item.id : newId(),
    text: item.text,
    done: Boolean(item.done),
    order: Number(item.order) || Date.now(),
    date: typeof item.date === 'string' ? item.date : '',
    time: typeof item.time === 'string' ? item.time : '',
    body: typeof item.body === 'string' ? item.body : '',
    secret: typeof item.secret === 'string' ? item.secret : '',
    ...(typeof item.series === 'string' && item.series ? { series: item.series, repeat: typeof item.repeat === 'string' ? item.repeat : '' } : {}),
    createdAt: Number(item.createdAt) || Date.now(),
  };
}

/** Converte o formato antigo (abas fixas Tarefas/Desejos) em quadros. */
function newItem(text, extra, now) {
  const item = {
    id: newId(),
    text,
    done: false,
    order: Number.isFinite(extra.order) ? extra.order : now,
    date: typeof extra.date === 'string' ? extra.date : '',
    time: typeof extra.time === 'string' ? extra.time : '',
    body: typeof extra.body === 'string' ? extra.body : '',
    secret: typeof extra.secret === 'string' ? extra.secret : '',
    createdAt: now,
  };
  if (extra.series) {
    item.series = extra.series;
    item.repeat = extra.repeat || '';
  }
  return item;
}

function migrateFromV1() {
  let old = null;
  try {
    old = JSON.parse(localStorage.getItem(KEY_V1) || 'null');
  } catch {
    old = null;
  }

  const base = Date.now();
  const toItems = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item.text === 'string')
    .map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : newId(),
      text: item.text,
      done: Boolean(item.done),
      order: base + index,
      createdAt: base + index,
    }));

  if (old && (Array.isArray(old.tarefas) || Array.isArray(old.desejos))) {
    return [
      { id: newId(), name: 'Tarefas', icon: '📝', type: 'list', createdAt: base, items: toItems(old.tarefas) },
      { id: newId(), name: 'Desejos', icon: '🎁', type: 'list', createdAt: base + 1, items: toItems(old.desejos) },
    ];
  }

  return [{ id: newId(), name: 'Tarefas', icon: '📝', type: 'list', createdAt: base, items: [] }];
}

export function createLocalStore() {
  const state = read();
  const boardsEvents = createEmitter();
  const itemEvents = new Map(); // boardId -> emitter

  function persist() {
    try {
      localStorage.setItem(KEY_V2, JSON.stringify({ version: 2, boards: state.boards }));
    } catch (err) {
      console.error('Não foi possível salvar localmente.', err);
      throw err;
    }
  }

  function board(boardId) {
    return state.boards.find((b) => b.id === boardId) || null;
  }

  function publicBoard(b) {
    return {
      id: b.id,
      name: b.name,
      icon: b.icon,
      type: b.type || 'list',
      color: b.color || '',
      createdAt: b.createdAt,
      ownerEmail: null,
      memberEmails: [],
      roles: {},
      profiles: {},
      myRole: 'owner',
      shared: false,
    };
  }

  function emitBoards() {
    boardsEvents.emit(state.boards.map(publicBoard));
  }

  function emitItems(boardId) {
    const emitter = itemEvents.get(boardId);
    if (!emitter) return;
    const b = board(boardId);
    emitter.emit(b ? sortItems(b.items) : []);
  }

  function sortItems(items) {
    return [...items]
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map((item) => ({ ...item }));
  }

  function commit(boardId) {
    persist();
    emitBoards();
    if (boardId) emitItems(boardId);
  }

  return {
    mode: 'local',
    capabilities: { sharing: false },

    onBoards(cb) {
      const off = boardsEvents.subscribe(cb);
      cb(state.boards.map(publicBoard));
      return off;
    },

    onItems(boardId, cb) {
      if (!itemEvents.has(boardId)) itemEvents.set(boardId, createEmitter());
      const emitter = itemEvents.get(boardId);
      const off = emitter.subscribe(cb);
      const b = board(boardId);
      cb(b ? sortItems(b.items) : []);
      return () => {
        off();
        if (emitter.size === 0) itemEvents.delete(boardId);
      };
    },

    async createBoard({ name, icon, type, color }) {
      const created = { id: newId(), name, icon, color: typeof color === 'string' ? color : '', type: boardType(type), createdAt: monotonicNow(), items: [] };
      state.boards.push(created);
      commit();
      return created.id;
    },

    async updateBoard(boardId, patch) {
      const b = board(boardId);
      if (!b) return;
      if (typeof patch.name === 'string') b.name = patch.name;
      if (typeof patch.icon === 'string') b.icon = patch.icon;
      if (typeof patch.color === 'string') b.color = patch.color;
      commit(boardId);
    },

    async deleteBoard(boardId) {
      state.boards = state.boards.filter((b) => b.id !== boardId);
      commit();
    },

    async addItem(boardId, text, extra = {}) {
      const b = board(boardId);
      if (!b) return;
      b.items.push(newItem(text, extra, monotonicNow()));
      commit(boardId);
    },

    /** Vários de uma vez (as repetições de um compromisso). */
    async addItems(boardId, list) {
      const b = board(boardId);
      if (!b) return;
      const now = monotonicNow();
      for (const { text, ...extra } of list) b.items.push(newItem(text, extra, now));
      commit(boardId);
    },

    async removeItems(boardId, ids) {
      const b = board(boardId);
      if (!b) return;
      const gone = new Set(ids);
      b.items = b.items.filter((i) => !gone.has(i.id));
      commit(boardId);
    },

    async restoreItems(boardId, items) {
      const b = board(boardId);
      if (!b) return;
      for (const item of items) if (!b.items.some((i) => i.id === item.id)) b.items.push({ ...item });
      commit(boardId);
    },

    async updateItem(boardId, itemId, patch) {
      const item = board(boardId)?.items.find((i) => i.id === itemId);
      if (!item) return;
      if (typeof patch.text === 'string') item.text = patch.text;
      if (typeof patch.done === 'boolean') item.done = patch.done;
      if (typeof patch.date === 'string') item.date = patch.date;
      if (typeof patch.time === 'string') item.time = patch.time;
      if (typeof patch.body === 'string') item.body = patch.body;
      if (typeof patch.secret === 'string') item.secret = patch.secret;
      if (Number.isFinite(patch.order)) item.order = patch.order;
      commit(boardId);
    },

    async removeItem(boardId, itemId) {
      const b = board(boardId);
      if (!b) return;
      b.items = b.items.filter((i) => i.id !== itemId);
      commit(boardId);
    },

    async restoreItem(boardId, item) {
      const b = board(boardId);
      if (!b || b.items.some((i) => i.id === item.id)) return;
      b.items.push({ ...item });
      commit(boardId);
    },

    async clearDone(boardId) {
      const b = board(boardId);
      if (!b) return;
      b.items = b.items.filter((i) => !i.done);
      commit(boardId);
    },

    /** Snapshot completo — usado ao migrar os dados locais para a nuvem. */
    exportAll() {
      return state.boards.map((b) => ({
        name: b.name,
        icon: b.icon,
        type: b.type || 'list',
        color: b.color || '',
        items: sortItems(b.items).map(({ text, done, order, date, time, series, repeat, body, secret }) => ({ text, done, order, date, time, series, repeat, body, secret })),
      }));
    },
  };
}
