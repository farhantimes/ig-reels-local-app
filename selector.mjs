// Parse specs like "10" (latest 1..10), "1-10", "10-12", "1-10, 20-40" with odd/even/all filter.
export function parseSelection(spec, parity = 'all') {
  const clean = String(spec || '').trim();
  if (!clean) throw new Error('Enter a count or range (e.g. 10, 1-10, 20-40).');

  const parts = clean.split(',').map((s) => s.trim()).filter(Boolean);
  const indices = new Set();

  if (parts.length === 1 && /^\d+$/.test(parts[0])) {
    const n = Number(parts[0]);
    if (n < 1) throw new Error('Count must be at least 1.');
    for (let i = 1; i <= n; i++) indices.add(i);
  } else {
    for (const part of parts) {
      const range = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        if (start < 1 || end < start) {
          throw new Error(`Invalid range "${part}". Use start-end like 10-20.`);
        }
        for (let i = start; i <= end; i++) indices.add(i);
      } else if (/^\d+$/.test(part)) {
        const n = Number(part);
        if (n < 1) throw new Error(`Invalid reel number "${part}".`);
        indices.add(n);
      } else {
        throw new Error(`Could not understand "${part}".`);
      }
    }
  }

  let list = [...indices].sort((a, b) => a - b);
  if (parity === 'odd') list = list.filter((n) => n % 2 === 1);
  if (parity === 'even') list = list.filter((n) => n % 2 === 0);
  if (!list.length) throw new Error(`No ${parity} reels match "${clean}".`);
  return list;
}

export function normalizeUsername(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Enter an Instagram username or profile URL.');
  const urlMatch = raw.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  const user = (urlMatch ? urlMatch[1] : raw.replace(/^@/, '').split('/')[0]).trim();
  if (!user || ['reels', 'reel', 'p', 'explore', 'stories'].includes(user.toLowerCase())) {
    throw new Error('Could not find a valid Instagram username.');
  }
  return user;
}
