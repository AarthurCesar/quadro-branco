import { $, toast, isValidISODate } from './util.js';
import { DAY, describeCountdown, planReminder } from './schedule.js';
import { requestGcalSync } from './gcal.js';

/**
 * Lembretes dos compromissos da agenda.
 *
 * Funciona em duas camadas, que se completam:
 *
 * 1. Lembrete local: enquanto o app está aberto (ou em segundo plano numa aba),
 *    este módulo agenda um timer para cada compromisso das próximas horas e
 *    mostra a notificação pelo Service Worker. Vale nos dois modos.
 *
 * 2. Push (modo conta): o navegador gera uma "inscrição" de Web Push, gravada
 *    em pushSubs/{id} no Firestore. Uma função no servidor (api/reminders.js),
 *    chamada a cada poucos minutos, lê as agendas e envia o aviso — inclusive
 *    com o app fechado.
 *
 * As duas camadas usam a mesma "tag" na notificação, então se as duas
 * dispararem para o mesmo compromisso o celular mostra um aviso só.
 *
 * Quando avisar vem de js/schedule.js (o mesmo código usado no servidor):
 * a antecedência escolhida e, por padrão, lembretes progressivos no último
 * dia (24 h, 19 h, 14 h, 9 h, 6 h, 3 h, 2 h, 1 h, 30 min, 10 min, na hora).
 *
 * Este módulo também acompanha as agendas mesmo com os avisos desligados,
 * para o destaque "Nas próximas 24 horas" da tela (js/upcoming.js).
 */

const SETTINGS_KEY = 'quadro-branco:reminders';
const FIRED_KEY = 'quadro-branco:reminders:fired';
const ALL_DAY_TIME = '08:00';
const MAX_TIMER_MS = 15 * 60 * 1000;

export const LEAD_OPTIONS = [
  { value: 0, label: 'Na hora do compromisso' },
  { value: 5, label: '5 minutos antes' },
  { value: 15, label: '15 minutos antes' },
  { value: 30, label: '30 minutos antes' },
  { value: 60, label: '1 hora antes' },
  { value: 120, label: '2 horas antes' },
  { value: 1440, label: '1 dia antes' },
];

const state = {
  store: null,
  mode: 'local',
  user: null,
  db: null,
  boards: [],
  items: new Map(), // boardId -> items
  unsubBoards: null,
  unsubItems: new Map(), // boardId -> unsubscribe
  timers: [],
  replanTimer: null,
  listeners: new Set(), // quem quer saber das agendas (destaque na tela)
  pushKey: undefined, // undefined = ainda não consultado, null = servidor sem push
  pushError: null, // por que este aparelho não conseguiu se registrar (se for o caso)
  testResult: '', // resultado do último "Testar com o app fechado"
};

/* ------------------------------------------------------------ Preferências */

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        enabled: Boolean(raw.enabled),
        lead: LEAD_OPTIONS.some((o) => o.value === raw.lead) ? raw.lead : 15,
        // Progressivos vêm ligados por padrão (inclusive para quem já usava).
        progressive: raw.progressive !== false,
      };
    }
  } catch { /* segue com o padrão */ }
  return { enabled: false, lead: 15, progressive: true };
}

function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* sem armazenamento: vale só nesta sessão */ }
}

let settings = loadSettings();

function supported() {
  return 'Notification' in window && 'serviceWorker' in navigator;
}

function permission() {
  return supported() ? Notification.permission : 'unsupported';
}

/* ------------------------------------------------------- Horário do aviso */

