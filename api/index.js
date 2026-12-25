/* ============================================================
   NDRATIK SERVERLESS API — Vercel v5.5
   File: api/index.js
   ============================================================ */
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const crypto = require('crypto');
const net = require('net');
const dns = require('dns');
const http = require('http');
const https = require('https');

const app = express();

const JEREXD_BASE  = process.env.JEREXD_BASE  || 'https://api.jerexd.my.id/api/downloader';
const JEREXD_KEY   = process.env.JEREXD_APIKEY || '';
const APIFY_TOKEN  = process.env.APIFY_TOKEN  || '';
const APIFY_ACTOR  = process.env.APIFY_ACTOR  || 'easyapi~all-in-one-media-downloader';
const FIREBASE_DB  = process.env.FIREBASE_DB_URL || 'https://ndraapp-71d53-default-rtdb.firebaseio.com';

app.use(cors({ origin: '*', maxAge: 86400 }));
app.use(express.json({ limit: '4mb' }));

const httpClient = axios.create({ timeout: 20000 });

/* ---------- BATAS SPAM ---------- */
/* per IP per menit. Disimpan di memori, jadi hanya berlaku per instance Vercel */
const hits = new Map();
function limit(name, maxOrFn) {
  return async (req, res, next) => {
    const max = typeof maxOrFn === 'function' ? await maxOrFn() : maxOrFn;
    const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0];
    const key = name + ip, now = Date.now();
    let h = hits.get(key);
    if (!h || now > h.reset) h = { n: 0, reset: now + 60000 };
    h.n++;
    if (hits.size > 5000) hits.clear();
    hits.set(key, h);
    if (h.n > max) return res.status(429).json({ ok: false, error: 'Terlalu banyak permintaan, tunggu 1 menit' });
    next();
  };
}

/* ---------- DB AUTH ---------- */
/* FIREBASE_SERVICE_ACCOUNT = isi file JSON service account (env Vercel, jangan di-commit).
   Dengan ini server tetap bisa baca/tulis walau rules database dikunci. */
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
let dbToken = null, dbTokenExp = 0;
async function dbAuth() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return {};
  if (!dbToken || Date.now() > dbTokenExp) {
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(body), sa.private_key).toString('base64url');
    const res = await axios.post('https://oauth2.googleapis.com/token', new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: body + '.' + sig
    }), { timeout: 10000 });
    dbToken = res.data.access_token;
    dbTokenExp = Date.now() + 50 * 60 * 1000;
  }
  return { access_token: dbToken };
}

/* ---------- DB HELPERS ---------- */
async function dbRequest(method, path, data, query) {
  const res = await httpClient.request({
    method,
    url: `${FIREBASE_DB}/${path}.json`,
    params: { ...(await dbAuth()), ...query },
    /* stringify supaya nilai string (API key) terkirim sebagai JSON valid */
    data: data === undefined ? undefined : JSON.stringify(data),
    headers: { 'Content-Type': 'application/json' },
    timeout: 12000
  });
  return res.data;
}
const dbGet = path => dbRequest('get', path);
const dbPut = (path, data) => dbRequest('put', path, data);
const dbDelete = path => dbRequest('delete', path);
const dbPost = (path, data) => dbRequest('post', path, data);
const dbPatch = (path, data) => dbRequest('patch', path, data);
const dbLast = (path, n) => dbRequest('get', path, undefined, { orderBy: '"$key"', limitToLast: n });

