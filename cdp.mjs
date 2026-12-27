// Minimal Chrome DevTools Protocol driver using built-in Node WebSocket + local Chrome in Incognito.
import { spawn } from 'node:child_process';
import { get as httpGet } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractReelsFromText } from './extractor.mjs';

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium'
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_PATHS) {
    if (existsSync(p)) return p;
  }
  throw new Error('Google Chrome not found in /Applications. Install Chrome or set CHROME_PATH.');
}

function getJsonLocal(port, path) {
  return new Promise((resolve, reject) => {
    const req = httpGet({ hostname: '127.0.0.1', port, path }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
  });
}

async function waitForDevTools(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await getJsonLocal(port, '/json/list');
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for headless Chrome DevTools.');
}

export async function launchIncognitoChrome() {
  const chromePath = findChrome();
  const port = 9300 + Math.floor(Math.random() * 500);
  const userDataDir = mkdtempSync(join(tmpdir(), 'ig-reels-chrome-'));

  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--incognito',
      '--disable-blink-features=AutomationControlled',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  const wsUrl = await waitForDevTools(port);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  };

  await send('Page.enable');
  await send('Network.enable');
  await send('Runtime.enable');

  // Remove "HeadlessChrome" from UA so Instagram doesn't cap pagination at page 1 (12 reels).
  const ua = await send('Runtime.evaluate', { expression: 'navigator.userAgent', returnByValue: true });
  const cleanUa = String(ua?.result?.value || '').replace(/HeadlessChrome/g, 'Chrome');
  if (cleanUa) await send('Network.setUserAgentOverride', { userAgent: cleanUa });

  const videoMap = new Map();
  const watchReq = new Map();
  let currentTargetCode = null;

  on('Network.responseReceived', (p) => {
    const url = p.response?.url || '';
    const mime = p.response?.mimeType || '';
    if (url.includes('instagram.com') && (mime.includes('json') || mime.includes('html') || mime.includes('text'))) {
      watchReq.set(p.requestId, url);
    }
  });

  on('Network.loadingFinished', async (p) => {
    if (!watchReq.has(p.requestId)) return;
    watchReq.delete(p.requestId);
    try {
      const { body, base64Encoded } = await send('Network.getResponseBody', { requestId: p.requestId });
      const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
      for (const r of extractReelsFromText(text, currentTargetCode)) {
        const prev = videoMap.get(r.code);
        if (!prev || (r.width * r.height) > (prev.width * prev.height)) {
          videoMap.set(r.code, r);
        }
      }
    } catch {}
  });

  async function evalJs(expression) {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return res?.result?.value;
  }

  async function goto(url, waitMs = 3500) {
    const m = url.match(/\/(?:p|reels?)\/([A-Za-z0-9_-]{5,})/);
    currentTargetCode = m ? m[1] : null;
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, waitMs));
  }

  function close() {
    try { ws.close(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
    try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  return { send, evalJs, goto, videoMap, close };
}