/** Instante (ms) do compromisso no fuso deste dispositivo (dia inteiro = 08:00). */
export function eventInstant(item) {
  const [y, m, d] = item.date.split('-').map(Number);
  const [hh, mm] = (/^\d{2}:\d{2}$/.test(item.time) ? item.time : ALL_DAY_TIME).split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

export function reminderTag(boardId, item) {
  return `qb:${boardId}:${item.id}:${item.date}:${item.time || ''}`;
}

function describeWhen(item) {
  const hasTime = /^\d{2}:\d{2}$/.test(item.time);
  const today = new Date();
  const todayIso = isoOf(today);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const day = item.date === todayIso ? 'Hoje'
    : item.date === isoOf(tomorrow) ? 'Amanhã'
      : new Date(eventInstant(item)).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  return hasTime ? `${day} às ${item.time}` : `${day} (dia inteiro)`;
}

function isoOf(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/* --------------------------------------------------------- Disparo local */

function loadFired() {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/** Chave do registro local: um por compromisso + passo do cronograma. */
const firedKey = (tag, step) => `${tag}|${step}`;

function wasFired(fired, tag, step) {
  // Registros antigos guardavam só a tag (era um aviso por compromisso).
  return Boolean(fired[firedKey(tag, step)] || (step === String(settings.lead) && fired[tag]));
}

function markFired(tag, step) {
  const fired = loadFired();
  fired[firedKey(tag, step)] = Date.now();
  // Mantém só os últimos dias para o registro não crescer para sempre.
  const limit = Date.now() - 3 * 24 * 60 * 60 * 1000;
  for (const [key, at] of Object.entries(fired)) if (at < limit) delete fired[key];
  try {
    localStorage.setItem(FIRED_KEY, JSON.stringify(fired));
  } catch { /* ignora */ }
}

async function showReminder(board, item, step) {
  const tag = reminderTag(board.id, item);
  if (wasFired(loadFired(), tag, step)) return;
  markFired(tag, step);
  const title = `${board.icon || '📅'} ${item.text}`;
  const options = {
    // Com horário e menos de um dia pela frente, diz quanto falta.
    body: [
      /^\d{2}:\d{2}$/.test(item.time) && eventInstant(item) - Date.now() < DAY
        ? describeCountdown(eventInstant(item) - Date.now()) : '',
      describeWhen(item),
      board.name,
    ].filter(Boolean).join(' · '),
    // Mesma tag em todos os passos: o aviso novo substitui o anterior.
    tag,
    renotify: true,
    icon: 'icons/icon-192.png',
    badge: 'icons/favicon.png',
    data: { url: './', boardId: board.id },
  };
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, options);
  } catch (err) {
    // Sem Service Worker (ex.: aberto via file://): tenta a API direta.
    try { new Notification(title, options); } catch { console.warn('Notificação não exibida.', err); }
  }
}

function clearTimers() {
  for (const t of state.timers) clearTimeout(t);
  state.timers = [];
}

function plan() {
  clearTimers();
  clearTimeout(state.replanTimer);
  if (!settings.enabled || permission() !== 'granted') return;

  const now = Date.now();
  const fired = loadFired();
  let next = now + MAX_TIMER_MS;
  for (const board of state.boards) {
    if (board.type !== 'agenda') continue;
    for (const item of state.items.get(board.id) || []) {
      if (item.done || !item.text || !isValidISODate(item.date)) continue;
      const result = planReminder({
        at: eventInstant(item),
        hasTime: /^\d{2}:\d{2}$/.test(item.time),
        lead: settings.lead,
        progressive: settings.progressive,
        createdAt: item.createdAt || 0,
        now,
      });
      // Inclui avisar na hora em que o app abre, se um passo acabou de vencer,
      // e o compromisso criado em cima da hora (antecedência já passou).
      if (result.send && !wasFired(fired, reminderTag(board.id, item), result.send.key)) {
        showReminder(board, item, result.send.key);
      }
      if (result.next !== null && result.next < next) next = result.next;
    }
  }
  // Um timer só, até o próximo passo de qualquer compromisso. Fica limitado a
  // 15 min porque timers longos atrasam quando o aparelho dorme.
  state.replanTimer = setTimeout(plan, Math.max(1000, next - now + 500));
}

/* --------------------------------------------- Acompanhando as agendas */

function watchItems() {
  const agendaIds = new Set(state.boards.filter((b) => b.type === 'agenda').map((b) => b.id));
  for (const [id, unsub] of state.unsubItems) {
    if (!agendaIds.has(id)) {
      unsub?.();
      state.unsubItems.delete(id);
      state.items.delete(id);
    }
  }
  for (const id of agendaIds) {
    if (state.unsubItems.has(id)) continue;
    let first = true;
    state.unsubItems.set(id, state.store.onItems(id, (items) => {
      // Mudou algo depois de carregar: leva para a Google Agenda logo.
      if (!first) requestGcalSync();
      first = false;
      state.items.set(id, items);
      plan();
      emitAgendas();
    }, (err) => console.warn('Lembretes: agenda indisponível.', err)));
  }
}

function emitAgendas() {
  const boards = state.boards.filter((b) => b.type === 'agenda');
  for (const cb of state.listeners) cb(boards, state.items);
}

/** Avisa sempre que as agendas ou os compromissos mudam. */
export function onAgendas(cb) {
  state.listeners.add(cb);
  return () => state.listeners.delete(cb);
}

function stopWatching() {
  state.unsubBoards?.();
  state.unsubBoards = null;
  for (const unsub of state.unsubItems.values()) unsub?.();
  state.unsubItems.clear();
  state.items.clear();
  state.boards = [];
  clearTimers();
  clearTimeout(state.replanTimer);
  emitAgendas();
}

function startWatching() {
  stopWatching();
  // Acompanha mesmo com os avisos desligados: o destaque da tela usa os dados.
  if (!state.store) return;
  state.unsubBoards = state.store.onBoards((boards) => {
    state.boards = boards;
    watchItems();
    plan();
    emitAgendas();
  }, (err) => console.warn('Lembretes: quadros indisponíveis.', err));
}

/* ------------------------------------------------------------------ Push */

async function fetchPushKey() {
  if (state.pushKey !== undefined) return state.pushKey;
  try {
    const res = await fetch('api/push-key', { cache: 'no-store' });
    const data = res.ok ? await res.json() : null;
    state.pushKey = typeof data?.publicKey === 'string' && data.publicKey ? data.publicKey : null;
  } catch {
    state.pushKey = null;
  }
  return state.pushKey;
}

function base64UrlToBytes(value) {
  const pad = '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob((value + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function subscriptionId(endpoint) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(hash).slice(0, 20), (b) => b.toString(16).padStart(2, '0')).join('');
}

function pushAvailable() {
  return state.mode === 'cloud' && Boolean(state.db) && 'PushManager' in window && window.isSecureContext;
}

/** Garante a inscrição de push deste aparelho e grava as preferências na conta. */
async function syncPush() {
  try {
    const ok = await registerPush();
    state.pushError = null;
    return ok;
  } catch (err) {
    // Guarda o motivo para mostrar em ⚙️ em vez de dizer "Ligado" sem estar.
    state.pushError = err?.code || err?.name || err?.message || 'erro desconhecido';
    if (document.getElementById('dlg-settings')?.open) renderDialog();
    throw err;
  }
}

async function registerPush() {
  if (!pushAvailable() || !settings.enabled || permission() !== 'granted') return false;
  const key = await fetchPushKey();
  if (!key) return false;

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key) });
  }
  const json = sub.toJSON();
  const { doc, setDoc } = state.db.dbMod;
  const id = await subscriptionId(json.endpoint);
  const data = {
    email: state.user.email,
    uid: state.user.uid,
    endpoint: json.endpoint,
    p256dh: json.keys?.p256dh || '',
    auth: json.keys?.auth || '',
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo',
    lead: settings.lead,
    progressive: settings.progressive,
    updatedAt: Date.now(),
  };
  try {
    await setDoc(doc(state.db.db, 'pushSubs', id), data);
  } catch (err) {
    // Regras do Firestore antigas (sem o campo "progressive"): grava sem ele.
    // O servidor considera ligado quando o campo falta.
    if (err?.code !== 'permission-denied') throw err;
    const { progressive, ...rest } = data;
    await setDoc(doc(state.db.db, 'pushSubs', id), rest);
  }
  return true;
}

