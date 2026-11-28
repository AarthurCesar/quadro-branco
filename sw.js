/* Service Worker do Quadro Branco — app shell offline. */

// Mude a versão a cada publicação para o navegador trocar o cache antigo.
const CACHE = 'quadro-branco-v3';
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
