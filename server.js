/* ============================================================
   NDRATIK ALL-IN-ONE SERVER v5.2
   - Frontend + API + Proxy download
   - Jerexd (37 endpoint) + Apify fallback
   ============================================================ */
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const JEREXD_BASE = process.env.JEREXD_BASE || 'https://api.jerexd.my.id/api/downloader';
const JEREXD_KEY  = process.env.JEREXD_APIKEY || '';
const APIFY_TOKEN = process.env.APIFY_TOKEN || '';
const APIFY_ACTOR = process.env.APIFY_ACTOR || 'easyapi~all-in-one-media-downloader';

app.use(cors());
app.use(express.json({ limit: '2mb' }));

/* ============ ENDPOINT MAP ============ */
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

/* ============ HELPERS ============ */
const AUDIO_EXT = /\.(mp3|m4a|wav|opus|aac|ogg)(\?|$|#)/i;
const VIDEO_EXT = /\.(mp4|mov|webm|mkv|flv|m3u8)(\?|$|#)/i;
const IMAGE_EXT = /\.(jpg|jpeg|png|webp|gif|bmp)(\?|$|#)/i;
const THUMB_KEYS = new Set(['thumbnail','thumb','thumbs','cover','image','poster','avatar','profile','pfp','preview','pic','picture']);

function isUrl(s) { return typeof s === 'string' && /^https?:\/\//i.test(s); }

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

/* ============ NORMALIZE (RECURSIVE) ============ */
function normalize(data, platform, sourceUrl) {
  if (!data) return { ok: false, error: 'Empty response' };
  if (data.ok === false) return { ok: false, error: data.error || data.message || 'API error' };
  if (data.status === false) return { ok: false, error: data.error || data.message || 'API error' };
  if (data.statusCode && data.statusCode >= 400) return { ok: false, error: data.error || data.message || 'HTTP ' + data.statusCode };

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

  function addFormat(label, type, url, size) {
    if (!isUrl(url) || seen.has(url)) return;
    seen.add(url);
    formats.push({
      label: label || 'File',
      type: type || 'video/mp4',
      url,
      size: typeof size === 'number' ? size : 0
    });
  }

  function scan(obj, key, depth) {
    if (!obj || depth > 8) return;
    if (typeof obj === 'string') {
      if (!isUrl(obj)) return;
      if (!isMediaUrl(obj, key)) return;
      const lbl = pickLabelFromKey(key) || 'File';
      const typ = detectType(obj, lbl, key);
      addFormat(lbl, typ, obj, 0);
      return;
    }
    if (Array.isArray(obj)) {
      obj.forEach(item => scan(item, key, depth + 1));
      return;
    }
    if (typeof obj === 'object') {
      if (obj.url && typeof obj.url === 'string' && isUrl(obj.url)) {
        const lbl = obj.label || obj.quality || obj.resolution || obj.format || obj.type || pickLabelFromKey(key) || 'File';
        const typ = obj.type || obj.mime || detectType(obj.url, lbl, key);
        addFormat(lbl, typ, obj.url, obj.size || obj.filesize || 0);
      }
      if (obj.link && typeof obj.link === 'string' && isUrl(obj.link) && !obj.url) {
        const lbl = obj.label || obj.quality || obj.resolution || pickLabelFromKey(key) || 'File';
        addFormat(lbl, detectType(obj.link, lbl, key), obj.link, obj.size || 0);
      }
      if (obj.download_url && isUrl(obj.download_url)) {
        const lbl = obj.label || obj.quality || pickLabelFromKey(key) || 'File';
        addFormat(lbl, detectType(obj.download_url, lbl, key), obj.download_url, obj.size || 0);
      }
      Object.keys(obj).forEach(k => {
        if (THUMB_KEYS.has(k.toLowerCase())) return;
        scan(obj[k], k, depth + 1);
      });
    }
  }

  scan(root, '', 0);
  if (root !== data) scan(data, '', 0);

  const finalFormats = formats.slice(0, 30);
  if (!finalFormats.length) return { ok: false, error: 'Tidak ada URL media ditemukan' };

  return { ok: true, title, thumbnail, duration, author, platform, sourceUrl, formats: finalFormats };
}

/* ============ CALL JEREXD ============ */
async function callJerexd(endpoint, url) {
  const params = new URLSearchParams({ apikey: JEREXD_KEY, url });
  const full = `${JEREXD_BASE}/${endpoint}?${params.toString()}`;
  const res = await axios.get(full, { timeout: 30000, validateStatus: () => true });
  return res.data;
}

/* ============ CALL APIFY ============ */
async function callApify(url) {
  const startUrl = `https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs?token=${APIFY_TOKEN}`;
  const startRes = await axios.post(startUrl, { url }, { timeout: 30000 });
  const runId = startRes.data?.data?.id;
  if (!runId) throw new Error('Apify: failed to start run');

  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const s = await axios.get(`https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}?token=${APIFY_TOKEN}`);
    const status = s.data?.data?.status;
    if (status === 'SUCCEEDED') {
      const items = await axios.get(`https://api.apify.com/v2/acts/${APIFY_ACTOR}/runs/${runId}/dataset/items?token=${APIFY_TOKEN}`);
      return items.data;
    }
    if (['FAILED','ABORTED','TIMED-OUT'].includes(status)) throw new Error('Apify run ' + status);
  }
  throw new Error('Apify timeout');
}

/* ============ DETECT PLATFORM ============ */
function detectPlatform(url) {
  const u = url.toLowerCase();
  if (/tiktok\.com|vm\.tiktok|vt\.tiktok/.test(u)) return 'tiktok';
  if (/instagram\.com|instagr\.am/.test(u)) return 'instagram';
  if (/youtube\.com|youtu\.be/.test(u)) return 'youtube';
  if (/facebook\.com|fb\.watch|fb\.com/.test(u)) return 'facebook';
  if (/spotify\.com|spoti\.fi/.test(u)) return 'spotify';
  if (/twitter\.com|x\.com|t\.co/.test(u)) return 'x';
  if (/pinterest\.com|pin\.it/.test(u)) return 'pinterest';
  if (/douyin\.com/.test(u)) return 'douyin';
  if (/capcut\.com/.test(u)) return 'capcut';
  if (/snackvideo\.com/.test(u)) return 'snackvideo';
  if (/pixiv\.net/.test(u)) return 'pixiv';
  if (/soundcloud\.com/.test(u)) return 'soundcloud';
  if (/music\.apple\.com/.test(u)) return 'applemusic';
  if (/curseforge\.com/.test(u)) return 'curseforge';
  return 'aio';
}

/* ============ API: DOWNLOAD ============ */
app.post('/download/:platform', async (req, res) => {
  try {
    const platform = (req.params.platform || 'aio').toLowerCase();
    const { url } = req.body || {};
    if (!url) return res.status(400).json({ ok: false, error: 'URL wajib diisi' });
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ ok: false, error: 'URL tidak valid' });

    let detected = platform;
    let endpoint;
    if (platform === 'aio' || platform === 'generic') {
      detected = detectPlatform(url);
      endpoint = ENDPOINTS[detected] || ENDPOINTS.aio;
    } else {
      endpoint = ENDPOINTS[platform] || ENDPOINTS.aio;
    }

    console.log(`[${platform}] → ${endpoint} | ${url}`);

    let raw;
    try {
      raw = await callJerexd(endpoint, url);
      if (raw && raw.status === false) throw new Error(raw.error || raw.message || 'Jerexd error');
    } catch (e) {
      console.warn('Jerexd failed:', e.message, '→ Apify');
      try {
        raw = await callApify(url);
        if (Array.isArray(raw) && raw.length) raw = raw[0];
      } catch (e2) {
        console.error('Apify failed:', e2.message);
        return res.status(502).json({ ok: false, error: 'Semua sumber gagal: ' + e2.message });
      }
    }

    const normalized = normalize(raw, detected, url);
    if (!normalized.ok) {
      console.warn('Normalize failed:', normalized.error, '| RAW:', JSON.stringify(raw).slice(0, 500));
    }
    res.json(normalized);
  } catch (e) {
    console.error('Handler error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============ PROXY DOWNLOAD ============ */
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    let filename = req.query.filename || 'ndratik';
    if (!target || !/^https?:\/\//i.test(target)) {
      return res.status(400).json({ ok: false, error: 'Query ?url= wajib' });
    }

    const upstream = await axios({
      method: 'GET',
      url: target,
      responseType: 'stream',
      timeout: 120000,
      maxRedirects: 5,
      validateStatus: () => true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        'Referer': 'https://www.tiktok.com/',
        'Accept': '*/*'
      }
    });

    if (upstream.status >= 400) {
      return res.status(upstream.status).json({ ok: false, error: 'Upstream HTTP ' + upstream.status });
    }

    const ct = upstream.headers['content-type'] || '';
    if (!/\.[a-z0-9]{2,5}$/i.test(filename)) {
      if (/video\/mp4/.test(ct)) filename += '.mp4';
      else if (/audio\/mpeg|audio\/mp3/.test(ct)) filename += '.mp3';
      else if (/audio\/m4a/.test(ct)) filename += '.m4a';
      else if (/image\/jpeg/.test(ct)) filename += '.jpg';
      else if (/image\/png/.test(ct)) filename += '.png';
      else filename += '.bin';
    }

    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
    if (ct) res.setHeader('Content-Type', ct);
    if (upstream.headers['content-length']) res.setHeader('Content-Length', upstream.headers['content-length']);
    res.setHeader('Cache-Control', 'no-store');

    upstream.data.pipe(res);
    upstream.data.on('error', (err) => {
      console.error('Stream error:', err.message);
      if (!res.headersSent) res.status(500).json({ ok: false, error: 'Stream error' });
      else res.end();
    });
  } catch (e) {
    console.error('Proxy error:', e.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============ API: TEST RAW ============ */
app.get('/test/:platform', async (req, res) => {
  try {
    const platform = req.params.platform;
    const url = req.query.url;
    if (!url) return res.status(400).json({ ok: false, error: 'Query ?url= wajib' });
    const endpoint = ENDPOINTS[platform] || platform;
    const raw = await callJerexd(endpoint, url);
    res.json({ ok: true, endpoint, raw });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============ API: PLATFORMS ============ */
app.get('/platforms', (req, res) => {
  res.json({ ok: true, platforms: Object.keys(ENDPOINTS), count: Object.keys(ENDPOINTS).length });
});

/* ============ API: HEALTH ============ */
app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'ndratik',
    version: '5.2',
    ts: Date.now(),
    sources: { jerexd: !!JEREXD_KEY, apify: !!APIFY_TOKEN }
  });
});

/* ============ SERVE FRONTEND ============ */
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log('');
  console.log('  ███ NDRATIK v5.2 ███');
  console.log('  ✅ http://localhost:' + PORT);
  console.log('  🔗 Jerexd: ' + (JEREXD_KEY ? 'OK' : 'MISSING'));
  console.log('  🔗 Apify: ' + (APIFY_TOKEN ? 'OK' : 'MISSING'));
  console.log('  📡 Platforms: ' + Object.keys(ENDPOINTS).length);
  console.log('');
});
