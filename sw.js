/**
 * Service worker del guscio di Laboratorio Ordini.
 *
 *  - riceve le condivisioni (share target, POST multipart) e le parcheggia in
 *    IndexedDB finche' l'app non conferma di averle salvate sul server;
 *  - mostra le notifiche push;
 *  - tiene in cache il solo guscio (i dati arrivano sempre dal foglio).
 *
 * ATTENZIONE: questo guscio condivide l'origine con la Sala Feste
 * (antoniomiccoli-ship-it.github.io): cache e database vanno sempre filtrati
 * per il proprio prefisso, altrimenti si cancella la roba dell'altra app.
 */
const PREFISSO = 'labordini-';
const CACHE = PREFISSO + 'guscio-v1';
const GUSCIO = ['./', './index.html', './manifest.webmanifest', './icona-192.png', './icona-512.png'];

const DB_NOME = 'labordini';
const DB_TABELLA = 'condivisioni';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(GUSCIO)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((chiavi) => Promise.all(chiavi
        .filter((k) => k.startsWith(PREFISSO) && k !== CACHE)   // solo le NOSTRE vecchie cache
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* ------------------------------ IndexedDB ------------------------------ */

function apriDb() {
  return new Promise((ok, ko) => {
    const r = indexedDB.open(DB_NOME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(DB_TABELLA, { keyPath: 'chiave' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
}

function salvaCondivisione(rec) {
  return apriDb().then((db) => new Promise((ok, ko) => {
    const tx = db.transaction(DB_TABELLA, 'readwrite');
    tx.objectStore(DB_TABELLA).put(rec);
    tx.oncomplete = () => ok();
    tx.onerror = () => ko(tx.error);
  }));
}

function nuovaChiave() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return 'w' + Date.now().toString(36) + Array.from(b, (x) => ('0' + x.toString(16)).slice(-2)).join('');
}

/* ------------------------------ richieste ------------------------------ */

async function riceviCondivisione(richiesta) {
  const chiave = nuovaChiave();
  try {
    const dati = await richiesta.formData();
    let files = dati.getAll('file').filter((f) => f && typeof f !== 'string' && f.size > 0);
    // Alcune app mandano il testo come file .txt invece che nel campo testo:
    // quelli piccoli diventano testo, cosi' l'AI li legge.
    const testiDaFile = [];
    for (const f of files.slice()) {
      if (/^text\/plain/i.test(f.type || '') && f.size < 200000) {
        testiDaFile.push((await f.text()).trim());
        files = files.filter((x) => x !== f);
      }
    }
    const pezzi = [dati.get('titolo'), dati.get('testo'), dati.get('indirizzo')]
      .map((x) => (typeof x === 'string' ? x.trim() : ''))
      .concat(testiDaFile)
      .filter(Boolean);
    // WhatsApp a volte mette lo stesso testo sia nel titolo sia nel corpo.
    const testo = pezzi.filter((p, i) => pezzi.indexOf(p) === i).join('\n');
    await salvaCondivisione({ chiave, testo, files, quando: Date.now() });
    return Response.redirect('./index.html?condivisione=' + chiave, 303);
  } catch (err) {
    return Response.redirect('./index.html?erroreCondivisione=1', 303);
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // La condivisione arriva in POST: va presa PRIMA del filtro sui GET qui sotto.
  if (e.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/condividi')) {
    e.respondWith(riceviCondivisione(e.request));
    return;
  }

  if (url.origin !== self.location.origin || e.request.method !== 'GET') return;
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;

  e.respondWith(
    fetch(e.request)
      .then((risposta) => {
        const copia = risposta.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia)).catch(() => {});
        return risposta;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then((r) => r || caches.match('./index.html')))
  );
});

/* ------------------------------ notifiche ------------------------------ */

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { titolo: 'Laboratorio Ordini', testo: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titolo || 'Laboratorio Ordini', {
    body: d.testo || '',
    icon: './icona-192.png',
    badge: './icona-192.png',
    lang: 'it',
    tag: d.ordineId ? 'ordine-' + d.ordineId : 'labordini',
    renotify: true,
    data: { ordineId: d.ordineId || '' }
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const ordineId = (e.notification.data && e.notification.data.ordineId) || '';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((aperte) => {
      for (const c of aperte) {
        if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
          if (ordineId) c.postMessage({ app: 'ordini', tipo: 'apri', ordineId });
          return c.focus();
        }
      }
      return self.clients.openWindow('./index.html' + (ordineId ? '?apri=' + encodeURIComponent(ordineId) : ''));
    })
  );
});
