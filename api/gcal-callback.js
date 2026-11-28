/**
 * Volta da tela de permissão do Google: troca o código pelo acesso offline,
 * cria a agenda "Quadro Branco" na conta (ou reaproveita a anterior),
 * sincroniza na hora e devolve a pessoa ao app com ?gcal=ok (ou ?gcal=erro).
 */
import { firestore } from './_lib.js';
import { accessTokenFor, createCalendar, exchangeCode, gcalConfigured, redirectUri, syncLink, verifyState } from './_gcal.js';

function back(res, result) {
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(302, { Location: `/?gcal=${result}` });
  res.end();
}

function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString());
    return typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  if (!gcalConfigured()) return back(res, 'erro');
  const url = new URL(req.url, 'http://x');
  if (url.searchParams.get('error')) return back(res, 'cancelado');

  const state = verifyState(url.searchParams.get('state'));
  const code = url.searchParams.get('code');
  if (!state || !code) return back(res, 'erro');

  try {
    const tokens = await exchangeCode(code, redirectUri(req));
    if (!String(tokens.scope || '').includes('calendar.app.created')) return back(res, 'sem-permissao');

    const db = firestore();
    const ref = db.collection('gcalLinks').doc(state.uid);
    const old = await ref.get();
    const previous = old.exists ? old.data() : {};
    const googleEmail = emailFromIdToken(tokens.id_token);

    // Sem refresh_token o Google não deixaria sincronizar depois.
    const refreshToken = tokens.refresh_token || previous.refreshToken;
    if (!refreshToken) return back(res, 'erro');

    // Mesma conta Google de antes e agenda ainda existe: reaproveita.
    let calendarId = previous.googleEmail === googleEmail && previous.error !== 'calendar-deleted' ? previous.calendarId : '';
    const access = tokens.access_token || await accessTokenFor(refreshToken);
    if (!calendarId) calendarId = await createCalendar(access, state.tz);

    const link = {
      email: state.email,
      googleEmail,
      tz: state.tz,
      refreshToken,
      calendarId,
      events: calendarId === previous.calendarId ? (previous.events || {}) : {},
      connectedAt: Date.now(),
      error: '',
    };
    await ref.set(link);
    await syncLink(db, ref, link).catch((err) => console.error('Primeira sincronização falhou', err.message));
    return back(res, 'ok');
  } catch (err) {
    console.error('Google Agenda: conexão falhou', err.message);
    return back(res, 'erro');
  }
}
