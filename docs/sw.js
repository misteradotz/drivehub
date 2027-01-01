const CACHE = 'drivehub-v17';

/* Streaming video/musik dari Drive langsung di DriveHub.
   Pemutar meminta alamat same-origin "drive-media?acct=…&file=…";
   di sini token akun pemilik file dibaca dari IndexedDB sesi DriveHub
   (token tidak pernah ada di alamat URL), lalu permintaan diteruskan
   ke Google Drive dengan header Authorization dan Range apa adanya,
   supaya video besar bisa mulai berputar dan digeser (seek) tanpa
   diunduh seluruhnya dulu. Respons media tidak pernah di-cache. */
function sessionToken(email) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('drivehub-session', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
      req.onsuccess = () => {
        const db = req.result;
        try {
          const get = db.transaction('kv', 'readonly').objectStore('kv').get('session');
          get.onsuccess = () => {
            db.close();
            try {
              const data = JSON.parse(get.result || '{}');
              const acct = (data.accounts || []).find((a) => a.email === email);
              resolve((acct && acct.token) || '');
            } catch (e) { resolve(''); }
          };
          get.onerror = () => { db.close(); resolve(''); };
        } catch (e) { db.close(); resolve(''); }
      };
      req.onerror = () => resolve('');
      req.onblocked = () => resolve('');
    } catch (e) { resolve(''); }
  });
}

async function driveMedia(request) {
  const url = new URL(request.url);
  const acct = url.searchParams.get('acct') || '';
  const id = url.searchParams.get('file') || '';
  const token = await sessionToken(acct);
  if (!token || !id) return new Response('Sesi tidak tersedia', { status: 401 });
  const headers = { Authorization: 'Bearer ' + token };
  const range = request.headers.get('range');
  if (range) headers.Range = range;
  let resp;
  try {
    resp = await fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) +
        '?alt=media&supportsAllDrives=true',
      { headers }
    );
  } catch (e) {
    return new Response('Gagal mengambil media dari Drive', { status: 502 });
  }
  const out = new Headers(resp.headers);
  out.set('Accept-Ranges', 'bytes');
  out.delete('set-cookie');
  /* Body fetch sudah ter-decode; header encoding/length lama bisa
     membuat pemutar menolak stream. */
  out.delete('content-encoding');
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: out
  });
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(['./', './index.html', './manifest.webmanifest']))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin === self.location.origin && url.pathname.endsWith('/drive-media')) {
    e.respondWith(driveMedia(e.request));
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && r.status === 200 && !e.request.headers.get('range')) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});
