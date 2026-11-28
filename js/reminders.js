import { $, toast, isValidISODate } from './util.js';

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
 */

const SETTINGS_KEY = 'quadro-branco:reminders';
const FIRED_KEY = 'quadro-branco:reminders:fired';
const ALL_DAY_TIME = '08:00';
const HORIZON_MS = 36 * 60 * 60 * 1000;
const LATE_GRACE_MS = 10 * 60 * 1000;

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
  pushKey: undefined, // undefined = ainda não consultado, null = servidor sem push
};

/* ------------------------------------------------------------ Preferências */

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        enabled: Boolean(raw.enabled),
        lead: LEAD_OPTIONS.some((o) => o.value === raw.lead) ? raw.lead : 15,
      };
    }
  } catch { /* segue com o padrão */ }
  return { enabled: false, lead: 15 };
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

/** Instante (ms) do compromisso no fuso deste dispositivo. */
function eventInstant(item) {
  const [y, m, d] = item.date.split('-').map(Number);
  const [hh, mm] = (/^\d{2}:\d{2}$/.test(item.time) ? item.time : ALL_DAY_TIME).split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

/**
 * Compromissos com horário avisam `lead` minutos antes. Os de dia inteiro
 * avisam às 08:00 do próprio dia (ou do dia anterior, se a antecedência for
 * de um dia).
 */
export function reminderInstant(item, lead) {
  const at = eventInstant(item);
  const hasTime = /^\d{2}:\d{2}$/.test(item.time);
  if (hasTime) return at - lead * 60 * 1000;
  return lead >= 1440 ? at - 1440 * 60 * 1000 : at;
}

export function reminderTag(boardId, item) {
  return `qb:${boardId}:${item.id}:${item.date}:${item.time || ''}`;
}

/** "Começa em 2 min", "Começa em 1 h 20 min", "Começa agora" ou "Começou há 5 min". */
function describeCountdown(msUntil) {
  const minutes = Math.round(msUntil / 60000);
  if (minutes < 0) return `Começou há ${-minutes} min`;
  if (minutes === 0) return 'Começa agora';
  if (minutes < 60) return `Começa em ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `Começa em ${h} h ${m} min` : `Começa em ${h} h`;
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

function markFired(tag) {
  const fired = loadFired();
  fired[tag] = Date.now();
  // Mantém só os últimos dias para o registro não crescer para sempre.
  const limit = Date.now() - 3 * 24 * 60 * 60 * 1000;
  for (const [key, at] of Object.entries(fired)) if (at < limit) delete fired[key];
  try {
    localStorage.setItem(FIRED_KEY, JSON.stringify(fired));
  } catch { /* ignora */ }
}

async function showReminder(board, item) {
  const tag = reminderTag(board.id, item);
  if (loadFired()[tag]) return;
  markFired(tag);
  const title = `${board.icon || '📅'} ${item.text}`;
  const options = {
    // Com horário e menos de um dia pela frente, diz quanto falta.
    body: [
      /^\d{2}:\d{2}$/.test(item.time) && eventInstant(item) - Date.now() < 24 * 60 * 60 * 1000
        ? describeCountdown(eventInstant(item) - Date.now()) : '',
      describeWhen(item),
      board.name,
    ].filter(Boolean).join(' · '),
    tag,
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
  for (const board of state.boards) {
    if (board.type !== 'agenda') continue;
    for (const item of state.items.get(board.id) || []) {
      if (item.done || !item.text || !isValidISODate(item.date)) continue;
      const at = reminderInstant(item, settings.lead);
      if (at > now + HORIZON_MS) continue;
      if (fired[reminderTag(board.id, item)]) continue;
      if (at <= now) {
        // A hora do aviso já passou, mas o compromisso ainda não começou (ou
        // acabou de começar): avisa agora. Acontece quando o compromisso é
        // criado com menos antecedência do que a escolhida, ou quando o app
        // acabou de abrir.
        if (eventInstant(item) >= now - LATE_GRACE_MS) showReminder(board, item);
        continue;
      }
      state.timers.push(setTimeout(() => showReminder(board, item), at - now));
    }
  }
  // Timers longos atrasam quando o aparelho dorme: replaneja de tempos em tempos.
  state.replanTimer = setTimeout(plan, 15 * 60 * 1000);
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
    state.unsubItems.set(id, state.store.onItems(id, (items) => {
      state.items.set(id, items);
      plan();
    }, (err) => console.warn('Lembretes: agenda indisponível.', err)));
  }
}

function stopWatching() {
  state.unsubBoards?.();
  state.unsubBoards = null;
  for (const unsub of state.unsubItems.values()) unsub?.();
  state.unsubItems.clear();
  state.items.clear();
  state.boards = [];
  clearTimers();
}

function startWatching() {
  stopWatching();
  if (!state.store || !settings.enabled || permission() !== 'granted') return;
  state.unsubBoards = state.store.onBoards((boards) => {
    state.boards = boards;
    watchItems();
    plan();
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
  await setDoc(doc(state.db.db, 'pushSubs', id), {
    email: state.user.email,
    uid: state.user.uid,
    endpoint: json.endpoint,
    p256dh: json.keys?.p256dh || '',
    auth: json.keys?.auth || '',
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo',
    lead: settings.lead,
    updatedAt: Date.now(),
  });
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
  $('reminders-test').hidden = !toggle.checked;

  if (perm === 'unsupported') {
    status.textContent = 'Este navegador não permite notificações. No iPhone, instale o app na tela de início (Compartilhar → Adicionar à Tela de Início) e abra por lá.';
  } else if (perm === 'denied') {
    status.textContent = 'As notificações estão bloqueadas para este site. Libere nas configurações do navegador (ícone de cadeado ao lado do endereço) e volte aqui.';
  } else if (!toggle.checked) {
    status.textContent = 'Ligue para ser avisado antes de cada compromisso das suas agendas.';
  } else if (state.mode !== 'cloud') {
    status.textContent = 'Ligado. Como você está no modo local, o aviso só aparece com o app aberto. Entre com o Google para receber avisos mesmo com o app fechado.';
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
  if (enabled) {
    startWatching();
    try {
      await syncPush();
    } catch (err) {
      console.warn('Push não ativado.', err);
    }
  } else {
    stopWatching();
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

  bindAsk();
  renderDialog();
  scheduleAsk();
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
