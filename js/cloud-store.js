import { boardType, monotonicNow, normalizeEmail, omit } from './util.js';

/**
 * Store apoiada no Firestore.
 *
 * Modelo de dados:
 *   boards/{boardId}
 *     name, icon, color, type, ownerEmail, memberEmails[], roles{email: papel},
 *     profiles{email: {name, photo, uid}}, createdAt, updatedAt
 *   boards/{boardId}/items/{itemId}
 *     text, done, order, createdAt, createdBy, updatedAt, updatedBy
 *
 * A identidade usada nas permissões é o e-mail verificado da conta Google:
 * convidar alguém é simplesmente incluir o e-mail em memberEmails. Assim que
 * a pessoa entra com aquela conta, o quadro aparece para ela — não existe
 * etapa de "aceitar convite".
 */
export function createCloudStore({ db, dbMod }, user) {
  const {
    collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDocs,
    onSnapshot, query, where, writeBatch,
  } = dbMod;

  const me = normalizeEmail(user.email);
  const boardsRef = collection(db, 'boards');
  const boardRef = (boardId) => doc(db, 'boards', boardId);
  const itemsRef = (boardId) => collection(db, 'boards', boardId, 'items');

  function myProfile() {
    return { name: user.name, photo: user.photo || '', uid: user.uid };
  }

  function toBoard(snap) {
    const data = snap.data() || {};
    const roles = data.roles || {};
    const memberEmails = Array.isArray(data.memberEmails) ? data.memberEmails : [];
    return {
      id: snap.id,
      name: data.name || 'Sem nome',
      icon: data.icon || '📋',
      type: boardType(data.type),
      color: typeof data.color === 'string' ? data.color : '',
      createdAt: Number(data.createdAt) || 0,
      ownerEmail: data.ownerEmail || '',
      memberEmails,
      roles,
      profiles: data.profiles || {},
      myRole: roles[me] || 'viewer',
      shared: memberEmails.length > 1,
    };
  }

  function toItem(snap) {
    const data = snap.data() || {};
    return {
      id: snap.id,
      text: typeof data.text === 'string' ? data.text : '',
      done: Boolean(data.done),
      order: Number(data.order) || 0,
      date: typeof data.date === 'string' ? data.date : '',
      time: typeof data.time === 'string' ? data.time : '',
      series: typeof data.series === 'string' ? data.series : '',
      repeat: typeof data.repeat === 'string' ? data.repeat : '',
      body: typeof data.body === 'string' ? data.body : '',
      secret: typeof data.secret === 'string' ? data.secret : '',
      createdAt: Number(data.createdAt) || 0,
    };
  }

  function newItemData(text, extra, now) {
    const data = {
      text,
      done: false,
      order: Number.isFinite(extra.order) ? extra.order : now,
      date: typeof extra.date === 'string' ? extra.date : '',
      time: typeof extra.time === 'string' ? extra.time : '',
      createdAt: now,
      createdBy: me,
      updatedAt: now,
      updatedBy: me,
    };
    if (extra.body) data.body = extra.body;
    if (extra.secret) data.secret = extra.secret;
    if (extra.series) {
      data.series = extra.series;
      data.repeat = extra.repeat || '';
    }
    return data;
  }

  function restoredData(item) {
    const data = {
      text: item.text,
      done: item.done,
      order: item.order,
      date: typeof item.date === 'string' ? item.date : '',
      time: typeof item.time === 'string' ? item.time : '',
      createdAt: item.createdAt || item.order,
      createdBy: me,
      updatedAt: Date.now(),
      updatedBy: me,
    };
    if (item.body) data.body = item.body;
    if (item.secret) data.secret = item.secret;
    if (item.series) {
      data.series = item.series;
      data.repeat = item.repeat || '';
    }
    return data;
  }

  return {
    mode: 'cloud',
    capabilities: { sharing: true },
    me,

    onBoards(cb, onError) {
      const q = query(boardsRef, where('memberEmails', 'array-contains', me));
      return onSnapshot(
        q,
        (snap) => cb(snap.docs.map(toBoard).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))),
        (err) => onError && onError(err)
      );
    },

    onItems(boardId, cb, onError) {
      return onSnapshot(
        itemsRef(boardId),
        (snap) => cb(snap.docs.map(toItem).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))),
        (err) => onError && onError(err)
      );
    },

    async createBoard({ name, icon, type, color }) {
      const created = await addDoc(boardsRef, {
        name,
        icon,
        color: typeof color === 'string' ? color : '',
        type: boardType(type),
        ownerEmail: me,
        memberEmails: [me],
        roles: { [me]: 'owner' },
        profiles: { [me]: myProfile() },
        createdAt: monotonicNow(),
        updatedAt: Date.now(),
      });
      return created.id;
    },

    async updateBoard(boardId, patch) {
      const data = { updatedAt: Date.now() };
      if (typeof patch.name === 'string') data.name = patch.name;
      if (typeof patch.icon === 'string') data.icon = patch.icon;
      if (typeof patch.color === 'string') data.color = patch.color;
      await updateDoc(boardRef(boardId), data);
    },

    async deleteBoard(boardId) {
      // O Firestore não apaga subcoleções em cascata: os itens saem primeiro.
      const snap = await getDocs(itemsRef(boardId));
      for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = writeBatch(db);
        for (const d of snap.docs.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
      }
      await deleteDoc(boardRef(boardId));
    },

    async addItem(boardId, text, extra = {}) {
      const now = monotonicNow();
      await addDoc(itemsRef(boardId), newItemData(text, extra, now));
    },

    /** Vários de uma vez (as repetições de um compromisso). */
    async addItems(boardId, list) {
      const now = monotonicNow();
      for (let i = 0; i < list.length; i += 400) {
        const batch = writeBatch(db);
        for (const { text, ...extra } of list.slice(i, i + 400)) batch.set(doc(itemsRef(boardId)), newItemData(text, extra, now));
        await batch.commit();
      }
    },

    async removeItems(boardId, ids) {
      for (let i = 0; i < ids.length; i += 400) {
        const batch = writeBatch(db);
        for (const id of ids.slice(i, i + 400)) batch.delete(doc(db, 'boards', boardId, 'items', id));
        await batch.commit();
      }
    },

    async restoreItems(boardId, items) {
      for (let i = 0; i < items.length; i += 400) {
        const batch = writeBatch(db);
        for (const item of items.slice(i, i + 400)) batch.set(doc(db, 'boards', boardId, 'items', item.id), restoredData(item));
        await batch.commit();
      }
    },

    async updateItem(boardId, itemId, patch) {
      const data = { updatedAt: Date.now(), updatedBy: me };
      if (typeof patch.text === 'string') data.text = patch.text;
      if (typeof patch.done === 'boolean') data.done = patch.done;
      if (typeof patch.date === 'string') data.date = patch.date;
      if (typeof patch.time === 'string') data.time = patch.time;
      if (typeof patch.body === 'string') data.body = patch.body;
      if (typeof patch.secret === 'string') data.secret = patch.secret;
      if (Number.isFinite(patch.order)) data.order = patch.order;
      await updateDoc(doc(db, 'boards', boardId, 'items', itemId), data);
    },

    async removeItem(boardId, itemId) {
      await deleteDoc(doc(db, 'boards', boardId, 'items', itemId));
    },

    async restoreItem(boardId, item) {
      await setDoc(doc(db, 'boards', boardId, 'items', item.id), restoredData(item));
    },

    async clearDone(boardId) {
      const snap = await getDocs(itemsRef(boardId));
      const done = snap.docs.filter((d) => d.data().done);
      for (let i = 0; i < done.length; i += 400) {
        const batch = writeBatch(db);
        for (const d of done.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
      }
    },

    /* ---------- Membros ---------- */

    /** Grava o próprio perfil no quadro para os outros verem nome e foto. */
    async registerProfile(board) {
      const current = board.profiles?.[me];
      const mine = myProfile();
      if (current && current.name === mine.name && current.photo === mine.photo && current.uid === mine.uid) return;
      await updateDoc(boardRef(board.id), {
        profiles: { ...(board.profiles || {}), [me]: mine },
        updatedAt: Date.now(),
      });
    },

    async addMember(board, email, role) {
      const target = normalizeEmail(email);
      await updateDoc(boardRef(board.id), {
        memberEmails: [...new Set([...board.memberEmails, target])],
        roles: { ...board.roles, [target]: role },
        updatedAt: Date.now(),
      });
    },

    async setMemberRole(board, email, role) {
      const target = normalizeEmail(email);
      await updateDoc(boardRef(board.id), {
        roles: { ...board.roles, [target]: role },
        updatedAt: Date.now(),
      });
    },

    async removeMember(board, email) {
      const target = normalizeEmail(email);
      await updateDoc(boardRef(board.id), {
        memberEmails: board.memberEmails.filter((e) => e !== target),
        roles: omit(board.roles, target),
        profiles: omit(board.profiles, target),
        updatedAt: Date.now(),
      });
    },

    async leaveBoard(board) {
      await updateDoc(boardRef(board.id), {
        memberEmails: board.memberEmails.filter((e) => e !== me),
        roles: omit(board.roles, me),
        profiles: omit(board.profiles, me),
        updatedAt: Date.now(),
      });
    },

    /** Copia os quadros do modo local para a conta. */
    async importBoards(boards) {
      for (const board of boards) {
        const id = await this.createBoard({ name: board.name, icon: board.icon, type: board.type, color: board.color });
        for (let i = 0; i < board.items.length; i += 400) {
          const batch = writeBatch(db);
          for (const item of board.items.slice(i, i + 400)) {
            batch.set(doc(itemsRef(id)), {
              ...(item.series ? { series: item.series, repeat: item.repeat || '' } : {}),
              ...(item.body ? { body: item.body } : {}),
              ...(item.secret ? { secret: item.secret } : {}),
              text: item.text,
              done: item.done,
              order: item.order,
              date: typeof item.date === 'string' ? item.date : '',
              time: typeof item.time === 'string' ? item.time : '',
              createdAt: item.order,
              createdBy: me,
              updatedAt: Date.now(),
              updatedBy: me,
            });
          }
          await batch.commit();
        }
      }
    },
  };
}
