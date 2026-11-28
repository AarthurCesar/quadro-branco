/**
 * Integração com a Google Agenda.
 *
 * Cada pessoa conecta a própria conta Google em ⚙️ (OAuth com acesso
 * offline). O app cria na conta dela uma agenda separada, "Quadro Branco", e
 * o servidor mantém nela uma cópia dos compromissos de todas as agendas de
 * que a pessoa participa, com lembretes. Quem avisa é o app da Google Agenda,
 * que funciona com tudo fechado — inclusive em celulares (como Xiaomi) que
 * congelam o navegador e seguram as notificações do site.
 *
 * Escopo pedido: calendar.app.created — o app só enxerga e edita as agendas
 * que ele mesmo criou, nunca a agenda principal da pessoa.
 *
 * Firestore (só o servidor lê/escreve; as regras negam tudo ao navegador):
 *   gcalLinks/{uid} = { email, tz, refreshToken, calendarId, connectedAt,
 *                       events: { "<boardId>:<itemId>": { e, h, d } } }
 *   (e = id do evento no Google, h = assinatura do conteúdo, d = data)
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isoInZone } from './_lib.js';

/** Até quantos dias à frente os compromissos vão para a Google Agenda. */
const DATE_LIST_DAYS = 60;

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const TIME_RE = /^\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Lembretes na Google Agenda (minutos antes; o Google aceita no máximo 5). */
const TIMED_REMINDERS = [1440, 300, 60, 30, 10];
/** Dia inteiro começa à meia-noite: 240 = véspera às 20h, 960 = véspera às 8h. */
const ALL_DAY_REMINDERS = [960, 240];

export function gcalConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function redirectUri(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `https://${host}/api/gcal-callback`;
}

/* ------------------------------------------------ "state" assinado do OAuth */

const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function signState(data) {
  const body = b64(JSON.stringify(data));
  const mac = createHmac('sha256', process.env.GOOGLE_CLIENT_SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifyState(state) {
  const [body, mac] = String(state || '').split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', process.env.GOOGLE_CLIENT_SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ Tokens */

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      ...params,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`token: ${data.error || res.status}`);
    err.oauthError = data.error || '';
    throw err;
  }
  return data;
}

export function exchangeCode(code, redirect) {
  return tokenRequest({ code, redirect_uri: redirect, grant_type: 'authorization_code' });
}

export async function accessTokenFor(refreshToken) {
  const data = await tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
  return data.access_token;
}

export async function revoke(token) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {});
}

/* ------------------------------------------------------------ Agenda */

