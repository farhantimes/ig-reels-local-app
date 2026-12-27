import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { launchIncognitoChrome } from './cdp.mjs';
import { normalizeUsername } from './selector.mjs';
import { buildZipBuffer } from './zip.mjs';
import { extractSingleVideoUrl } from './extractor.mjs';
import { computeMetrics } from './analytics.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8765);
const INDEX_HTML = readFileSync(join(__dir, 'index.html'), 'utf8');
const LIBRARY_PATH = join(__dir, 'library.json');

let browser = null;

async function getBrowser() {
  if (!browser) browser = await launchIncognitoChrome();
  return browser;
}

process.on('SIGINT', () => {
  if (browser) browser.close();
  process.exit(0);
});

function loadLibrary() {
  if (!existsSync(LIBRARY_PATH)) {
    return { collections: ['Favorites', 'Viral Hooks', 'Editing Ideas'], saved: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(LIBRARY_PATH, 'utf8'));
    return {
      collections: Array.isArray(parsed.collections) && parsed.collections.length
        ? parsed.collections
        : ['Favorites', 'Viral Hooks', 'Editing Ideas'],
      saved: parsed.saved && typeof parsed.saved === 'object' ? parsed.saved : {}
    };
  } catch {
    return { collections: ['Favorites', 'Viral Hooks', 'Editing Ideas'], saved: {} };
  }
}

function saveLibrary(lib) {
  writeFileSync(LIBRARY_PATH, JSON.stringify(lib, null, 2));
}

async function scanProfileReels(username, limit = 24) {
  const b = await getBrowser();
  const profileUrl = `https://www.instagram.com/${encodeURIComponent(username)}/reels/`;
  await b.goto(profileUrl, 4000);

  const domScript = `(() => {
    const dialog = document.querySelector('div[role="dialog"]');
    let sawDialog = false;
    if (dialog) {
      sawDialog = true;
      const closeBtn = dialog.querySelector('[aria-label="Close"], svg[aria-label="Close"]')?.closest('button, [role="button"]');
      if (closeBtn) closeBtn.click();
    }
    if (getComputedStyle(document.body).overflow === 'hidden') {
      document.body.style.overflow = 'auto';
      document.documentElement.style.overflow = 'auto';
    }

    const out = [];
    const seen = new Set();
    document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\\/(?:([^/]+)\\/)?reels?\\/([A-Za-z0-9_-]{5,})/);
      if (!m || seen.has(m[2])) return;
      seen.add(m[2]);
      const img = a.querySelector('img');
      let thumb = img?.currentSrc || img?.src || '';
      if (!thumb) {
        for (const d of a.querySelectorAll('div')) {
          const bg = getComputedStyle(d).backgroundImage;
          const bm = bg && bg.match(/url\\(["']?(https?:\\/\\/[^"')]+)["']?\\)/);
          if (bm) { thumb = bm[1]; break; }
        }
      }
      const views = (a.innerText || '').replace(/\\s+/g, ' ').trim();
      out.push({ code: m[2], thumb, views });
    });
    return { out, sawDialog };
  })()`;

  const scrollScript = `(() => {
    const anchors = document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]');
    const last = anchors[anchors.length - 1];
    if (last) last.scrollIntoView({ behavior: 'instant', block: 'end' });
    window.scrollTo(0, document.body.scrollHeight);
    window.scrollBy(0, window.innerHeight * 1.5);
  })()`;

  const allByCode = new Map();
  let hitLoginWall = false;

  const mergeBatch = (batch) => {
    for (const item of batch || []) {
      const prev = allByCode.get(item.code);
      if (!prev) {
        allByCode.set(item.code, item);
      } else {
        if (!prev.thumb && item.thumb) prev.thumb = item.thumb;
        if (!prev.views && item.views) prev.views = item.views;
      }
    }
  };

  let snap = (await b.evalJs(domScript)) || { out: [], sawDialog: false };
  mergeBatch(snap.out);
  let idle = 0;

  while (allByCode.size < limit && idle < 8) {
    const before = allByCode.size;
    await b.evalJs(scrollScript);
    await new Promise((r) => setTimeout(r, 2000));
    snap = (await b.evalJs(domScript)) || { out: [], sawDialog: false };
    mergeBatch(snap.out);

    for (const [code, r] of b.videoMap.entries()) {
      if (!allByCode.has(code) && (!r.username || r.username.toLowerCase() === username.toLowerCase())) {
        allByCode.set(code, { code, thumb: r.thumb || '', views: '' });
      }
    }

    if (allByCode.size > before) {
      idle = 0;
    } else {
      idle++;
      if (snap.sawDialog) hitLoginWall = true;
    }
  }

  const rawReels = [...allByCode.values()].slice(0, limit).map((item, idx) => {
    const captured = b.videoMap.get(item.code);
    return {
      index: idx + 1,
      code: item.code,
      username,
      thumb: item.thumb || captured?.thumb || '',
      views: item.views || '',
      url: captured?.url || null,
      width: captured?.width || 0,
      height: captured?.height || 0
    };
  });

  const metrics = computeMetrics(rawReels);
  return {
    reels: metrics.reels,
    stats: {
      count: metrics.reels.length,
      avgViews: metrics.avgViews,
      medianViews: metrics.medianViews,
      topMultiplier: metrics.topMultiplier
    },
    hitLoginWall: hitLoginWall && rawReels.length < limit
  };
}

