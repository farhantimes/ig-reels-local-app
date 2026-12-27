// Parse Instagram view count strings like "52.6K", "5.2M", "8,637", or spaced "5 0 . 3 K".
export function parseViewCount(text) {
  if (typeof text === 'number' && Number.isFinite(text)) return Math.max(0, Math.round(text));
  const compact = String(text || '').replace(/\s+/g, '').toUpperCase();
  const m = compact.match(/(\d[\d,]*(?:\.\d+)?)([KMB])?/);
  if (!m) return 0;

  const num = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return 0;
  const mult = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(num * mult);
}

export const VIRAL_THRESHOLD = 2;

export function computeMetrics(reels) {
  const enriched = reels.map((r) => ({
    ...r,
    viewsNum: parseViewCount(r.viewsNum ?? r.views)
  }));

  const validViews = enriched.map((r) => r.viewsNum).filter((v) => v > 0).sort((a, b) => a - b);
  if (!validViews.length) {
    return {
      avgViews: 0,
      medianViews: 0,
      topMultiplier: 0,
      reels: enriched.map((r) => ({ ...r, rawMultiplier: null, multiplier: null, isViral: false }))
    };
  }

  const avgViews = Math.round(validViews.reduce((s, v) => s + v, 0) / validViews.length);
  const mid = Math.floor(validViews.length / 2);
  const rawMedian = validViews.length % 2 === 1
    ? validViews[mid]
    : (validViews[mid - 1] + validViews[mid]) / 2;
  const medianViews = Math.round(rawMedian);

  let topMultiplier = 0;
  const withMult = enriched.map((r) => {
    // Use unrounded median and unrounded ratio so rounding never flips viral classification.
    const rawMultiplier = r.viewsNum > 0 && rawMedian > 0 ? r.viewsNum / rawMedian : null;
    const multiplier = rawMultiplier !== null ? Math.round(rawMultiplier * 10) / 10 : null;
    const isViral = rawMultiplier !== null && rawMultiplier >= VIRAL_THRESHOLD;
    if (multiplier && multiplier > topMultiplier) topMultiplier = multiplier;
    return { ...r, rawMultiplier, multiplier, isViral };
  });

  return { avgViews, medianViews, topMultiplier, reels: withMult };
}
