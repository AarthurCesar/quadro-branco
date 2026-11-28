/**
 * Teste do aviso pelo servidor, chamado pelo botão "Testar com o app fechado"
 * em ⚙️. Recebe { endpoint } do próprio aparelho, espera alguns segundos (para
 * dar tempo de fechar o app) e manda um aviso de teste só para ele.
 *
 * Responde onde a corrente quebrou: aparelho não registrado na conta,
 * inscrição expirada, nenhuma agenda para avisar, ou "enviado" (aí, se não
 * aparecer, quem segurou foi o celular).
 *
 * Só quem tem o endpoint (um segredo do próprio navegador) consegue disparar,
 * e o conteúdo é sempre o mesmo aviso de teste.
 */
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { firestore } from './_lib.js';

const DELAY_MS = 7000;

function subscriptionId(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 40);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method' });
    return;
  }
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    res.status(200).json({ status: 'not-configured' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000) {
    res.status(400).json({ error: 'endpoint' });
    return;
  }

  const db = firestore();
  const ref = db.collection('pushSubs').doc(subscriptionId(endpoint));
  const snap = await ref.get();
  if (!snap.exists) {
    res.status(200).json({ status: 'not-registered' });
    return;
  }
  const sub = snap.data();

  const boards = await db.collection('boards').where('memberEmails', 'array-contains', sub.email).get();
  const agendas = boards.docs.filter((d) => d.data().type === 'agenda').length;

  await new Promise((resolve) => setTimeout(resolve, DELAY_MS));

  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:quadro-branco@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({
        title: '📅 Teste do Quadro Branco',
        body: 'Chegou pelo servidor, com o app fechado. Os lembretes vão aparecer assim.',
        tag: 'qb:test-push',
        url: '/',
      }),
      { TTL: 10 * 60, urgency: 'high' }
    );
    res.status(200).json({ status: 'sent', agendas, email: sub.email });
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      await ref.delete().catch(() => {});
      res.status(200).json({ status: 'expired' });
      return;
    }
    console.error('Teste de push falhou', err.statusCode, err.body || err.message);
    res.status(200).json({ status: 'error', code: err.statusCode || null });
  }
}