/* ---------- CONFIG CACHE, STATISTIK, LOG ---------- */
let cfgCache = null, cfgTime = 0;
async function getConfig() {
  if (!cfgCache || Date.now() - cfgTime > 15000) {
    try { cfgCache = (await dbGet('config')) || {}; cfgTime = Date.now(); }
    catch { return cfgCache || {}; }
  }
  return cfgCache;
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Makassar' });
const plus = { '.sv': { increment: 1 } };
/* pencatatan tidak boleh menggagalkan permintaan pengguna */
const quiet = p => p.catch(e => console.warn('log:', e.message));
function countDownload(platform, ok, message) {
  const d = today(), p = String(platform || 'aio').replace(/[^a-z0-9]/g, '') || 'aio';
  const jobs = [dbPatch('stats', { [`daily/${d}/${ok ? 'ok' : 'fail'}`]: plus, [`platform/${p}/${ok ? 'ok' : 'fail'}`]: plus })];
  if (!ok) jobs.push(dbPost('logs/errors', { ts: Date.now(), platform: p, message: String(message || '').slice(0, 200) }));
  return quiet(Promise.all(jobs));
}
const audit = (req, action) => quiet(dbPost('logs/audit', { ts: Date.now(), who: req.adminEmail || '?', action: String(action).slice(0, 120) }));

/* ---------- ADMIN AUTH ---------- */
/* ADMIN_EMAILS = email admin, pisahkan dengan koma. Kalau kosong, semua aksi admin ditolak. */
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyCzFNu3rM-pgIVxicaGyf23V7-SiBUWI-A';
async function requireAdmin(req, res, next) {
  const allowed = String(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  const uids = String(process.env.ADMIN_UIDS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!allowed.length && !uids.length) return res.status(503).json({ ok: false, error: 'ADMIN_EMAILS belum diset di server' });
  const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (!token) return res.status(401).json({ ok: false, error: 'Login dulu' });
  try {
    const r = await axios.post(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      { idToken: token }, { timeout: 10000 }
    );
    const user = r.data.users && r.data.users[0];
    const byUid = !!user && uids.includes(user.localId);
    const byEmail = !!user && user.emailVerified === true && allowed.includes(String(user.email).toLowerCase());
    if (!byUid && !byEmail) {
      return res.status(403).json({ ok: false, error: 'Akun ini bukan admin' });
    }
    req.adminEmail = user.email || user.localId;
    next();
  } catch {
    res.status(401).json({ ok: false, error: 'Sesi tidak valid, login ulang' });
  }
}

/* ---------- API KEY CACHE ---------- */
let cachedKeys = null, cacheTime = 0;
async function getApiKey(platform) {
  const now = Date.now();
  if (!cachedKeys || now - cacheTime > 60000) {
    try {
      const data = await dbGet('apiKeys');
      cachedKeys = data || {};
      cacheTime = now;
    } catch { cachedKeys = cachedKeys || {}; }
  }
  return cachedKeys[platform] || JEREXD_KEY;
}

/* ---------- ENDPOINTS ---------- */
const ENDPOINTS = {
  aio: 'aio', aiov2: 'aiov2',
  tiktok: 'tiktok', tiktokstiker: 'tiktokstiker', savett: 'savett',
  instagram: 'instagram', instagramv2: 'instagram-v2',
  facebook: 'facebook',
  youtube: 'youtube', ytmp3: 'ytmp3', ytmp3v2: 'ytmp3v2',
  ytmp4: 'ytmp4', ytmp4is: 'ytmp4is', ytmp4v2: 'ytmp4v2',
  y2mate: 'y2mate', ssyoutube: 'ssyoutube-ytdl', play: 'play',
  spotify: 'spotify', spotifyv2: 'spotifyv2', spotifyv3: 'spotifyv3',
  spotidownloader: 'spotidownloader',
  applemusic: 'applemusicdl',
  soundcloud: 'soundcloud',
  x: 'x',
  pin: 'pin', pinterest: 'pinterest-downloader', pinvid: 'pinvid',
  douyin: 'douyin', capcut: 'capcut', snackvideo: 'snackvideo',
  pixiv: 'pixiv', curseforge: 'curseforge',
  vidssave: 'vidssave', fastdl: 'fastdl', cnvmp3: 'cnvmp3'
};

/* ---------- URL GUARD ---------- */
const PRIVATE_NETS = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE_NETS.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE_NETS.addSubnet(ip, bits, 'ipv6');
const isPrivateIp = ip => PRIVATE_NETS.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');

/* cek hasil DNS tepat sebelum koneksi dibuka (termasuk saat redirect) */
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some(a => isPrivateIp(a.address))) return cb(new Error('Host tidak diizinkan'));
    if (options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}
const safeHttpAgent = new http.Agent({ lookup: safeLookup });
const safeHttpsAgent = new https.Agent({ lookup: safeLookup });

function validateUrl(url) {
  if (!url || typeof url !== 'string') throw new Error('URL wajib diisi');
  if (url.length > 2048) throw new Error('URL terlalu panjang');
  let u;
  try { u = new URL(url); } catch { throw new Error('URL tidak valid'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Protocol tidak didukung');
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && isPrivateIp(host))) throw new Error('Host tidak diizinkan');
  return u;
}

/* ---------- HELPERS ---------- */
const AUDIO_EXT = /\.(mp3|m4a|wav|opus|aac|ogg)(\?|$|#)/i;
const VIDEO_EXT = /\.(mp4|mov|webm|mkv|flv|m3u8)(\?|$|#)/i;
const IMAGE_EXT = /\.(jpg|jpeg|png|webp|gif|bmp)(\?|$|#)/i;
const THUMB_KEYS = new Set(['thumbnail','thumb','thumbs','cover','image','poster','avatar','profile','pfp','preview','pic','picture']);
const isUrl = s => typeof s === 'string' && /^https?:\/\//i.test(s);

function pickLabelFromKey(key) {
  const k = (key || '').toLowerCase();
  if (/hd|1080|720|high/.test(k)) return 'HD';
  if (/sd|480|360|low/.test(k)) return 'SD';
  if (/no.?water|nowm|without/.test(k)) return 'No Watermark';
  if (/water|wm/.test(k)) return 'With Watermark';
  if (/audio|mp3|music|sound/.test(k)) return 'Audio';
  if (/video|mp4/.test(k)) return 'Video';
  if (/image|photo|foto|jpg|jpeg|png/.test(k)) return 'Foto';
  return null;
}
function detectType(url, label, key) {
  const u = (url || '').toLowerCase();
  const k = (key || '').toLowerCase();
  const l = (label || '').toLowerCase();
  if (AUDIO_EXT.test(u) || /audio|mp3|music|sound/.test(k) || /audio|mp3/.test(l)) return 'audio/mpeg';
  if (VIDEO_EXT.test(u) || /video|mp4/.test(k) || /video|hd|sd|water/.test(l)) return 'video/mp4';
  if (IMAGE_EXT.test(u) || /image|photo|img|pic/.test(k)) return 'image/jpeg';
  return 'video/mp4';
}
function isMediaUrl(url, key) {
  const u = url.toLowerCase();
  const k = (key || '').toLowerCase();
  if (/^(images|photos|slides)$/.test(k)) return true;
  if (IMAGE_EXT.test(u)) return false;
  if (THUMB_KEYS.has(k)) return false;
  if (AUDIO_EXT.test(u) || VIDEO_EXT.test(u)) return true;
  if (/video|audio|music|mp3|mp4|hd|sd|watermark|nowm|download/i.test(k)) return true;
  if (/tikcdn|tiktokcdn|byteoversea|googlevideo|cdninstagram|fbcdn|scontent/i.test(u)) return true;
  return false;
}

/* ---------- NORMALIZE ---------- */
function normalize(data, platform, sourceUrl, audioOnly) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'Empty response' };
  if (data.ok === false || data.status === false)
    return { ok: false, error: data.error || data.message || 'API error' };
  if (data.statusCode && data.statusCode >= 400)
    return { ok: false, error: data.error || data.message || 'HTTP ' + data.statusCode };

  const root = data.data || data.result || data;
  const title = root.title || root.caption || root.desc || root.description || root.name ||
                data.title || data.caption || data.desc || 'Media';
  const thumbnail = root.thumbnail || root.thumb || root.cover || root.image || root.poster ||
                    root.avatar || data.thumbnail || data.thumb || data.cover || data.poster || '';
  const duration = root.duration || root.duration_seconds || data.duration || 0;
  const rawAuthor = root.author || root.username || root.uploader || root.nickname ||
                    data.author || data.username || data.uploader || '';
  const author = typeof rawAuthor === 'string' ? rawAuthor
    : String((rawAuthor && (rawAuthor.nickname || rawAuthor.name || rawAuthor.username || rawAuthor.unique_id)) || '');

  const formats = [];
  const seen = new Set();
  let nodesScanned = 0;
  const MAX_NODES = 4000;

  function addFormat(label, type, url, size) {
    if (!isUrl(url) || seen.has(url)) return;
    seen.add(url);
    if (audioOnly) {
      type = 'audio/mpeg';
      if (!label || label === 'File') label = 'Audio MP3';
    }
    formats.push({
      label: label || 'File',
      type: type || 'video/mp4',
      url,
      size: typeof size === 'number' && size > 0 ? size : 0
    });
  }

  function scan(obj, key, depth) {
    if (nodesScanned++ > MAX_NODES || !obj || depth > 8) return;
    if (typeof obj === 'string') {
      if (!isUrl(obj) || !isMediaUrl(obj, key)) return;
      const lbl = pickLabelFromKey(key) || 'File';
      addFormat(lbl, detectType(obj, lbl, key), obj, 0);
      return;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) scan(item, key, depth + 1);
      return;
    }
    if (typeof obj === 'object') {
      if (typeof obj.url === 'string' && isUrl(obj.url)) {
        const lbl = obj.label || obj.quality || obj.resolution || obj.format || obj.type || pickLabelFromKey(key) || 'File';
        addFormat(lbl, obj.type || obj.mime || detectType(obj.url, lbl, key), obj.url, obj.size || obj.filesize || 0);
      }
      if (typeof obj.link === 'string' && isUrl(obj.link) && !obj.url) {
        const lbl = obj.label || obj.quality || obj.resolution || pickLabelFromKey(key) || 'File';
        addFormat(lbl, detectType(obj.link, lbl, key), obj.link, obj.size || 0);
      }
      if (typeof obj.download_url === 'string' && isUrl(obj.download_url)) {
        const lbl = obj.label || obj.quality || pickLabelFromKey(key) || 'File';
        addFormat(lbl, detectType(obj.download_url, lbl, key), obj.download_url, obj.size || 0);
      }
      for (const k of Object.keys(obj)) {
        if (THUMB_KEYS.has(k.toLowerCase())) continue;
        scan(obj[k], k, depth + 1);
      }
    }
  }

  scan(data, '', 0);

  // Filter label "File" tanpa ekstensi media jelas
  const filtered = formats.filter(f => {
    if ((f.label || '').toLowerCase() === 'file') {
      return /\.(mp4|mov|webm|mp3|m4a)(\?|$|#)/i.test(f.url);
    }
    return true;
  });

  // Dedupe label+type
  const unique = [];
  const keySet = new Set();
  for (const f of filtered) {
    /* foto carousel: tiap URL beda = file beda (URL kembar sudah dibuang di addFormat) */
    const isImage = /image|foto|photo/i.test(f.type + ' ' + f.label);
    const k = isImage ? f.url : (f.label || '').toLowerCase() + '|' + (f.type || '').toLowerCase();
    if (keySet.has(k)) continue;
    keySet.add(k);
    unique.push(f);
  }

  const finalFormats = unique.slice(0, 40);
  let photo = 0;
  const photos = finalFormats.filter(f => f.label === 'Foto');
  if (photos.length > 1) for (const f of photos) f.label = 'Foto ' + (++photo);
  if (!finalFormats.length) return { ok: false, error: 'Tidak ada URL media ditemukan' };

  return { ok: true, title, thumbnail, duration, author, platform, sourceUrl, formats: finalFormats };
}

/* ---------- JEREXD ---------- */
async function callJerexd(endpoint, url, platform, timeout = 20000) {
  const key = await getApiKey(platform || 'aio');
  const params = new URLSearchParams({ apikey: key, url });
  const full = `${JEREXD_BASE}/${endpoint}?${params.toString()}`;
  const res = await httpClient.get(full, { timeout, validateStatus: () => true });
  if (res.status >= 400) throw new Error('Jerexd HTTP ' + res.status);
  if (typeof res.data !== 'object') throw new Error('Jerexd: non-JSON');
  return res.data;
}

/* ---------- APIFY ---------- */
async function callApify(url) {
  if (!APIFY_TOKEN) throw new Error('Apify token belum diset');
  const startRes = await httpClient.post(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs?token=${APIFY_TOKEN}`,
    { url }, { timeout: 8000 }
  );
  const runId = startRes.data?.data?.id;
  if (!runId) throw new Error('Apify: gagal start');

  for (let i = 0; i < 4; i++) {
    await new Promise(r => setTimeout(r, 1500));
    const s = await httpClient.get(
      `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}?token=${APIFY_TOKEN}`,
      { timeout: 5000 }
    );
    const status = s.data?.data?.status;
    if (status === 'SUCCEEDED') {
      const items = await httpClient.get(
        `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}/dataset/items?token=${APIFY_TOKEN}`,
        { timeout: 6000 }
      );
      return Array.isArray(items.data) ? items.data[0] || {} : items.data;
    }
    if (['FAILED','ABORTED','TIMED-OUT'].includes(status)) throw new Error('Apify ' + status);
  }
  throw new Error('Apify timeout (Vercel limit)');
}

/* ---------- CADANGAN (FALLBACK) ---------- */
/* Urutan: jerexd -> izzxd -> XdAPI -> Nexa -> Apify.
   Nama endpoint diambil dari katalog tiap API; format responsnya belum dites. */
const IZZXD = {
  tiktok: 'tiktok', instagram: 'instagram', facebook: 'facebook', youtube: 'youtube', ytmp3: 'ytmp3',
  spotify: 'spotify', soundcloud: 'soundcloud', pinterest: 'pinterest', capcut: 'capcut',
  applemusic: 'applemusic', aio: null
};
const XDAPI = {
  tiktok: 'tiktokdl', instagram: 'igdl', facebook: 'facebookdl', youtube: 'ytmp4', ytmp3: 'ytmp3',
  spotify: 'spotifydl', soundcloud: 'soundclouddl', pinterest: 'pinterestdl', capcut: 'capcutdl',
  x: 'twitterdl', gdrive: 'gdrive', mediafire: 'mediafire'
};
const NEXA = {
  tiktok: 'snaptik/', instagram: 'ig', facebook: 'fb', youtube: 'ytmp4',
  spotify: 'spotify', soundcloud: 'soundcloud/', pinterest: 'pin', capcut: 'capcut',
  applemusic: 'applemusic', mediafire: 'mediafire', x: 'aio', aio: 'aio'
};

/* provider tanpa key/base yang diperlukan otomatis dilewati */
const BACKUPS = [
  { name: 'izzxd', map: IZZXD, base: () => 'https://api.izzxd.com/api/downloader',
    key: () => process.env.IZZXD_APIKEY, needKey: true },
  { name: 'xdapi', map: XDAPI, base: () => 'https://api.xdserver.my.id/api',
    key: () => process.env.XDAPI_APIKEY, needKey: false },
  { name: 'nexa', map: NEXA, base: () => process.env.NEXA_BASE && process.env.NEXA_BASE.replace(/\/+$/, '') + '/api',
    key: () => process.env.NEXA_APIKEY, needKey: true }
];

async function callBackup(p, endpoint, url, timeout) {
  const params = { url };
  if (p.key()) params.apikey = p.key();
  const res = await httpClient.get(`${p.base()}/${endpoint}`, { params, timeout, validateStatus: () => true });
  if (res.status >= 400) throw new Error('HTTP ' + res.status);
  if (typeof res.data !== 'object') throw new Error('non-JSON');
  return res.data;
}

/* coba berurutan sampai ada hasil yang berisi media */
async function resolveMedia({ endpoint, url, detected, audioOnly }) {
  const deadline = Date.now() + 25000;
  const errors = [];
  const kind = audioOnly ? 'ytmp3' : detected === 'tiktokstiker' ? null : detectPlatform(url);

  const attempts = [['jerexd', () => callJerexd(endpoint, url, detected, 8000)]];
  for (const p of BACKUPS) {
    const ep = p.map[kind];
    if (ep && p.base() && (!p.needKey || p.key())) {
      attempts.push([p.name, left => callBackup(p, ep, url, Math.min(6000, left))]);
    }
  }
  if (!audioOnly && APIFY_TOKEN) attempts.push(['apify', () => callApify(url)]);

  for (const [source, run] of attempts) {
    const left = deadline - Date.now();
    if (left < 2000) break;
    try {
      const result = normalize(await run(left), detected, url, audioOnly);
      if (result.ok) return { ...result, source };
      throw new Error(result.error);
    } catch (e) {
      console.warn(source, 'gagal:', e.message);
      errors.push(source + ': ' + e.message);
    }
  }
  return { ok: false, error: audioOnly ? 'Audio gagal diambil, coba lagi nanti' : 'Semua sumber gagal, coba lagi nanti', log: errors.join(' | ') };
}

/* ---------- DETECT PLATFORM ---------- */
function detectPlatform(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return 'aio'; }
  if (/(^|\.)tiktok\.com$/.test(host) || host.startsWith('vm.') || host.startsWith('vt.')) return 'tiktok';
  if (/(^|\.)instagram\.com$/.test(host) || host === 'instagr.am') return 'instagram';
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') return 'youtube';
  if (/(^|\.)facebook\.com$/.test(host) || host === 'fb.watch' || host === 'fb.com') return 'facebook';
  if (/(^|\.)spotify\.com$/.test(host) || host === 'spoti.fi') return 'spotify';
  if (/(^|\.)(twitter|x)\.com$/.test(host) || host === 't.co') return 'x';
  if (/(^|\.)pinterest\.com$/.test(host) || host === 'pin.it') return 'pinterest';
  if (/(^|\.)douyin\.com$/.test(host)) return 'douyin';
  if (/(^|\.)capcut\.com$/.test(host)) return 'capcut';
  if (/(^|\.)snackvideo\.com$/.test(host)) return 'snackvideo';
  if (/(^|\.)pixiv\.net$/.test(host)) return 'pixiv';
  if (/(^|\.)soundcloud\.com$/.test(host)) return 'soundcloud';
  if (/(^|\.)music\.apple\.com$/.test(host)) return 'applemusic';
  if (/(^|\.)curseforge\.com$/.test(host)) return 'curseforge';
  if (host === 'drive.google.com') return 'gdrive';
  if (/(^|\.)mediafire\.com$/.test(host)) return 'mediafire';
  return 'aio';
}

/* ============================================================
   ROUTES
   ============================================================ */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true, service: 'ndratik', version: '5.5',
    uptime: Math.round(process.uptime()), ts: Date.now(),
    sources: { jerexd: !!JEREXD_KEY, izzxd: !!process.env.IZZXD_APIKEY, xdapi: true, nexa: !!(process.env.NEXA_BASE && process.env.NEXA_APIKEY), apify: !!APIFY_TOKEN, db: !!FIREBASE_DB }
  });
});
app.get('/health', (req, res) => res.redirect('/api/health'));

/* ---------- TOOLS ---------- */
const validId = id => /^[a-z0-9-]{1,60}$/.test(id);
const text = (v, n) => String(v ?? '').slice(0, n);
const toolId = req => String(req.params.id || '').toLowerCase();
function toolMeta(input, old = {}) {
  const pick = (k, n) => text(input[k] !== undefined ? input[k] : old[k], n);
  return {
    name: pick('name', 60), description: pick('description', 200), category: pick('category', 30),
    version: pick('version', 20), changelog: pick('changelog', 500),
    active: input.active !== undefined ? !!input.active : old.active !== false,
    order: Number(input.order !== undefined ? input.order : old.order) || 0
  };
}
function listTools(data, all) {
  return Object.entries(data || {}).map(([id, t = {}]) => ({
    ...toolMeta({}, t), id: t.id || id, ts: t.ts || 0, size: t.size || 0
  })).filter(t => all || t.active).sort((a, b) => a.order - b.order || b.ts - a.ts);
}
function toolRoute(handler, failMessage) {
  return async (req, res) => {
    try {
      const id = toolId(req);
      if (!validId(id)) return res.status(400).json({ ok: false, error: 'ID invalid' });
      await handler(req, res, id);
    } catch (e) {
      console.error(failMessage, e.message);
      res.status(502).json({ ok: false, error: failMessage });
    }
  };
}
const notFound = res => res.status(404).json({ ok: false, error: 'Tool tidak ditemukan' });

app.get('/api/tools', async (req, res) => {
  try { res.json({ ok: true, tools: listTools(await dbGet('tools')) }); }
  catch { res.status(502).json({ ok: false, error: 'Gagal ambil tools' }); }
});
app.get('/tools', (req, res) => res.redirect('/api/tools'));

app.get('/api/tools/:id', toolRoute(async (req, res, id) => {
  const tool = await dbGet('tools/' + id);
  if (!tool || tool.active === false) return notFound(res);
  res.json({ ok: true, ...tool });
}, 'Gagal ambil tool'));
app.get('/tools/:id', (req, res) => res.redirect(`/api/tools/${req.params.id}`));

app.get('/api/admin/tools', requireAdmin, async (req, res) => {
  try { res.json({ ok: true, tools: listTools(await dbGet('tools'), true), trash: listTools(await dbGet('trash'), true) }); }
  catch { res.status(502).json({ ok: false, error: 'Gagal ambil tools' }); }
});
app.get('/api/admin/tools/:id', requireAdmin, toolRoute(async (req, res, id) => {
  const tool = await dbGet('tools/' + id);
  if (!tool) return notFound(res);
  res.json({ ok: true, ...tool });
}, 'Gagal ambil tool'));

app.put('/api/tools/:id', requireAdmin, toolRoute(async (req, res, id) => {
  const body = req.body || {};
  const html = String(body.html || '');
  if (!/<html|<body/i.test(html) || Buffer.byteLength(html) > 500 * 1024) {
    return res.status(400).json({ ok: false, error: 'HTML tidak valid atau lebih dari 500 KB' });
  }
  const old = (await dbGet('tools/' + id)) || {};
  await dbPut('tools/' + id, { ...toolMeta(body, old), id, html, ts: Date.now(), size: Buffer.byteLength(html) });
  await audit(req, 'Simpan tool ' + id);
  res.json({ ok: true });
}, 'Gagal simpan tool'));

app.patch('/api/tools/:id', requireAdmin, toolRoute(async (req, res, id) => {
  const old = await dbGet('tools/' + id);
  if (!old) return notFound(res);
  await dbPatch('tools/' + id, toolMeta(req.body || {}, old));
  await audit(req, 'Ubah tool ' + id);
  res.json({ ok: true });
}, 'Gagal ubah tool'));

/* hapus = pindah ke Sampah */
app.delete('/api/tools/:id', requireAdmin, toolRoute(async (req, res, id) => {
  const tool = await dbGet('tools/' + id);
  if (!tool) return notFound(res);
  await dbPut('trash/' + id, tool);
  await dbDelete('tools/' + id);
  await audit(req, 'Buang tool ' + id);
  res.json({ ok: true });
}, 'Gagal hapus tool'));

app.post('/api/trash/:id/restore', requireAdmin, toolRoute(async (req, res, id) => {
  const tool = await dbGet('trash/' + id);
  if (!tool) return notFound(res);
  if (await dbGet('tools/' + id)) return res.status(409).json({ ok: false, error: 'Sudah ada tool dengan ID ini' });
  await dbPut('tools/' + id, tool);
  await dbDelete('trash/' + id);
  await audit(req, 'Pulihkan tool ' + id);
  res.json({ ok: true });
}, 'Gagal pulihkan tool'));

app.delete('/api/trash/:id', requireAdmin, toolRoute(async (req, res, id) => {
  await dbDelete('trash/' + id);
  await audit(req, 'Hapus permanen ' + id);
  res.json({ ok: true });
}, 'Gagal hapus permanen'));

/* ---------- CONFIG ---------- */
app.get('/api/config', async (req, res) => {
  try { const cfg = await dbGet('config'); res.json({ ok: true, ...(cfg || {}) }); }
  catch { res.status(502).json({ ok: false, error: 'Gagal ambil config' }); }
});
app.get('/config', (req, res) => res.redirect('/api/config'));

function cleanSamples(input) {
  const out = {};
  for (const k of ['video', 'foto', 'audio']) {
    const x = (input && input[k]) || {};
    const url = String(x.url || '').trim().slice(0, 2048);
    if (/^https:\/\//i.test(url)) out[k] = { url, title: text(x.title, 100), meta: text(x.meta, 60) };
  }
  return out;
}
const https_ = v => (/^https:\/\//i.test(String(v || '').trim()) ? text(v, 500).trim() : '');
const num = (v, min, max, def) => (v === '' || v == null || isNaN(v) ? def : Math.min(max, Math.max(min, Math.round(Number(v)))));
const list = (v, re, n) => (Array.isArray(v) ? v : []).filter(x => re.test(x)).slice(0, n);
/* thumbnail disimpan terpisah supaya /api/config tetap ringan */
const IMG_DATA = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/;
const IMG_ID = /^[a-f0-9]{16}$/;
const validImage = d => typeof d === 'string' && d.length <= 300000 && IMG_DATA.test(d);
const cleanImage = v => (/^\/api\/img\/[a-f0-9]{16}$/.test(v) ? v : https_(v));
function cleanConfig(b = {}) {
  return {
    bannerText: text(b.bannerText, 200), bannerLink: https_(b.bannerLink),
    bannerImage: cleanImage(b.bannerImage), musicUrl: https_(b.musicUrl),
    bannerStart: num(b.bannerStart, 0, 4e12, 0), bannerEnd: num(b.bannerEnd, 0, 4e12, 0),
    maintenance: !!b.maintenance, maintenanceMessage: text(b.maintenanceMessage, 150),
    appVersion: text(b.appVersion, 20), siteName: text(b.siteName, 24), logoUrl: https_(b.logoUrl),
    heroTitle: text(b.heroTitle, 60), heroAccent: text(b.heroAccent, 30), heroSub: text(b.heroSub, 200),
    footerText: text(b.footerText, 200), tiktokUrl: https_(b.tiktokUrl), whatsappUrl: https_(b.whatsappUrl),
    accent: /^#[0-9a-f]{6}$/i.test(b.accent) ? b.accent : '',
    defaultTheme: b.defaultTheme === 'light' ? 'light' : 'dark',
    radius: num(b.radius, 0, 28, 16), glass: b.glass !== false, reports: b.reports !== false,
    rateDownload: num(b.rateDownload, 1, 120, 20), rateProxy: num(b.rateProxy, 1, 200, 40),
    disabled: list(b.disabled, /^[a-z]{1,20}$/, 40),
    hidden: list(b.hidden, /^(fitur|cara-pakai|platform|playground|toollab|faq)$/, 6),
    faq: (Array.isArray(b.faq) ? b.faq : []).filter(f => f && f.q && f.a).slice(0, 20).map(f => ({ q: text(f.q, 150), a: text(f.a, 600) })),
    links: (Array.isArray(b.links) ? b.links : []).map(l => ({ name: text(l && l.name, 60).trim(), url: https_(l && l.url), description: text(l && l.description, 200), image: cleanImage(l && l.image) }))
      .filter(l => l.name && l.url).slice(0, 30),
    linkTitle: text(b.linkTitle, 40), linkSpeed: num(b.linkSpeed, 2, 20, 6),
    samples: cleanSamples(b.samples),
    updatedAt: Date.now()
  };
}

app.put('/api/config', requireAdmin, async (req, res) => {
  try {
    cfgCache = cleanConfig(req.body);
    cfgTime = Date.now();
    await dbPut('config', cfgCache);
    await audit(req, 'Simpan pengaturan');
    res.json({ ok: true });
  } catch (e) {
    cfgCache = null;
    console.error('PUT /api/config error:', e.message);
    res.status(502).json({ ok: false, error: 'Gagal simpan config' });
  }
});

/* ---------- KUNJUNGAN & LAPORAN (publik) ---------- */
app.post('/api/visit', limit('visit', 6), async (req, res) => {
  await quiet(dbPatch('stats', { [`daily/${today()}/visit`]: plus }));
  res.json({ ok: true });
});

app.post('/api/report', limit('report', 3), async (req, res) => {
  try {
    if ((await getConfig()).reports === false) return res.status(403).json({ ok: false, error: 'Laporan dimatikan' });
    const url = validateUrl((req.body || {}).url).href;
    await dbPost('reports', { ts: Date.now(), url, note: text((req.body || {}).note, 200) });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: 'Laporan gagal dikirim' });
  }
});

/* ---------- ADMIN: DATA ---------- */
const adminRoute = handler => async (req, res) => {
  try { await handler(req, res); }
  catch (e) { console.error(req.url, e.message); res.status(502).json({ ok: false, error: 'Gagal: database tidak merespons' }); }
};
const newest = data => Object.entries(data || {}).map(([key, v]) => ({ key, ...v })).sort((a, b) => b.ts - a.ts);

app.get('/api/admin/stats', requireAdmin, adminRoute(async (req, res) => {
  const s = (await dbGet('stats')) || {};
  res.json({ ok: true, today: today(), daily: s.daily || {}, platform: s.platform || {} });
}));
app.delete('/api/admin/stats', requireAdmin, adminRoute(async (req, res) => {
  await dbDelete('stats');
  await audit(req, 'Reset statistik');
  res.json({ ok: true });
}));

const LOGS = { errors: 'logs/errors', audit: 'logs/audit', reports: 'reports' };
app.get('/api/admin/logs/:kind', requireAdmin, adminRoute(async (req, res) => {
  const path = LOGS[req.params.kind];
  if (!path) return res.status(404).json({ ok: false, error: 'Not found' });
  res.json({ ok: true, items: newest(await dbLast(path, 100)) });
}));
/* audit sengaja tidak bisa dihapus dari panel */
app.delete('/api/admin/logs/:kind/:key?', requireAdmin, adminRoute(async (req, res) => {
  const { kind, key } = req.params;
  if (!['errors', 'reports'].includes(kind) || (key && !/^[\w-]+$/.test(key))) return res.status(400).json({ ok: false, error: 'Tidak bisa dihapus' });
  await dbDelete(LOGS[kind] + (key ? '/' + key : ''));
  await audit(req, 'Hapus ' + kind);
  res.json({ ok: true });
}));

app.get('/api/admin/system', requireAdmin, async (req, res) => {
  const t = Date.now();
  let db = false;
  try { await dbGet('config/updatedAt'); db = true; } catch {}
  res.json({
    ok: true, db, dbMs: Date.now() - t,
    jerexd: !!JEREXD_KEY, apify: !!APIFY_TOKEN, serviceAccount: !!process.env.FIREBASE_SERVICE_ACCOUNT,
    node: process.version, region: process.env.VERCEL_REGION || '-', uptime: Math.round(process.uptime())
  });
});

app.post('/api/admin/test', requireAdmin, async (req, res) => {
  const t = Date.now();
  try {
    const url = validateUrl((req.body || {}).url).href;
    const platform = detectPlatform(url);
    const out = normalize(await callJerexd(ENDPOINTS[platform] || ENDPOINTS.aio, url, platform), platform, url);
    res.json({ ok: true, passed: !!out.ok, platform, ms: Date.now() - t, formats: (out.formats || []).length, message: out.error || '' });
  } catch (e) {
    res.json({ ok: true, passed: false, ms: Date.now() - t, message: e.message });
  }
});

/* ---------- THUMBNAIL IKLAN ---------- */
app.post('/api/images', requireAdmin, adminRoute(async (req, res) => {
  const data = (req.body || {}).data;
  if (!validImage(data)) return res.status(400).json({ ok: false, error: 'Gambar tidak valid atau terlalu besar' });
  const id = crypto.randomBytes(8).toString('hex');
  await dbPut('linkImages/' + id, data);
  await audit(req, 'Upload thumbnail');
  res.json({ ok: true, url: '/api/img/' + id });
}));
app.get('/api/img/:id', async (req, res) => {
  try {
    const data = IMG_ID.test(req.params.id) ? await dbGet('linkImages/' + req.params.id) : null;
    if (!validImage(data)) return res.status(404).json({ ok: false, error: 'Not found' });
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.end(Buffer.from(data.match(IMG_DATA)[1], 'base64'));
  } catch { res.status(502).json({ ok: false, error: 'Gagal ambil gambar' }); }
});

/* ---------- ADMIN: BACKUP (API key sengaja tidak ikut) ---------- */
app.get('/api/admin/backup', requireAdmin, adminRoute(async (req, res) => {
  const [config, tools, trash, images] = await Promise.all(['config', 'tools', 'trash', 'linkImages'].map(dbGet));
  await audit(req, 'Unduh backup');
  res.json({ ok: true, backup: { version: 1, ts: Date.now(), config: config || {}, tools: tools || {}, trash: trash || {}, images: images || {} } });
}));
app.post('/api/admin/restore', requireAdmin, adminRoute(async (req, res) => {
  let b = req.body || {};
  if (b.version !== 1) return res.status(400).json({ ok: false, error: 'File backup tidak dikenali' });
  /* format backup lama: tools berupa daftar, config hanya sebagian */
  if (b.app === 'ndratik' && Array.isArray(b.tools)) {
    const current = (await dbGet('config')) || {};
    b = { tools: Object.fromEntries(b.tools.map(t => [t.id, t])), config: b.config && { ...current, ...b.config } };
  }
  let count = 0;
  for (const [id, t] of Object.entries(b.tools || {})) {
    if (!validId(id) || !t || !/<html|<body/i.test(t.html)) continue;
    await dbPut('tools/' + id, { ...toolMeta(t), id, html: String(t.html), ts: Number(t.ts) || Date.now(), size: Buffer.byteLength(String(t.html)) });
    count++;
  }
  for (const [id, data] of Object.entries(b.images || {})) {
    if (IMG_ID.test(id) && validImage(data)) await dbPut('linkImages/' + id, data);
  }
  if (b.config) { cfgCache = cleanConfig(b.config); cfgTime = Date.now(); await dbPut('config', cfgCache); }
  await audit(req, 'Restore backup, ' + count + ' tool');
  res.json({ ok: true, count });
}));

/* ---------- API KEYS ---------- */
app.get('/api/apikeys', requireAdmin, async (req, res) => {
  try { const keys = await dbGet('apiKeys'); res.json({ ok: true, keys: keys || {} }); }
  catch { res.status(502).json({ ok: false, error: 'Gagal ambil keys' }); }
});

app.put('/api/apikeys/:platform', requireAdmin, async (req, res) => {
  try {
    const p = String(req.params.platform || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(p)) return res.status(400).json({ ok: false, error: 'Platform invalid' });
    const key = String((req.body && req.body.key) || '').trim();
    if (!key) return res.status(400).json({ ok: false, error: 'Key kosong' });
    await dbPut('apiKeys/' + p, key);
    cachedKeys = null; cacheTime = 0;
    await audit(req, 'Ganti API key ' + p);
    res.json({ ok: true });
  } catch { res.status(502).json({ ok: false, error: 'Gagal simpan key' }); }
});

/* ---------- PLATFORMS ---------- */
app.get('/api/platforms', (req, res) => {
  res.json({ ok: true, platforms: Object.keys(ENDPOINTS), count: Object.keys(ENDPOINTS).length });
});

/* ---------- DOWNLOAD (resolve URL) ---------- */
app.post('/api/download/:platform', limit('dl', async () => (await getConfig()).rateDownload || 20), async (req, res) => {
  try {
    const platform = (req.params.platform || 'aio').toLowerCase();
    const { url, audio } = req.body || {};
    validateUrl(url);

    let detected, endpoint;
    if (platform === 'aio' || platform === 'generic') {
      detected = detectPlatform(url);
      endpoint = ENDPOINTS[detected] || ENDPOINTS.aio;
    } else if (ENDPOINTS[platform]) {
      detected = platform;
      endpoint = ENDPOINTS[platform];
    } else {
      /* platform tanpa endpoint khusus (reddit, threads, dll) pakai AIO */
      detected = platform;
      endpoint = ENDPOINTS.aio;
    }

    const cfg = await getConfig();
    if (cfg.maintenance) return res.status(503).json({ ok: false, error: cfg.maintenanceMessage || 'Sedang maintenance' });
    const off = cfg.disabled || [];
    if (off.includes(detected) || off.includes(detectPlatform(url))) {
      return res.status(503).json({ ok: false, error: 'Platform ini sedang dinonaktifkan' });
    }

    /* tombol "Audio saja": hanya untuk link YouTube */
    const audioOnly = !!audio && detectPlatform(url) === 'youtube';
    if (audioOnly) endpoint = ENDPOINTS.ytmp3;

    const { log, ...result } = await resolveMedia({ endpoint, url, detected, audioOnly });
    await countDownload(detected, result.ok, log);
    if (!result.ok) return res.status(502).json(result);
    res.json(result);
  } catch (e) {
    if (/URL|Host|Protocol/.test(e.message)) return res.status(400).json({ ok: false, error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ---------- PROXY DOWNLOAD ---------- */
app.get('/api/proxy', limit('px', async () => (await getConfig()).rateProxy || 40), async (req, res) => {
  try {
    /* tolak hotlink dari situs lain (tidak menghalangi script/bot) */
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ ok: false, error: 'Akses ditolak' });
    const target = req.query.url;
    const filename = String(req.query.filename || 'ndratik-file').replace(/[^\w.\-]/g, '_');
    validateUrl(target);

    const upstream = await httpClient.get(target, {
      responseType: 'stream',
      timeout: 28000,
      maxContentLength: 500 * 1024 * 1024,
      maxBodyLength: 500 * 1024 * 1024,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://www.tiktok.com/',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      validateStatus: () => true,
      httpAgent: safeHttpAgent,
      httpsAgent: safeHttpsAgent,
      proxy: false,
      /* redirect ke alamat internal juga ditolak */
      beforeRedirect: o => validateUrl(o.href)
    });

    if (upstream.status >= 400) {
      return res.status(upstream.status).json({ ok: false, error: 'Upstream HTTP ' + upstream.status });
    }

    const ctype = String(upstream.headers['content-type'] || '').toLowerCase();
    if (!/^(video\/|audio\/|image\/(?!svg)|(application|binary)\/(octet-stream|zip|java-archive|vnd\.apple\.mpegurl|x-mpegurl))/.test(ctype)) {
      upstream.data.destroy();
      return res.status(415).json({ ok: false, error: 'Bukan file media' });
    }

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (upstream.headers['content-type']) res.setHeader('Content-Type', upstream.headers['content-type']);
    if (upstream.headers['content-length']) res.setHeader('Content-Length', upstream.headers['content-length']);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');

    upstream.data.pipe(res);
  } catch (e) {
    console.error('Proxy error:', e.message);
    if (!res.headersSent) res.status(502).json({ ok: false, error: 'Proxy gagal: ' + e.message });
  }
});

/* alias lama */
app.post('/download/:platform', (req, res) => {
  req.url = `/api/download/${req.params.platform}`;
  res.redirect(307, req.url);
});

app.use((req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

module.exports = app;
