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
app.use(express.json({ limit: '1mb' }));

const httpClient = axios.create({ timeout: 20000 });

/* ---------- BATAS SPAM ---------- */
/* per IP per menit. Disimpan di memori, jadi hanya berlaku per instance Vercel */
const hits = new Map();
function limit(name, max) {
  return (req, res, next) => {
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
async function dbRequest(method, path, data) {
  const res = await httpClient.request({
    method,
    url: `${FIREBASE_DB}/${path}.json`,
    params: await dbAuth(),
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
async function callJerexd(endpoint, url, platform) {
  const key = await getApiKey(platform || 'aio');
  const params = new URLSearchParams({ apikey: key, url });
  const full = `${JEREXD_BASE}/${endpoint}?${params.toString()}`;
  const res = await httpClient.get(full, { validateStatus: () => true });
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
  return 'aio';
}

/* ============================================================
   ROUTES
   ============================================================ */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true, service: 'ndratik', version: '5.5',
    uptime: Math.round(process.uptime()), ts: Date.now(),
    sources: { jerexd: !!JEREXD_KEY, apify: !!APIFY_TOKEN, db: !!FIREBASE_DB }
  });
});
app.get('/health', (req, res) => res.redirect('/api/health'));

/* ---------- TOOLS ---------- */
app.get('/api/tools', async (req, res) => {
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
    res.status(502).json({ ok: false, error: 'Gagal ambil tools' });
  }
});
app.get('/tools', (req, res) => res.redirect('/api/tools'));

app.get('/api/tools/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(id)) return res.status(400).json({ ok: false, error: 'ID invalid' });
    const tool = await dbGet('tools/' + id);
    if (!tool) return res.status(404).json({ ok: false, error: 'Tool tidak ditemukan' });
    res.json({ ok: true, ...tool });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal ambil tool' });
  }
});
app.get('/tools/:id', (req, res) => res.redirect(`/api/tools/${req.params.id}`));

app.put('/api/tools/:id', requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(id)) return res.status(400).json({ ok: false, error: 'ID invalid' });
    const body = req.body || {};
    if (!body.html || !/<html|<body/i.test(body.html)) {
      return res.status(400).json({ ok: false, error: 'HTML tidak valid' });
    }
    await dbPut('tools/' + id, {
      id,
      html: String(body.html),
      ts: body.ts || Date.now(),
      size: body.size || 0,
      description: String(body.description || '').slice(0, 200)
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('PUT /api/tools error:', e.message);
    res.status(502).json({ ok: false, error: 'Gagal simpan tool' });
  }
});

app.delete('/api/tools/:id', requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(id)) return res.status(400).json({ ok: false, error: 'ID invalid' });
    await dbDelete('tools/' + id);
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Gagal hapus tool' });
  }
});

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
    if (/^https:\/\//i.test(url)) out[k] = { url, title: String(x.title || '').slice(0, 100), meta: String(x.meta || '').slice(0, 60) };
  }
  return out;
}

app.put('/api/config', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    await dbPut('config', {
      bannerText: String(body.bannerText || '').slice(0, 200),
      maintenance: !!body.maintenance,
      appVersion: String(body.appVersion || '').slice(0, 20),
      samples: cleanSamples(body.samples),
      disabled: (Array.isArray(body.disabled) ? body.disabled : []).filter(x => /^[a-z]{1,20}$/.test(x)).slice(0, 40),
      updatedAt: Date.now()
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('PUT /api/config error:', e.message);
    res.status(502).json({ ok: false, error: 'Gagal simpan config' });
  }
});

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
    res.json({ ok: true });
  } catch { res.status(502).json({ ok: false, error: 'Gagal simpan key' }); }
});

/* ---------- PLATFORMS ---------- */
app.get('/api/platforms', (req, res) => {
  res.json({ ok: true, platforms: Object.keys(ENDPOINTS), count: Object.keys(ENDPOINTS).length });
});

/* ---------- DOWNLOAD (resolve URL) ---------- */
app.post('/api/download/:platform', limit('dl', 20), async (req, res) => {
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

    let cfg = null;
    try { cfg = await dbGet('config'); } catch {}
    if (cfg && cfg.maintenance) return res.status(503).json({ ok: false, error: 'Sedang maintenance' });
    const off = (cfg && cfg.disabled) || [];
    if (off.includes(detected) || off.includes(detectPlatform(url))) {
      return res.status(503).json({ ok: false, error: 'Platform ini sedang dinonaktifkan' });
    }

    /* tombol "Audio saja": hanya untuk link YouTube */
    const audioOnly = !!audio && detectPlatform(url) === 'youtube';
    if (audioOnly) endpoint = ENDPOINTS.ytmp3;

    let raw, source = 'jerexd';
    try {
      raw = await callJerexd(endpoint, url, detected);
      if (raw && (raw.status === false || raw.ok === false)) {
        throw new Error(raw.error || raw.message || 'Jerexd error');
      }
    } catch (e) {
      console.warn('Jerexd failed:', e.message);
      if (audioOnly) return res.status(502).json({ ok: false, error: 'Audio gagal diambil, coba lagi nanti' });
      source = 'apify';
      try { raw = await callApify(url); }
      catch (e2) {
        return res.status(502).json({ ok: false, error: 'Semua sumber gagal', detail: e2.message });
      }
    }

    const normalized = normalize(raw, detected, url, audioOnly);
    normalized.source = source;
    res.json(normalized);
  } catch (e) {
    if (/URL|Host|Protocol/.test(e.message)) return res.status(400).json({ ok: false, error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ---------- PROXY DOWNLOAD ---------- */
app.get('/api/proxy', limit('px', 40), async (req, res) => {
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
