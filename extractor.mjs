// Extract highest-resolution progressive MP4 URLs from Instagram JSON or HTML responses.
function cleanUrl(u) {
  return String(u || '')
    .replace(/\\\\u0026/g, '&')
    .replace(/\\u0026/g, '&')
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
}

function pickBestVideo(versions) {
  if (!Array.isArray(versions) || !versions.length) return null;
  let best = null;
  let bestScore = -1;
  for (const v of versions) {
    if (!v || typeof v.url !== 'string' || !v.url.startsWith('http')) continue;
    const score = (Number(v.width) || 0) * (Number(v.height) || 0);
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

export function extractReelsFromObject(root) {
  if (!root || typeof root !== 'object') return [];
  const stack = [root];
  const visited = new Set();
  const out = [];

  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || visited.has(node)) continue;
    visited.add(node);

    const best = Array.isArray(node.video_versions) ? pickBestVideo(node.video_versions) : null;
    const directUrl = !best && typeof node.video_url === 'string' && node.video_url.startsWith('http')
      ? node.video_url
      : null;

    if (best || directUrl) {
      const code = node.code || node.shortcode || null;
      if (code) {
        out.push({
          code: String(code),
          username: node.user?.username || node.owner?.username || '',
          url: cleanUrl(best ? best.url : directUrl),
          thumb: cleanUrl(node.image_versions2?.candidates?.[0]?.url || node.thumbnail_src || node.display_url || ''),
          width: Number(best?.width || node.dimensions?.width || 0),
          height: Number(best?.height || node.dimensions?.height || 0)
        });
      }
    }

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else {
      const keys = Object.keys(node);
      for (let i = keys.length - 1; i >= 0; i--) stack.push(node[keys[i]]);
    }
  }
  return out;
}

export function extractReelsFromText(text, fallbackCode = null) {
  if (!text || (!text.includes('video_versions') && !text.includes('video_url'))) return [];
  const found = [];

  const tryParse = (chunk) => {
    try {
      const obj = JSON.parse(chunk);
      found.push(...extractReelsFromObject(obj));
      return true;
    } catch {
      return false;
    }
  };

  if (!tryParse(text)) {
    for (const line of text.split('\n')) {
      if (line.includes('video_versions') || line.includes('video_url')) {
        tryParse(line);
      }
    }
  }

  // Regex fallback for HTML/ServerJS payloads when we know the target reel shortcode.
  if (!found.length && fallbackCode) {
    const url = extractSingleVideoUrl(text);
    if (url) found.push({ code: fallbackCode, username: '', url, thumb: '', width: 0, height: 0 });
  }
  return found;
}

export function extractSingleVideoUrl(html) {
  if (!html) return null;

  for (const pat of [/"video_versions"\s*:\s*(\[[\s\S]*?\])/, /\\"video_versions\\"\s*:\s*(\[[\s\S]*?\])/]) {
    const m = html.match(pat);
    if (!m) continue;
    try {
      const versions = JSON.parse(m[1].replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\\u0026/g, '&'));
      const best = pickBestVideo(versions);
      if (best?.url) return cleanUrl(best.url);
    } catch {}
  }

  for (const pat of [
    /"video_url"\s*:\s*"(https?:(?:\\.|[^"\\])+)"/,
    /\\"video_url\\"\s*:\s*\\"(https?:(?:\\\\.|\\[^"]|[^"\\])+)\\"/
  ]) {
    const m = html.match(pat);
    if (m) return cleanUrl(m[1]);
  }

  const og = html.match(/property=["']og:video["'][^>]+content=["']([^"']+)["']/i);
  return og ? cleanUrl(og[1]) : null;
}