async function resolveReelMp4(code, forceRefresh = false) {
  const b = await getBrowser();
  if (forceRefresh) b.videoMap.delete(code);
  if (b.videoMap.has(code)) return b.videoMap.get(code).url;

  await b.goto(`https://www.instagram.com/reel/${encodeURIComponent(code)}/`, 3500);
  if (b.videoMap.has(code)) return b.videoMap.get(code).url;

  const domUrl = await b.evalJs(`(() => {
    const v = document.querySelector('video[src^="http"]');
    if (v?.src) return v.src;
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (s.textContent && (s.textContent.includes('video_versions') || s.textContent.includes('video_url'))) {
        return s.textContent;
      }
    }
    return null;
  })()`);

  if (typeof domUrl === 'string') {
    const resolved = domUrl.startsWith('http') ? domUrl : extractSingleVideoUrl(domUrl);
    if (resolved) {
      b.videoMap.set(code, { ...(b.videoMap.get(code) || {}), url: resolved });
      return resolved;
    }
  }

  await new Promise((r) => setTimeout(r, 1500));
  return b.videoMap.get(code)?.url || null;
}

async function fetchReelWithRefresh(code, directUrl, headers = {}, forceRefresh = false) {
  const cached = !forceRefresh && code ? browser?.videoMap?.get(code)?.url : null;
  let mp4Url = cached
    || (!forceRefresh && directUrl && directUrl.startsWith('https://') ? directUrl : null)
    || (code ? await resolveReelMp4(code, forceRefresh) : null);
  if (!mp4Url) return { upstream: null, url: null };

  let upstream = await fetch(mp4Url, { headers });
  if (!upstream.ok && code && !forceRefresh && (upstream.status === 403 || upstream.status === 404 || upstream.status === 410)) {
    const freshUrl = await resolveReelMp4(code, true);
    if (freshUrl && freshUrl !== mp4Url) {
      mp4Url = freshUrl;
      upstream = await fetch(mp4Url, { headers });
    }
  }
  return { upstream, url: mp4Url };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = createServer(async (req, res) => {
  try {
    const [pathname, queryStr = ''] = (req.url || '/').split('?');
    const searchParams = new URLSearchParams(queryStr);

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(INDEX_HTML);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/thumb') {
      const target = searchParams.get('url');
      if (!target || !target.startsWith('https://')) {
        res.writeHead(400);
        res.end();
        return;
      }
      const upstream = await fetch(target);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') || 'image/jpeg',
        'cache-control': 'public, max-age=3600'
      });
      res.end(buf);
      return;
    }

    // Stream MP4 with Range support so the inline player can seek smoothly without buffering the whole file first.
    if (req.method === 'GET' && pathname === '/api/video') {
      const code = searchParams.get('code');
      const direct = searchParams.get('url');
      const refresh = searchParams.get('refresh') === '1';
      if (!code && !direct) {
        res.writeHead(400);
        res.end('Missing code');
        return;
      }
      const headers = {};
      if (req.headers.range) headers.range = req.headers.range;
      const { upstream } = await fetchReelWithRefresh(code, direct, headers, refresh);
      if (!upstream) {
        res.writeHead(404);
        res.end('Could not resolve video URL');
        return;
      }
      const outHeaders = {
        'content-type': upstream.headers.get('content-type') || 'video/mp4',
        'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes'
      };
      if (upstream.headers.get('content-length')) outHeaders['content-length'] = upstream.headers.get('content-length');
      if (upstream.headers.get('content-range')) outHeaders['content-range'] = upstream.headers.get('content-range');

      res.writeHead(upstream.status, outHeaders);
      if (upstream.body) {
        Readable.fromWeb(upstream.body).pipe(res);
      } else {
        res.end();
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/library') {
      sendJson(res, 200, loadLibrary());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/library') {
      const body = await readBody(req);
      const lib = loadLibrary();
      if (body.action === 'addCollection' && body.name) {
        const name = String(body.name).trim();
        if (name && !lib.collections.includes(name)) lib.collections.push(name);
      } else if (body.action === 'toggleSave' && body.reel?.code) {
        const code = body.reel.code;
        if (lib.saved[code] && !body.forceKeep) {
          delete lib.saved[code];
        } else {
          lib.saved[code] = {
            ...body.reel,
            collection: body.collection || lib.saved[code]?.collection || lib.collections[0],
            notes: lib.saved[code]?.notes || [],
            savedAt: lib.saved[code]?.savedAt || new Date().toISOString()
          };
        }
      } else if (body.action === 'setCollection' && body.code && lib.saved[body.code]) {
        lib.saved[body.code].collection = body.collection;
      } else if (body.action === 'addNote' && body.reel?.code && body.text) {
        const code = body.reel.code;
        if (!lib.saved[code]) {
          lib.saved[code] = {
            ...body.reel,
            collection: body.collection || lib.collections[0],
            notes: [],
            savedAt: new Date().toISOString()
          };
        }
        lib.saved[code].notes.push({
          time: Number(body.time) || 0,
          text: String(body.text).trim(),
          createdAt: new Date().toISOString()
        });
      }
      saveLibrary(lib);
      sendJson(res, 200, lib);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/scan') {
      const { input, limit } = await readBody(req);
      const username = normalizeUsername(input);
      const maxCount = Math.min(Math.max(Number(limit) || 24, 1), 500);
      const { reels, stats, hitLoginWall } = await scanProfileReels(username, maxCount);
      sendJson(res, 200, { username, reels, stats, hitLoginWall });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/download') {
      const { username, items, mode } = await readBody(req);
      if (!Array.isArray(items) || !items.length) {
        sendJson(res, 400, { error: 'No reels selected.' });
        return;
      }

      const safeUser = String(username || 'instagram').replace(/[^a-zA-Z0-9._-]/g, '_');
      const outDir = join(homedir(), 'Downloads', 'IG-Reels', safeUser);
      mkdirSync(outDir, { recursive: true });

      const downloaded = [];
      const failed = [];

      for (const item of items) {
        try {
          const { upstream: mp4Res } = await fetchReelWithRefresh(item.code, item.url);
          if (!mp4Res) {
            failed.push({ index: item.index, code: item.code, reason: 'Could not resolve MP4 URL' });
            continue;
          }
          if (!mp4Res.ok) throw new Error(`HTTP ${mp4Res.status}`);
          const buf = Buffer.from(await mp4Res.arrayBuffer());
          const filename = `${String(item.index || 1).padStart(3, '0')}_${safeUser}_${item.code}.mp4`;
          if (mode === 'single') {
            writeFileSync(join(outDir, filename), buf);
          }
          downloaded.push({ name: filename, data: buf });
        } catch (err) {
          failed.push({ index: item.index, code: item.code, reason: err.message });
        }
      }

      if (!downloaded.length) {
        sendJson(res, 502, { error: 'None of the selected reels could be downloaded.', failed });
        return;
      }

      if (mode === 'zip') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const zipName = `${safeUser}-reels-${stamp}.zip`;
        const zipPath = join(homedir(), 'Downloads', 'IG-Reels', zipName);
        writeFileSync(zipPath, buildZipBuffer(downloaded));
        sendJson(res, 200, { savedTo: zipPath, count: downloaded.length, failed });
        return;
      }

      sendJson(res, 200, { savedTo: outDir, count: downloaded.length, failed });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message || String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`IG Reels Research & Downloader running on 127.0.0.1:${PORT}`);
});