/** Remove a inscrição deste aparelho da conta (ao desligar ou sair da conta). */
async function removePush() {
  if (!state.db || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    const { doc, deleteDoc } = state.db.dbMod;
    // Pode já não existir na conta (ex.: apagado pelo servidor): segue mesmo assim.
    await deleteDoc(doc(state.db.db, 'pushSubs', await subscriptionId(sub.endpoint))).catch(() => {});
    await sub.unsubscribe();
  } catch (err) {
    console.warn('Inscrição de push não removida.', err);
  }
}

/* --------------------------------------------------------------- Diálogo */

function renderDialog() {
  const toggle = $('reminders-enabled');
  const lead = $('reminders-lead');
  const status = $('reminders-status');
  const perm = permission();

  toggle.checked = settings.enabled && perm === 'granted';
  toggle.disabled = perm === 'unsupported' || perm === 'denied';
  lead.value = String(settings.lead);
  lead.disabled = !toggle.checked;
  const progressive = $('reminders-progressive');
  progressive.checked = settings.progressive;
  progressive.disabled = !toggle.checked;
  $('reminders-test').hidden = !toggle.checked;
  $('reminders-test-push').hidden = !toggle.checked || state.mode !== 'cloud' || !state.pushKey;
  const result = $('reminders-test-result');
  result.textContent = state.testResult;
  result.hidden = !state.testResult || $('reminders-test-push').hidden;

  if (perm === 'unsupported') {
    status.textContent = 'Este navegador não permite notificações. No iPhone, instale o app na tela de início (Compartilhar → Adicionar à Tela de Início) e abra por lá.';
  } else if (perm === 'denied') {
    status.textContent = 'As notificações estão bloqueadas para este site. Libere nas configurações do navegador (ícone de cadeado ao lado do endereço) e volte aqui.';
  } else if (!toggle.checked) {
    status.textContent = 'Ligue para ser avisado antes de cada compromisso das suas agendas.';
  } else if (state.mode !== 'cloud') {
    status.textContent = 'Ligado. Como você está no modo local, o aviso só aparece com o app aberto. Entre com o Google para receber avisos mesmo com o app fechado.';
  } else if (state.pushKey && state.pushError) {
    status.textContent = `Ligado, mas este aparelho não conseguiu se registrar para receber com o app fechado (${state.pushError}). Por enquanto o aviso só aparece com o app aberto. Toque em "Testar com o app fechado" para tentar de novo.`;
  } else if (state.pushKey) {
    status.textContent = 'Ligado. Você será avisado neste aparelho mesmo com o app fechado.';
  } else if (state.pushKey === null) {
    status.textContent = 'Ligado, mas por enquanto o aviso só aparece com o app aberto: o envio pelo servidor ainda não foi configurado.';
  } else {
    status.textContent = 'Ligado.';
  }
}

