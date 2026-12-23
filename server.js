/* ============================================================
   NDRATIK ALL-IN-ONE SERVER v5.3
   - Downloader (Jerexd + Apify fallback)
   - Tools dari Realtime DB (sync dengan admin panel)
   - API Keys dari DB (diubah dari admin panel)
   - Config dari DB
   ============================================================ */
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const JEREXD_BASE  = process.env.JEREXD_BASE || 'https://api.jerexd.my.id/api/downloader';
const JEREXD_KEY   = process.env.JEREXD_APIKEY || '3-lWYAgYwZPre_Jd';
const APIFY_TOKEN  = process.env.APIFY_TOKEN || '';
const APIFY_ACTOR  = process.env.APIFY_ACTOR || 'easyapi~all-in-one-media-downloader';
const FIREBASE_DB  = process.env.FIREBASE_DB_URL || 'https://ndraapp-71d53-default-rtdb.firebaseio.com';

app.set('trust proxy', 1);
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(',') || '*', maxAge: 86400 }));
app.use(express.json({ limit: '200kb' }));

/* ---------- RATE LIMIT ---------- */
const dlLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { ok: false, error: 'Terlalu banyak request, coba lagi nanti' },
  standardHeaders: true,
  legacyHeaders: false
});

/* ---------- AXIOS CLIENT ---------- */
const httpClient = axios.create({ timeout: 25000 });
httpClient.interceptors.response.use(r => r, e => {
  if (e.code === 'ECONNABORTED') e.message = 'Request timeout';
  return Promise.reject(e);
});

/* ============================================================
   REALTIME DB HELPERS
   ============================================================ */
async function dbGet(pathStr) {
  const res = await httpClient.get(`${FIREBASE_DB}/${pathStr}.json`, { timeout: 15000 });
  return res.data;
}
async function dbPut(pathStr, data) {
  const res = await httpClient.put(`${FIREBASE_DB}/${pathStr}.json`, data, { timeout: 15000 });
  return res.data;
}
async function dbDelete(pathStr) {
  const res = await httpClient.delete(`${FIREBASE_DB}/${pathStr}.json`, { timeout: 15000 });
  return res.data;
}

/* ============================================================
   API KEY CACHE — baca dari DB tiap 60 detik
   ============================================================ */
let cachedKeys = null;
let cacheTime = 0;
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

/* ---------- URL GUARD (SSRF) ---------- */
const BLOCKED_HOSTS = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?)/i;
function validateUrl(url) {
  if (!url || typeof url !== 'string') throw new Error('URL wajib diisi');
  if (url.length > 2048) throw new Error('URL terlalu panjang');
  let u;
  try { u = new URL(url); } catch { throw new Error('URL tidak valid'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Protocol tidak didukung');
  if (BLOCKED_HOSTS.test(u.hostname)) throw new Error('Host tidak diizinkan');
  if (u.hostname === '') throw new Error('Host tidak valid');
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
  if (IMAGE_EXT.test(u)) return false;
  if (THUMB_KEYS.has((key || '').toLowerCase())) return false;
  if (AUDIO_EXT.test(u) || VIDEO_EXT.test(u)) return true;
  if (/tikcdn|tiktokcdn|byteoversea|googlevideo|cdninstagram|fbcdn|scontent|video|audio|media|download/i.test(u)) return true;
  return false;
}

/* ---------- NORMALIZE ---------- */
function normalize(data, platform, sourceUrl) {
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
  const author = root.author || root.username || root.uploader || root.nickname ||
                 data.author || data.username || data.uploader || '';

  const formats = [];
  const seen = new Set();
  let nodesScanned = 0;
  const MAX_NODES = 5000;

  function addFormat(label, type, url, size) {
    if (!isUrl(url) || seen.has(url)) return;
    seen.add(url);
    formats.push({
      label: label || 'File',
      type: type || 'video/mp4',
      url,
      size: typeof size === 'number' && size > 0 ? size : 0
    });
  }

  function scan(obj, key, depth) {
    if (nodesScanned++ > MAX_NODES) return;
    if (!obj || depth > 8) return;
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
        if (nodesScanned > MAX_NODES) return;
      }
    }
  }

  scan(data, '', 0);

  const finalFormats = formats.slice(0, 30);
  if (!finalFormats.length) return { ok: false, error: 'Tidak ada URL media ditemukan' };

  return { ok: true, title, thumbnail, duration, author, platform, sourceUrl, formats: finalFormats };
}

