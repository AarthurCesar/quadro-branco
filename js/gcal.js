import { $, toast } from './util.js';

/**
 * Google Agenda em ⚙️: conectar, desconectar e pedir sincronização.
 *
 * O trabalho pesado é do servidor (api/gcal.js e api/_gcal.js): ele cria uma
 * agenda "Quadro Branco" na conta Google da pessoa e copia para lá os
 * compromissos, com lembretes. Quem avisa é o app da Google Agenda, que
 * funciona mesmo em celulares que congelam o navegador (como os Xiaomi).
 */

const state = {
  fb: null,
  status: null, // resposta de { action: 'status' }
  syncTimer: null,
  busy: false,
};

async function call(action, extra = {}) {
  const user = state.fb?.auth?.currentUser;
  if (!user) throw new Error('sem conta');
  const token = await user.getIdToken();
  const res = await fetch('api/gcal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...extra }),
  });
  if (!res.ok && res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function render() {
  const section = $('settings-gcal');
  if (!section) return;
  const status = $('gcal-status');
  const connect = $('gcal-connect');
  const disconnect = $('gcal-disconnect');
  const s = state.status;

  connect.disabled = state.busy;
  disconnect.disabled = state.busy;

  if (!state.fb) {
    status.textContent = 'Entre com o Google para conectar a sua Google Agenda.';
    connect.hidden = true;
    disconnect.hidden = true;
    return;
  }
  if (!s) {
    status.textContent = 'Verificando…';
    connect.hidden = true;
    disconnect.hidden = true;
    return;
  }
  if (s.configured === false) {
    status.textContent = 'A conexão com a Google Agenda ainda não foi configurada no servidor.';
    connect.hidden = true;
    disconnect.hidden = true;
    return;
  }
  if (s.connected) {
    status.textContent = `Conectada${s.email ? ` (${s.email})` : ''}. Os compromissos aparecem na agenda "Quadro Branco" da sua Google Agenda, com lembretes 1 dia, 5 h, 1 h, 30 min e 10 min antes.`;
    connect.hidden = true;
    disconnect.hidden = false;
  } else {
    status.textContent = s.error === 'revoked' || s.error === 'calendar-deleted'
      ? 'A conexão foi desfeita na sua conta Google. Conecte de novo para voltar a receber.'
      : 'Receba os lembretes pelo app da Google Agenda, mesmo com tudo fechado (recomendado em celulares Xiaomi).';
    connect.hidden = false;
    disconnect.hidden = true;
  }
}

async function refresh() {
  if (!state.fb) {
    state.status = null;
    render();
    return;
  }
  try {
    state.status = await call('status');
  } catch (err) {
    console.warn('Google Agenda: status indisponível.', err);
    state.status = { configured: true, connected: false };
  }
  render();
}

async function connect() {
  state.busy = true;
  render();
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo';
    const { url } = await call('start', { tz });
    if (!url) throw new Error('sem url');
    location.href = url;
  } catch (err) {
    console.warn(err);
    toast('Não foi possível abrir a conexão com a Google Agenda.');
    state.busy = false;
    render();
  }
}

async function disconnect() {
  state.busy = true;
  render();
  try {
    await call('disconnect');
    toast('Google Agenda desconectada. A agenda "Quadro Branco" continua na sua conta; apague por lá se quiser.');
  } catch (err) {
    console.warn(err);
    toast('Não foi possível desconectar agora.');
  }
  state.busy = false;
  await refresh();
}

/** Mostra o resultado da volta da tela do Google (?gcal=...) e limpa a URL. */
function handleReturn() {
  const params = new URLSearchParams(location.search);
  const result = params.get('gcal');
  if (!result) return;
  params.delete('gcal');
  const query = params.toString();
  history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  const messages = {
    ok: '📆 Google Agenda conectada! Seus compromissos já estão na agenda "Quadro Branco".',
    cancelado: 'Conexão com a Google Agenda cancelada.',
    'sem-permissao': 'Sem a permissão da agenda, não dá para criar os lembretes. Tente de novo e marque a caixa da Google Agenda.',
    erro: 'Não deu para conectar a Google Agenda. Tente de novo.',
  };
  setTimeout(() => toast(messages[result] || messages.erro), 800);
}

/** Depois de qualquer mudança nas agendas: atualiza a Google Agenda logo. */
export function requestGcalSync() {
  if (!state.fb || !state.status?.connected) return;
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => {
    call('sync').catch((err) => console.warn('Google Agenda: sincronização não pedida.', err));
  }, 4000);
}

export function renderGcalPanel() {
  render();
  refresh();
}

export function setupGcal() {
  $('gcal-connect').addEventListener('click', connect);
  $('gcal-disconnect').addEventListener('click', disconnect);
  handleReturn();
  render();
}

/** Chamado ao trocar de conta: `fb` é o Firebase carregado, ou null no modo local. */
export function useGcal(fb) {
  state.fb = fb?.auth ? fb : null;
  state.status = null;
  refresh();
}
