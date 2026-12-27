# IG Reels Research & Downloader (Local macOS App)

Local Node.js viewer, viral-multiplier analyzer, research library, and original-quality MP4/ZIP downloader for public Instagram Reels.

## Features
- **Responsive viewer & full-screen swipe player** (desktop, tablet, mobile vertical swipe ↑/↓ + keyboard shortcuts)
- **Viral performance multiplier** (exact unrounded median & `>= 2×` outlier highlighting)
- **Saved collections & timestamped Moment Notes** (`library.json`, kept local and gitignored)
- **Range / odd-even / manual selection** with ZIP or one-by-one MP4 download and automatic expired-URL refresh

## Requirements
- macOS with Google Chrome installed
- Node.js 22+ (zero npm dependencies — uses built-in `WebSocket` and `fetch`)

## Run Locally
Double-click `Start-IG-Reels-Downloader.command` or run:

```bash
node server.mjs
```

Then open `127.0.0.1:8765` in your browser.

## Tests
```bash
node test.mjs
```
