/* Service worker do Editor de PDF PRO.
   Guarda o aplicativo no navegador para funcionar sem internet.
   Os PDFs do usuário NUNCA passam por aqui: ele só armazena os arquivos do próprio app. */
const VERSION = 'pdf-pro-v4.0.0';
const CORE = [
    './',
    'index.html',
    'manifest.webmanifest',
    'assets/css/app.css',
    'assets/js/app.js',
    'assets/img/logo-marca.png',
    'assets/img/favicon-64.png',
    'assets/img/icon-192.png',
    'vendor/pdf-lib/pdf-lib.min.js',
    'vendor/pdfjs/pdf.min.js',
    'vendor/pdfjs/pdf.worker.min.js',
];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
    const isVendor = req.url.includes('/vendor/');
    event.respondWith((async () => {
        const cache = await caches.open(VERSION);
        if (isVendor) {
            // Bibliotecas com versão fixa: cache primeiro
            const hit = await cache.match(req);
            if (hit) return hit;
            const res = await fetch(req);
            if (res.ok) cache.put(req, res.clone());
            return res;
        }
        // Arquivos do app: rede primeiro (pega atualizações), cache se estiver offline
        try {
            const res = await fetch(req);
            if (res.ok) cache.put(req, res.clone());
            return res;
        } catch (err) {
            const hit = await cache.match(req, { ignoreSearch: true });
            if (hit) return hit;
            if (req.mode === 'navigate') return cache.match('index.html');
            throw err;
        }
    })());
});
