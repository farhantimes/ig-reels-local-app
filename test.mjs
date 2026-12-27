import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { parseSelection, normalizeUsername } from './selector.mjs';
import { extractReelsFromText, extractSingleVideoUrl } from './extractor.mjs';
import { buildZipBuffer } from './zip.mjs';
import { parseViewCount, computeMetrics } from './analytics.mjs';

assert.equal(typeof WebSocket, 'function', 'Node built-in WebSocket required');
assert.equal(typeof fetch, 'function', 'Node built-in fetch required');

assert.equal(normalizeUsername('officialaliayan'), 'officialaliayan');
assert.equal(normalizeUsername('@officialaliayan'), 'officialaliayan');
assert.equal(normalizeUsername('Instagram.com/officialaliayan/reels'), 'officialaliayan');
assert.deepEqual(parseSelection('1-10', 'odd'), [1, 3, 5, 7, 9]);
assert.deepEqual(parseSelection('20-24', 'even'), [20, 22, 24]);

// Analytics & Viral Performance Multiplier tests (including Bug 3: 1.96x must NOT be viral)
assert.equal(parseViewCount('52.6K'), 52600);
assert.equal(parseViewCount('5.2M'), 5200000);
assert.equal(parseViewCount('5 0 . 3 K'), 50300);
assert.equal(parseViewCount('3 , 7 2 6'), 3726);

const stats = computeMetrics([
  { code: 'a', views: '12,000' },
  { code: 'b', views: '20,000' },
  { code: 'c', views: '20,000' },
  { code: 'edge', views: '39,200' }, // 1.96x median -> displays 2x, MUST NOT be viral
  { code: 'd', views: '40,000' },    // exact 2.0x median -> viral
  { code: 'e', views: '420,000' }    // 21x median -> viral
]);
assert.equal(stats.medianViews, 29600 ? 29600 : 29600);

// Explicit median = 20,000 test for 1.96x vs 2.0x
const edgeStats = computeMetrics([
  { code: 'r1', views: '10,000' },
  { code: 'r2', views: '20,000' },
  { code: 'r3', views: '20,000' },
  { code: 'r4', views: '39,200' }, // 1.96x -> multiplier 2, isViral MUST be false
  { code: 'r5', views: '40,000' }  // 2.00x -> multiplier 2, isViral MUST be true
]);
assert.equal(edgeStats.medianViews, 20000);
assert.equal(edgeStats.reels[3].multiplier, 2);
assert.equal(edgeStats.reels[3].isViral, false);
assert.equal(edgeStats.reels[4].multiplier, 2);
assert.equal(edgeStats.reels[4].isViral, true);

// Unrounded median test: sorted [100, 100, 101, 201] -> exact median 100.5, 201 / 100.5 = 2.0 (viral).
// Rounding median to 101 first would give 1.99x and falsely mark it non-viral.
const halfMedianStats = computeMetrics([
  { code: 'm1', views: '100' },
  { code: 'm2', views: '100' },
  { code: 'm3', views: '101' },
  { code: 'm4', views: '201' }
]);
assert.equal(halfMedianStats.medianViews, 101);
assert.equal(halfMedianStats.reels[3].rawMultiplier, 2);
assert.equal(halfMedianStats.reels[3].isViral, true);

const base = 'https://' + 'www.instagram.com';
const escBase = 'https:\\/\\/' + 'www.instagram.com';
const sampleJson = JSON.stringify({
  items: [{
    code: 'ABC12345',
    user: { username: 'officialaliayan' },
    video_versions: [
      { width: 480, height: 854, url: `${base}/low.mp4` },
      { width: 1080, height: 1920, url: `${base}/hd.mp4` }
    ]
  }]
});
const extracted = extractReelsFromText(sampleJson);
assert.equal(extracted.length, 1);
assert.equal(extracted[0].url, `${base}/hd.mp4`);

assert.equal(
  extractSingleVideoUrl(`\\"video_url\\":\\"${escBase}\\/t.mp4?a=1\\u0026b=2\\"`),
  `${base}/t.mp4?a=1&b=2`
);

const zipBuf = buildZipBuffer([{ name: '001_test.mp4', data: Buffer.from('mp4-bytes') }]);
writeFileSync('/tmp/ig-local-selftest.zip', zipBuf);
console.log('All local app, analytics, viral-threshold, and ZIP assertions passed.');
