/**
 * Envia os lembretes dos compromissos por Web Push.
 *
 * Deve ser chamada a cada poucos minutos por um agendador externo (por
 * exemplo cron-job.org), com o cabeçalho  Authorization: Bearer <CRON_SECRET>
 * ou com  ?key=<CRON_SECRET>  na URL. Veja a seção "Lembretes" do README.
 *
 * Para cada aparelho inscrito (pushSubs), procura os compromissos das agendas
 * de que a pessoa participa e envia o aviso quando vence um passo do
 * cronograma (js/schedule.js): a antecedência escolhida e, por padrão, os
 * lembretes progressivos do último dia.
 * O registro em pushLog garante que o mesmo aviso não sai duas vezes, mesmo
 * que duas execuções se sobreponham.
 */
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { Timestamp } from 'firebase-admin/firestore';
import { firestore, isoInZone, validTimeZone, zonedToUtc } from './_lib.js';
import { DAY, describeCountdown, planReminder } from '../js/schedule.js';
import { syncAll } from './_gcal.js';

const ALL_DAY_TIME = '08:00';
const DEFAULT_TZ = 'America/Sao_Paulo';
const TIME_RE = /^\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function authorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.authorization || '';
  const key = new URL(req.url, 'http://x').searchParams.get('key');
  return header === `Bearer ${secret}` || key === secret;
}

function eventAt(item, tz) {
  const hasTime = TIME_RE.test(item.time || '');
  return { at: zonedToUtc(item.date, hasTime ? item.time : ALL_DAY_TIME, tz), hasTime };
}

function describeWhen(item, now, tz, hasTime) {
  const today = isoInZone(now, tz);
  const tomorrow = isoInZone(now + DAY, tz);
  let day;
  if (item.date === today) day = 'Hoje';
  else if (item.date === tomorrow) day = 'Amanhã';
  else {
    const [y, m, d] = item.date.split('-').map(Number);
    day = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('pt-BR', {
      timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
    });
  }
  return hasTime ? `${day} às ${item.time}` : `${day} (dia inteiro)`;
}

export default async function handler(req, res) {
  if (!authorized(req)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    res.status(500).json({ error: 'VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY não configuradas.' });
    return;
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:quadro-branco@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  const db = firestore();
  const now = Date.now();
  const stats = { subscriptions: 0, sent: 0, skipped: 0, removed: 0, failed: 0 };

  const subsSnap = await db.collection('pushSubs').get();
  stats.subscriptions = subsSnap.size;

  // Agrupa os aparelhos por e-mail: uma consulta de quadros por pessoa.
  const byEmail = new Map();
  for (const doc of subsSnap.docs) {
    const sub = doc.data();
    if (!sub.email || !sub.endpoint || !sub.p256dh || !sub.auth) continue;
    if (!byEmail.has(sub.email)) byEmail.set(sub.email, []);
    byEmail.get(sub.email).push({ id: doc.id, ref: doc.ref, ...sub });
  }

  const minDate = new Date(now - 2 * DAY).toISOString().slice(0, 10);
  const maxDate = new Date(now + 3 * DAY).toISOString().slice(0, 10);
  const itemsCache = new Map();
  async function itemsOf(boardId) {
    if (!itemsCache.has(boardId)) {
      itemsCache.set(boardId, db.collection('boards').doc(boardId).collection('items')
        .where('date', '>=', minDate)
        .where('date', '<=', maxDate)
        .get()
        .then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
    }
    return itemsCache.get(boardId);
  }

  const jobs = [];
  for (const [email, subs] of byEmail) {
    const boardsSnap = await db.collection('boards').where('memberEmails', 'array-contains', email).get();
    const agendas = boardsSnap.docs.filter((d) => d.data().type === 'agenda');

    for (const boardDoc of agendas) {
      const board = boardDoc.data();
      const items = await itemsOf(boardDoc.id);
      for (const item of items) {
        if (item.done || typeof item.text !== 'string' || !item.text || !DATE_RE.test(item.date || '')) continue;
        for (const sub of subs) {
          const tz = validTimeZone(sub.tz) ? sub.tz : DEFAULT_TZ;
          const lead = Number.isFinite(sub.lead) ? sub.lead : 15;
          const { at, hasTime } = eventAt(item, tz);
          // O cronograma (js/schedule.js) decide se algum passo vence agora:
          // a antecedência escolhida (mesmo atrasada, se o compromisso foi
          // criado em cima da hora) ou um dos lembretes progressivos do último dia.
          const { send } = planReminder({
            at,
            hasTime,
            lead,
            progressive: sub.progressive !== false,
            createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
            now,
            tz,
          });
          if (!send) continue;
          jobs.push({ sub, board, boardId: boardDoc.id, item, tz, step: send.key, hasTime, at });
        }
      }
    }
  }

  const deadSubs = new Set();
  for (const job of jobs) {
    const { sub, board, boardId, item, tz, step, hasTime, at } = job;
    if (deadSubs.has(sub.id)) continue;
    const tag = `qb:${boardId}:${item.id}:${item.date}:${item.time || ''}`;
    // Um registro por aparelho + compromisso + passo: cada passo sai uma vez só.
    // (A chave do passo da antecedência é o próprio número de minutos, igual
    // ao formato anterior, então avisos já enviados continuam valendo.)
    const logId = createHash('sha256').update(`${sub.id}|${tag}|${step}`).digest('hex').slice(0, 40);
    try {
      await db.collection('pushLog').doc(logId).create({
        sub: sub.id, tag, step, sentAt: now, expireAt: Timestamp.fromMillis(now + 3 * DAY),
      });
    } catch (err) {
      if (err.code === 6) { stats.skipped += 1; continue; } // já enviado
      throw err;
    }

    const payload = JSON.stringify({
      title: `${board.icon || '📅'} ${item.text}`,
      // Com horário e menos de um dia pela frente, diz quanto falta.
      body: [
        hasTime && at - now < DAY ? describeCountdown(at - now) : '',
        describeWhen(item, now, tz, hasTime),
        board.name || 'Agenda',
      ].filter(Boolean).join(' · '),
      // Mesma tag em todos os passos: o aviso novo substitui o anterior no
      // celular (renotify faz tocar de novo), em vez de empilhar.
      tag,
      renotify: true,
      url: '/',
      boardId,
    });
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 60 * 60, urgency: 'high' });
      stats.sent += 1;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        deadSubs.add(sub.id);
        await sub.ref.delete().catch(() => {});
        stats.removed += 1;
      } else {
        console.error('Falha ao enviar push', sub.id, err.statusCode, err.body || err.message);
        stats.failed += 1;
        // Libera para tentar de novo na próxima execução.
        await db.collection('pushLog').doc(logId).delete().catch(() => {});
      }
    }
  }

  // Limpeza dos registros antigos.
  const old = await db.collection('pushLog').where('expireAt', '<', Timestamp.fromMillis(now)).limit(300).get();
  if (!old.empty) {
    const batch = db.batch();
    for (const d of old.docs) batch.delete(d.ref);
    await batch.commit();
  }

  // Google Agenda: o app pede a sincronização logo depois de cada mudança;
  // aqui fica a rede de segurança, a cada 10 minutos (ou com ?gcal=1).
  const forceGcal = new URL(req.url, 'http://x').searchParams.get('gcal') === '1';
  if (forceGcal || Math.floor(now / 60000) % 10 === 0) {
    stats.gcal = await syncAll(db).catch((err) => ({ error: err.message }));
  }

  res.status(200).json({ ok: true, ...stats });
}
