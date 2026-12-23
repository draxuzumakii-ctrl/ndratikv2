/* ============================================================
   NDRATIK ALL-IN-ONE SERVER v5.0
   - Serve frontend (public/)
   - API downloader (Jerexd + Apify fallback)
   - 37 endpoint platform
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

/* ============ NORMALIZE RESPONSE ============ */
function normalize(data, platform, sourceUrl) {
  if (!data) return { ok: false, error: 'Empty response' };
  if (data.ok === false) return { ok: false, error: data.error || data.message || 'API error' };
  if (data.status === false) return { ok: false, error: data.message || 'API error' };

  const d = data.data || data.result || data;

  const title = d.title || d.caption || d.desc || d.description || d.name || 'Media';
  const thumbnail = d.thumbnail || d.thumb || d.cover || d.image || d.poster || d.avatar || '';
  const duration = d.duration || d.duration_seconds || 0;
  const author = d.author || d.username || d.uploader || '';

  let formats = [];
  const pushFormat = (label, type, url, size) => {
    if (!url) return;
    formats.push({ label: label || 'File', type: type || 'video/mp4', url, size: size || 0 });
  };

  if (Array.isArray(d.formats)) {
    d.formats.forEach(f => pushFormat(
      f.label || f.quality || f.resolution || f.type,
      f.type || f.mime || 'video/mp4',
      f.url || f.download_url || f.link,
      f.size || f.filesize
    ));
  }
  if (Array.isArray(d.medias)) {
    d.medias.forEach(m => pushFormat(
      m.quality || m.label || m.type,
      m.type || (m.is_video ? 'video/mp4' : 'image/jpeg'),
      m.url, m.size
    ));
  }
  if (Array.isArray(d.urls)) {
    d.urls.forEach(u => {
      const url = typeof u === 'string' ? u : (u.url || u.link);
      const label = (typeof u === 'object' && (u.quality || u.label)) || 'Download';
      const isAudio = /audio|mp3|m4a/i.test(label) || /\.mp3|\.m4a/i.test(url || '');
      pushFormat(label, isAudio ? 'audio/mpeg' : 'video/mp4', url, typeof u === 'object' ? u.size : 0);
    });
  }
  if (d.video) pushFormat(d.video.quality || 'Video', 'video/mp4', typeof d.video === 'string' ? d.video : d.video.url, d.video.size);
  if (d.audio) pushFormat(d.audio.quality || 'Audio', 'audio/mpeg', typeof d.audio === 'string' ? d.audio : d.audio.url, d.audio.size);
  if (d.video_url) pushFormat('Video', 'video/mp4', d.video_url, 0);
  if (d.videoUrl) pushFormat('Video', 'video/mp4', d.videoUrl, 0);
  if (d.audio_url) pushFormat('Audio', 'audio/mpeg', d.audio_url, 0);
  if (d.audioUrl) pushFormat('Audio', 'audio/mpeg', d.audioUrl, 0);
  if (d.hd) pushFormat('HD', 'video/mp4', d.hd, 0);
  if (d.sd) pushFormat('SD', 'video/mp4', d.sd, 0);
  if (d.nowm) pushFormat('No Watermark', 'video/mp4', d.nowm, 0);
  if (d.wm) pushFormat('With Watermark', 'video/mp4', d.wm, 0);
  if (d.video_hd) pushFormat('HD', 'video/mp4', d.video_hd, 0);
  if (d.video_sd) pushFormat('SD', 'video/mp4', d.video_sd, 0);
  if (d.no_watermark) pushFormat('No Watermark', 'video/mp4', d.no_watermark, 0);
  if (d.watermark) pushFormat('With Watermark', 'video/mp4', d.watermark, 0);

  // Dedupe by URL
  const seen = new Set();
  formats = formats.filter(f => {
    if (!f.url || seen.has(f.url)) return false;
    seen.add(f.url);
    return true;
  });

  return { ok: true, title, thumbnail, duration, author, platform, sourceUrl, formats };
}

/* ============ CALL JEREXD ============ */
async function callJerexd(endpoint, url) {
  const params = new URLSearchParams({ apikey: JEREXD_KEY, url });
  const full = `${JEREXD_BASE}/${endpoint}?${params.toString()}`;
  const res = await axios.get(full, { timeout: 30000 });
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
    if (['FAILED', 'ABORTED', 'TIMED-OUT'].includes(status)) throw new Error('Apify run ' + status);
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
    res.json(normalized);
  } catch (e) {
    console.error('Handler error:', e);
    res.status(500).json({ ok: false, error: e.message });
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
    version: '5.0',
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
  console.log('  ███ NDRATIK v5.0 ███');
  console.log('  ✅ http://localhost:' + PORT);
  console.log('  🔗 Jerexd: ' + (JEREXD_KEY ? 'OK' : 'MISSING'));
  console.log('  🔗 Apify: ' + (APIFY_TOKEN ? 'OK' : 'MISSING'));
  console.log('  📡 Platforms: ' + Object.keys(ENDPOINTS).length);
  console.log('');
});
