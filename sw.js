/* Service Worker do Quadro Branco — app shell offline. */

// Mude a versão a cada publicação para o navegador trocar o cache antigo.
const CACHE = 'quadro-branco-v16';
const SDK_PREFIX = 'https://www.gstatic.com/firebasejs/';

const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './firebase-config.js',
  './js/app.js',
  './js/util.js',
  './js/firebase.js',
  './js/local-store.js',
  './js/cloud-store.js',
  './js/reminders.js',
  './js/schedule.js',
  './js/upcoming.js',
  './js/gcal.js',
  './js/settings.js',
  './icons/favicon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((name) => name !== CACHE).map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  const isSdk = request.url.startsWith(SDK_PREFIX);

  // Tudo que fala com o Firestore e com o login (googleapis, firebaseapp.com)
  // passa direto: são chamadas dinâmicas e o próprio SDK cuida do offline.
  if (!sameOrigin && !isSdk) return;

  // Funções do servidor (api/) são sempre dinâmicas.
  if (sameOrigin && url.pathname.startsWith('/api/')) return;

  // SDK do Firebase: a URL tem a versão, então o conteúdo nunca muda. Cache
  // primeiro — é o que permite abrir o app offline já logado.
  if (isSdk) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      }))
    );
    return;
  }

  // Arquivos do próprio app: rede primeiro, cache como reserva offline.
  // Servir JS do cache e revalidar depois podia misturar arquivos de versões
  // diferentes após um deploy (um app.js novo com um util.js antigo) e travar
  // a tela no "Carregando…".
  const cacheKey = request.mode === 'navigate' ? './index.html' : request;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(cacheKey, copy));
        }
        return response;
      })
      .catch(() => caches.match(cacheKey).then((cached) => cached || Response.error()))
  );
});

/* ---------- Lembretes da agenda (Web Push) ---------- */

// O servidor (api/reminders.js) envia { title, body, tag, url, boardId }.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Quadro Branco', {
      body: data.body || 'Você tem um compromisso.',
      // Mesma tag do lembrete local: se os dois chegarem, aparece um só.
      tag: data.tag || 'qb:push',
      // Lembretes progressivos chegam com a mesma tag: substituem o aviso
      // anterior e voltam a tocar.
      renotify: Boolean(data.renotify && data.tag),
      icon: 'icons/icon-192.png',
      badge: 'icons/favicon.png',
      data: { url: data.url || './', boardId: data.boardId || '' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(self.registration.scope));
      if (open) return open.focus();
      return self.clients.openWindow(target);
    })
  );
});