/* ---------- JEREXD (pakai API key dari DB kalau ada) ---------- */
async function callJerexd(endpoint, url, platform) {
  const key = await getApiKey(platform || 'aio');
  const params = new URLSearchParams({ apikey: key, url });
  const full = `${JEREXD_BASE}/${endpoint}?${params.toString()}`;
  const res = await httpClient.get(full, { validateStatus: () => true });
  if (res.status >= 400) {
    const err = new Error('Jerexd HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  if (typeof res.data !== 'object') throw new Error('Jerexd: non-JSON response');
  return res.data;
}

/* ---------- APIFY ---------- */
async function callApify(url, { maxWaitMs = 45000 } = {}) {
  if (!APIFY_TOKEN) throw new Error('Apify token belum diset');
  const started = Date.now();
  const startRes = await httpClient.post(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs?token=${APIFY_TOKEN}`,
    { url },
    { timeout: 20000 }
  );
  const runId = startRes.data?.data?.id;
  if (!runId) throw new Error('Apify: gagal start run');

  const delays = [1000, 1500, 2000, 2500, 3000, 3000, 4000, 4000, 5000];
  let i = 0;
  while (Date.now() - started < maxWaitMs) {
    await new Promise(r => setTimeout(r, delays[Math.min(i++, delays.length - 1)]));
    const s = await httpClient.get(
      `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}?token=${APIFY_TOKEN}`,
      { timeout: 10000 }
    );
    const status = s.data?.data?.status;
    if (status === 'SUCCEEDED') {
      const items = await httpClient.get(
        `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}/dataset/items?token=${APIFY_TOKEN}`,
        { timeout: 15000 }
      );
      return Array.isArray(items.data) ? items.data[0] || {} : items.data;
    }
    if (['FAILED','ABORTED','TIMED-OUT'].includes(status)) {
      await httpClient.delete(
        `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}?token=${APIFY_TOKEN}`,
        { timeout: 5000 }
      ).catch(() => {});
      throw new Error('Apify run ' + status);
    }
  }
  await httpClient.post(
    `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}/abort?token=${APIFY_TOKEN}`,
    null, { timeout: 5000 }
  ).catch(() => {});
  throw new Error('Apify timeout');
}

/* ---------- PLATFORM DETECT ---------- */
function detectPlatform(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return 'aio'; }
  const h = host;
  if (/(^|\.)tiktok\.com$/.test(h) || h.startsWith('vm.') || h.startsWith('vt.')) return 'tiktok';
  if (/(^|\.)instagram\.com$/.test(h) || h === 'instagr.am') return 'instagram';
  if (/(^|\.)youtube\.com$/.test(h) || h === 'youtu.be') return 'youtube';
  if (/(^|\.)facebook\.com$/.test(h) || h === 'fb.watch' || h === 'fb.com') return 'facebook';
  if (/(^|\.)spotify\.com$/.test(h) || h === 'spoti.fi') return 'spotify';
  if (/(^|\.)(twitter|x)\.com$/.test(h) || h === 't.co') return 'x';
  if (/(^|\.)pinterest\.com$/.test(h) || h === 'pin.it') return 'pinterest';
  if (/(^|\.)douyin\.com$/.test(h)) return 'douyin';
  if (/(^|\.)capcut\.com$/.test(h)) return 'capcut';
  if (/(^|\.)snackvideo\.com$/.test(h)) return 'snackvideo';
  if (/(^|\.)pixiv\.net$/.test(h)) return 'pixiv';
  if (/(^|\.)soundcloud\.com$/.test(h)) return 'soundcloud';
  if (/(^|\.)music\.apple\.com$/.test(h)) return 'applemusic';
  if (/(^|\.)curseforge\.com$/.test(h)) return 'curseforge';
  return 'aio';
}

/* ============================================================
   API: DOWNLOAD
   ============================================================ */
app.post('/download/:platform', dlLimiter, async (req, res) => {
  try {
    const platform = (req.params.platform || 'aio').toLowerCase();
    const { url } = req.body || {};
    validateUrl(url);

    let detected, endpoint;
    if (platform === 'aio' || platform === 'generic') {
      detected = detectPlatform(url);
      endpoint = ENDPOINTS[detected] || ENDPOINTS.aio;
    } else if (ENDPOINTS[platform]) {
      detected = platform;
      endpoint = ENDPOINTS[platform];
    } else {
      return res.status(400).json({ ok: false, error: 'Platform tidak dikenal: ' + platform });
    }

    console.log(`[${platform}] → ${endpoint}`);

    let raw, source = 'jerexd';
    try {
      raw = await callJerexd(endpoint, url, detected);
      if (raw && (raw.status === false || raw.ok === false)) {
        throw new Error(raw.error || raw.message || 'Jerexd error');
      }
    } catch (e) {
      console.warn('Jerexd failed:', e.message);
      source = 'apify';
      try {
        raw = await callApify(url);
      } catch (e2) {
        console.error('Apify failed:', e2.message);
        return res.status(502).json({ ok: false, error: 'Semua sumber gagal', detail: e2.message });
      }
    }

    const normalized = normalize(raw, detected, url);
    normalized.source = source;
    if (!normalized.ok) console.warn('Normalize failed:', normalized.error);
    res.json(normalized);
  } catch (e) {
    if (e.message && /URL|Host|Protocol/.test(e.message)) {
      return res.status(400).json({ ok: false, error: e.message });
    }
    console.error('Handler error:', e.message);
    res.status(500).json({ ok: false, error: 'Internal error' });
  }
});

/* ============================================================
   API: TOOLS (dari Realtime DB)
   ============================================================ */
app.get('/tools', async (req, res) => {
  try {
    const data = await dbGet('tools');
    if (!data) return res.json({ ok: true, tools: [] });
    const tools = Object.entries(data).map(([id, t]) => ({
      id: (t && t.id) || id,
      ts: (t && t.ts) || 0,
      size: (t && t.size) || 0,
      description: (t && t.description) || ''
    })).sort((a, b) => b.ts - a.ts);
    res.json({ ok: true, tools });
  } catch (e) {
    console.warn('/tools error:', e.message);
    res.status(502).json({ ok: false, error: 'Gagal ambil tools' });
  }
});

app.get('/tools/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(id)) {
      return res.status(400).json({ ok: false, error: 'ID tidak valid' });
    }
    const tool = await dbGet('tools/' + id);
    if (!tool) return res.status(404).json({ ok: false, error: 'Tool tidak ditemukan' });
    res.json({ ok: true, ...tool });
  } catch (e) {
    console.warn('/tools/:id error:', e.message);
    res.status(502).json({ ok: false, error: 'Gagal ambil tool' });
  }
});

/* ============================================================
   API: CONFIG
   ============================================================ */
app.get('/config', async (req, res) => {
  try {
    const cfg = await dbGet('config');
    res.json({ ok: true, ...(cfg || {}) });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal ambil config' });
  }
});

/* ============================================================
   API: API KEYS (untuk admin panel)
   ============================================================ */
app.get('/apikeys', async (req, res) => {
  try {
    const keys = await dbGet('apiKeys');
    res.json({ ok: true, keys: keys || {} });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal ambil api keys' });
  }
});

app.put('/apikeys/:platform', async (req, res) => {
  try {
    const p = String(req.params.platform || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(p)) return res.status(400).json({ ok: false, error: 'Platform invalid' });
    const key = String((req.body && req.body.key) || '').trim();
    if (!key) return res.status(400).json({ ok: false, error: 'Key kosong' });
    await dbPut('apiKeys/' + p, key);
    // reset cache supaya langsung kepakai
    cachedKeys = null; cacheTime = 0;
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal simpan api key' });
  }
});

/* ============================================================
   API: STATS (opsional — untuk dashboard admin)
   ============================================================ */
app.get('/stats', async (req, res) => {
  try {
    const [users, downloads, usage, activity] = await Promise.all([
      dbGet('stats/users').catch(() => null),
      dbGet('stats/downloads').catch(() => null),
      dbGet('stats/toolUsage').catch(() => null),
      dbGet('stats/activity').catch(() => null)
    ]);
    res.json({
      ok: true,
      users: users ? Object.keys(users).length : 0,
      downloads: typeof downloads === 'number' ? downloads : (downloads ? Object.keys(downloads).length : 0),
      usage: usage || {},
      activity: activity || {}
    });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal ambil stats' });
  }
});

/* ---------- TEST RAW ---------- */
app.get('/test/:platform', dlLimiter, async (req, res) => {
  try {
    const platform = req.params.platform;
    if (!ENDPOINTS[platform]) {
      return res.status(400).json({ ok: false, error: 'Platform tidak valid', valid: Object.keys(ENDPOINTS) });
    }
    const url = req.query.url;
    validateUrl(url);
    const raw = await callJerexd(ENDPOINTS[platform], url, platform);
    res.json({ ok: true, endpoint: ENDPOINTS[platform], raw });
  } catch (e) {
    const code = /URL|Host|Protocol/.test(e.message) ? 400 : 500;
    res.status(code).json({ ok: false, error: e.message });
  }
});

/* ---------- PLATFORMS ---------- */
app.get('/platforms', (req, res) => {
  res.json({ ok: true, platforms: Object.keys(ENDPOINTS), count: Object.keys(ENDPOINTS).length });
});

/* ---------- HEALTH ---------- */
app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'ndratik',
    version: '5.3',
    uptime: Math.round(process.uptime()),
    ts: Date.now(),
    sources: { jerexd: !!JEREXD_KEY, apify: !!APIFY_TOKEN, db: !!FIREBASE_DB }
  });
});

/* ---------- STATIC ---------- */
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0,
  setHeaders(res, filePath) {
    if (/\.(html)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
}));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

/* ---------- 404 & ERROR ---------- */
app.use((req, res) => res.status(404).json({ ok: false, error: 'Not found' }));
app.use((err, req, res, next) => {
  console.error('Unhandled:', err);
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

/* ---------- GRACEFUL SHUTDOWN ---------- */
const server = app.listen(PORT, () => {
  console.log(`
  ███ NDRATIK v5.3 ███
  ✅ http://localhost:${PORT}
  🔗 Jerexd : ${JEREXD_KEY ? 'OK' : 'MISSING'}
  🔗 Apify  : ${APIFY_TOKEN ? 'OK' : 'MISSING'}
  🗄️  DB     : ${FIREBASE_DB}
  📡 Platforms: ${Object.keys(ENDPOINTS).length}
  🛠️  Tools sync: aktif (Realtime DB)
  `);
});
function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  server.close(() => { console.log('Server closed'); process.exit(0); });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));
