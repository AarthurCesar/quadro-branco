/* Service Worker do Quadro Branco — app shell offline. */

const CACHE = 'quadro-branco-v2';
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

  // Navegação: rede primeiro para pegar atualizações, com o shell como reserva.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Demais recursos: responde do cache e revalida em segundo plano. Guardar o
  // SDK do Firebase aqui é o que permite abrir o app offline já logado.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type !== 'opaque') {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