async function setEnabled(enabled) {
  if (enabled) {
    let perm = permission();
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      settings = { ...settings, enabled: false };
      saveSettings(settings);
      renderDialog();
      toast('Sem permissão, o app não consegue avisar.');
      return;
    }
  }
  settings = { ...settings, enabled };
  saveSettings(settings);
  // As agendas já são acompanhadas (destaque na tela); só replaneja os avisos.
  plan();
  if (enabled) {
    try {
      await syncPush();
    } catch (err) {
      console.warn('Push não ativado.', err);
    }
  } else {
    await removePush();
  }
  renderDialog();
}

/** Atualiza a parte de avisos da tela de Configurações. */
export function renderRemindersPanel() {
  renderDialog();
  if (settings.enabled && state.mode === 'cloud' && state.pushKey === undefined) {
    fetchPushKey().then(renderDialog);
  }
}

/* -------------------------------------------- Convite para ligar os avisos */

const ASK_DISMISSED_KEY = 'quadro-branco:reminders:ask-dismissed';

function shouldAsk() {
  const perm = permission();
  if (perm === 'unsupported' || perm === 'denied') return false;
  if (settings.enabled && perm === 'granted') return false;
  try {
    // "Agora não" vale até o app ser aberto de novo.
    if (sessionStorage.getItem(ASK_DISMISSED_KEY)) return false;
  } catch { /* segue perguntando */ }
  return true;
}

/**
 * Enquanto os avisos estiverem desligados, o app pergunta ao abrir se a
 * pessoa quer ativá-los — um toque e pronto. Ligados, não pergunta mais.
 */
function scheduleAsk(attempt = 0) {
  setTimeout(() => {
    if (!shouldAsk()) return;
    // Não atropela outro diálogo (ex.: importar listas, login).
    if (document.querySelector('dialog[open]')) {
      if (attempt < 10) scheduleAsk(attempt + 1);
      return;
    }
    $('dlg-ask-reminders').showModal();
  }, attempt === 0 ? 1500 : 4000);
}

function bindAsk() {
  const dialog = $('dlg-ask-reminders');
  $('ask-reminders-later').addEventListener('click', () => {
    try { sessionStorage.setItem(ASK_DISMISSED_KEY, '1'); } catch { /* ignora */ }
    dialog.close();
  });
  $('ask-reminders-ok').addEventListener('click', async () => {
    dialog.close();
    await setEnabled(true);
    if (settings.enabled) toast('Avisos ativados! Para mudar a antecedência, toque em ⚙️.');
  });
}