async function api(token, method, path, body) {
  const res = await fetch(`${CALENDAR_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`calendar ${method} ${path}: ${res.status} ${data.error?.message || ''}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function createCalendar(token, tz) {
  const cal = await api(token, 'POST', '/calendars', {
    summary: 'Quadro Branco',
    description: 'Compromissos das agendas do Quadro Branco. Atualizada automaticamente.',
    timeZone: tz,
  });
  return cal.id;
}

function eventBody(board, item, tz) {
  const hasTime = TIME_RE.test(item.time || '');
  const summary = `${board.icon || '📅'} ${item.text}`;
  const description = `${board.name || 'Agenda'} · Quadro Branco`;
  if (hasTime) {
    const [h, m] = item.time.split(':').map(Number);
    const endMinutes = Math.min(h * 60 + m + 60, 23 * 60 + 59);
    const end = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
    return {
      summary,
      description,
      start: { dateTime: `${item.date}T${item.time}:00`, timeZone: tz },
      end: { dateTime: `${item.date}T${end}:00`, timeZone: tz },
      reminders: { useDefault: false, overrides: TIMED_REMINDERS.map((minutes) => ({ method: 'popup', minutes })) },
    };
  }
  return {
    summary,
    description,
    start: { date: item.date },
    end: { date: addDays(item.date, 1) },
    reminders: { useDefault: false, overrides: ALL_DAY_REMINDERS.map((minutes) => ({ method: 'popup', minutes })) },
  };
}

const hashOf = (body) => createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
/** Ids de evento do Google aceitam só 0-9 e a-v: o hexadecimal serve. */
const eventIdFor = (uid, key) => `qb${createHash('sha256').update(`${uid}|${key}`).digest('hex').slice(0, 40)}`;
const safeKey = (boardId, itemId) => `${boardId}:${itemId}`.replace(/[.~*/[\]]/g, '_');

/**
 * Deixa a agenda "Quadro Branco" de uma pessoa igual aos compromissos dela
 * (de ontem até DATE_LIST_DAYS dias à frente). Só chama a API do Google
 * quando algo mudou.
 */
export async function syncLink(db, linkRef, link) {
  const today = isoInZone(Date.now(), link.tz || 'America/Sao_Paulo');
  const stats = { created: 0, updated: 0, deleted: 0 };
  const minDate = addDays(today, -1);
  const maxDate = addDays(today, DATE_LIST_DAYS);

  const boardsSnap = await db.collection('boards').where('memberEmails', 'array-contains', link.email).get();
  const desired = new Map();
  for (const boardDoc of boardsSnap.docs) {
    const board = boardDoc.data();
    if (board.type !== 'agenda') continue;
    const items = await boardDoc.ref.collection('items')
      .where('date', '>=', minDate).where('date', '<=', maxDate).get();
    for (const doc of items.docs) {
      const item = { id: doc.id, ...doc.data() };
      if (item.done || typeof item.text !== 'string' || !item.text || !DATE_RE.test(item.date || '')) continue;
      const body = eventBody(board, item, link.tz);
      desired.set(safeKey(boardDoc.id, item.id), { body, hash: hashOf(body), date: item.date });
    }
  }

  const token = await accessTokenFor(link.refreshToken);
  const events = { ...(link.events || {}) };
  const calPath = `/calendars/${encodeURIComponent(link.calendarId)}/events`;
  let changed = false;

  for (const [key, want] of desired) {
    const have = events[key];
    if (have && have.h === want.hash) continue;
    // Id do evento fixo por pessoa + compromisso: se duas sincronizações
    // rodarem juntas, a segunda recebe 409 e só atualiza (nada duplica).
    const eventId = have?.e || eventIdFor(linkRef.id, key);
    const body = { ...want.body, status: 'confirmed' };
    try {
      await api(token, 'POST', calPath, { ...body, id: eventId });
      stats.created += 1;
    } catch (err) {
      if (err.status !== 409) throw err;
      // Já existe (ou foi apagado lá): atualiza e, se preciso, restaura.
      await api(token, 'PUT', `${calPath}/${encodeURIComponent(eventId)}`, body);
      stats.updated += 1;
    }
    events[key] = { e: eventId, h: want.hash, d: want.date };
    changed = true;
  }

  // Apagados, concluídos ou movidos para fora da janela: remove da agenda.
  for (const [key, have] of Object.entries(events)) {
    if (desired.has(key)) continue;
    const inWindow = have.d >= minDate && have.d <= maxDate;
    if (inWindow) {
      await api(token, 'DELETE', `${calPath}/${encodeURIComponent(have.e)}`).catch((err) => {
        if (err.status !== 404 && err.status !== 410) throw err;
      });
      stats.deleted += 1;
    }
    // Fora da janela: já passou; só esquece (o evento fica no histórico).
    delete events[key];
    changed = true;
  }

  if (changed) await linkRef.update({ events, syncedAt: Date.now() });
  return stats;
}

/** Sincroniza todas as contas conectadas. Erros de uma não param as outras. */
export async function syncAll(db) {
  const stats = { links: 0, created: 0, updated: 0, deleted: 0, errors: 0 };
  if (!gcalConfigured()) return stats;
  const links = await db.collection('gcalLinks').get();
  for (const doc of links.docs) {
    stats.links += 1;
    const link = doc.data();
    if (!link.refreshToken || !link.calendarId || !link.email) continue;
    try {
      const s = await syncLink(db, doc.ref, link);
      stats.created += s.created;
      stats.updated += s.updated;
      stats.deleted += s.deleted;
    } catch (err) {
      stats.errors += 1;
      console.error('Google Agenda: falha ao sincronizar', doc.id, err.message);
      if (err.oauthError === 'invalid_grant') {
        // A pessoa revogou o acesso: desconecta.
        await doc.ref.update({ refreshToken: '', error: 'revoked' }).catch(() => {});
      } else if (err.status === 404) {
        // A agenda "Quadro Branco" foi apagada na conta: recria na próxima conexão.
        await doc.ref.update({ refreshToken: '', error: 'calendar-deleted' }).catch(() => {});
      }
    }
  }
  return stats;
}
