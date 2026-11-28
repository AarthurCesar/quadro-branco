/**
 * Google Agenda: ações pedidas pelo app (⚙️), sempre com o token de login do
 * Firebase no cabeçalho  Authorization: Bearer <idToken>.
 *
 *   POST { action: 'status' }              -> { configured, connected, email, error }
 *   POST { action: 'start', tz }           -> { url } (tela de permissão do Google)
 *   POST { action: 'disconnect' }          -> { ok }
 *   POST { action: 'sync' }                -> { ok, ... } (depois de mudar a agenda)
 */
import { getAuth } from 'firebase-admin/auth';
import { firestore, validTimeZone } from './_lib.js';
import { SCOPE, gcalConfigured, redirectUri, revoke, signState, syncAll } from './_gcal.js';

async function currentUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  firestore(); // inicializa o firebase-admin
  try {
    const decoded = await getAuth().verifyIdToken(token);
    if (!decoded.email || !decoded.email_verified) return null;
    return { uid: decoded.uid, email: decoded.email.toLowerCase() };
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method' });
    return;
  }
  if (!gcalConfigured()) {
    res.status(200).json({ configured: false, connected: false });
    return;
  }
  const user = await currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const action = body?.action;
  const db = firestore();
  const ref = db.collection('gcalLinks').doc(user.uid);

  if (action === 'status') {
    const snap = await ref.get();
    const link = snap.exists ? snap.data() : null;
    res.status(200).json({
      configured: true,
      connected: Boolean(link?.refreshToken),
      email: link?.googleEmail || '',
      error: link?.error || '',
      syncedAt: link?.syncedAt || 0,
    });
    return;
  }

  if (action === 'start') {
    const tz = validTimeZone(body?.tz) ? body.tz : 'America/Sao_Paulo';
    const state = signState({ uid: user.uid, email: user.email, tz, exp: Date.now() + 15 * 60 * 1000 });
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri(req),
      response_type: 'code',
      scope: `openid email ${SCOPE}`,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      login_hint: user.email,
      state,
    });
    res.status(200).json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
    return;
  }

  if (action === 'sync') {
    // Atualiza a Google Agenda de todo mundo (quem compartilha a agenda também
    // precisa ver a mudança). São poucas contas: uma família.
    const stats = await syncAll(db);
    res.status(200).json({ ok: true, ...stats });
    return;
  }

  if (action === 'disconnect') {
    const snap = await ref.get();
    if (snap.exists && snap.data().refreshToken) await revoke(snap.data().refreshToken);
    // A agenda "Quadro Branco" fica na conta da pessoa; ela pode apagar se quiser.
    await ref.delete();
    res.status(200).json({ ok: true });
    return;
  }

  res.status(400).json({ error: 'action' });
}