export function setupReminders() {
  const lead = $('reminders-lead');
  lead.textContent = '';
  for (const option of LEAD_OPTIONS) {
    const el = document.createElement('option');
    el.value = String(option.value);
    el.textContent = option.label;
    lead.append(el);
  }
  lead.addEventListener('change', () => {
    settings = { ...settings, lead: Number(lead.value) };
    saveSettings(settings);
    plan();
    syncPush().catch((err) => console.warn('Preferência não sincronizada.', err));
  });

  $('reminders-progressive').addEventListener('change', (event) => {
    settings = { ...settings, progressive: event.target.checked };
    saveSettings(settings);
    plan();
    syncPush().catch((err) => console.warn('Preferência não sincronizada.', err));
  });

  $('reminders-enabled').addEventListener('change', (event) => setEnabled(event.target.checked));

  $('reminders-test').addEventListener('click', async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification('📅 Teste do Quadro Branco', {
        body: 'É assim que os lembretes vão aparecer.',
        tag: 'qb:test',
        icon: 'icons/icon-192.png',
      });
    } catch (err) {
      console.warn(err);
      toast('Não foi possível mostrar a notificação de teste.');
    }
  });

  $('reminders-test-push').addEventListener('click', testServerPush);

  bindAsk();
  renderDialog();
  scheduleAsk();
}

/* ------------------------------------------ Teste pelo servidor (app fechado) */

const TEST_MESSAGES = {
  sent: (data) => (data.agendas > 0
    ? `✅ O servidor enviou o aviso de teste. Se ele não apareceu com o app fechado, quem segurou foi o celular: libere a bateria do navegador (sem restrições) e as notificações dele para este site. Agendas que avisam este aparelho: ${data.agendas}.`
    : `⚠️ O servidor enviou o aviso de teste, mas nenhuma agenda está compartilhada com ${data.email}. Sem isso, não há compromisso para avisar com o app fechado: o dono da agenda precisa convidar este e-mail.`),
  'not-registered': () => '❌ Este aparelho não ficou registrado na conta, por isso o servidor não sabe para onde mandar. Desligue e ligue "Avisar meus compromissos" com internet e teste de novo.',
  expired: () => '🔄 O registro deste aparelho tinha expirado. Já criei um novo: teste de novo.',
  'not-configured': () => '❌ O envio pelo servidor não está configurado (chaves VAPID na Vercel).',
  error: (data) => `❌ O serviço de notificações recusou o envio (código ${data.code ?? '?'}).`,
};

async function testServerPush() {
  const button = $('reminders-test-push');
  button.disabled = true;
  state.testResult = '⏳ Testando…';
  renderDialog();
  try {
    if (!(await syncPush())) throw new Error('sem inscrição');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    toast('Feche o app agora: o aviso de teste chega em uns 10 segundos.');
    const res = await fetch('api/test-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    const data = await res.json().catch(() => ({}));
    if (data.status === 'expired') {
      // O servidor apagou o registro morto: cria outro neste aparelho.
      await sub.unsubscribe().catch(() => {});
      await syncPush().catch(() => {});
    }
    const message = TEST_MESSAGES[data.status];
    state.testResult = message ? message(data) : `❌ Resposta inesperada do servidor (${res.status}).`;
  } catch (err) {
    state.testResult = `❌ Não consegui registrar este aparelho para avisos com o app fechado (${state.pushError || err?.message || err}).`;
  } finally {
    button.disabled = false;
    renderDialog();
  }
}

/**
 * Chamado pelo app sempre que troca de store (modo local ou conta).
 * `cloud` é { db, dbMod } quando há conta, para gravar a inscrição de push.
 */
export function useRemindersStore(store, mode, user = null, cloud = null) {
  state.store = store;
  state.mode = mode;
  state.user = user;
  state.db = cloud;
  startWatching();
  syncPush().catch((err) => console.warn('Push não ativado.', err));
  if (document.getElementById('dlg-settings')) renderDialog();
}

/** Chamado antes de sair da conta: este aparelho para de receber os avisos dela. */
export async function beforeSignOut() {
  await removePush();
  state.db = null;
}
