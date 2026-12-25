#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PULSE_LATEST_URL,
  DEFAULT_PULSE_TDCC_URL,
  buildPulseWatchlistSnapshot,
  isValidPulseSnapshot,
  normalizePulseTradingDate,
  resolvePulseGeneratedAt,
} from '../shared/dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUTPUT_PATH = path.resolve(
  ROOT_DIR,
  process.env.PULSE_SNAPSHOT_OUT || 'client/public/data/pulse-watchlist.json',
);

const LATEST_URL = process.env.PULSE_LATEST_URL || DEFAULT_PULSE_LATEST_URL;
const TDCC_URL = process.env.PULSE_TDCC_URL || DEFAULT_PULSE_TDCC_URL;

function semanticFingerprint(snap) {
  return JSON.stringify({
    version: snap.version,
    source: snap.source,
    tradingDate: snap.tradingDate,
    rocTradeDate: snap.rocTradeDate,
    session: snap.session,
    sourceUrl: snap.sourceUrl,
    watchlist: snap.watchlist,
    targets: Array.isArray(snap.targets)
      ? snap.targets.map(({ createdAt: _createdAt, ...rest }) => rest)
      : [],
  });
}

async function fetchJsonWithRetry(url, { required = true, retries = 3, timeoutMs = 20_000 } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'twse-daytrade-dashboard-pulse-sync/1.0',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  if (required) {
    throw new Error(`Failed to fetch required URL ${url}: ${lastErr?.message || String(lastErr)}`);
  }
  console.warn(`[sync-pulse] Optional URL unavailable (${url}): ${lastErr?.message || String(lastErr)}`);
  return null;
}

async function main() {
  console.log(`[sync-pulse] Fetching TWSE Pulse latest snapshot: ${LATEST_URL}`);
  const [latestJson, tdccJson] = await Promise.all([
    fetchJsonWithRetry(LATEST_URL, { required: true }),
    fetchJsonWithRetry(TDCC_URL, { required: false }),
  ]);

  const tradingDate = normalizePulseTradingDate(
    latestJson?.meta?.t86_date,
    latestJson?.meta?.trade_date,
  );
  const generatedAt = resolvePulseGeneratedAt(latestJson?.meta, tradingDate);

  const snapshot = buildPulseWatchlistSnapshot(latestJson, tdccJson, {
    topN: 8,
    targetStockCount: 4,
    sourceUrl: LATEST_URL,
    generatedAt,
  });

  if (!isValidPulseSnapshot(snapshot)) {
    throw new Error('Generated Pulse watchlist snapshot failed schema validation.');
  }

  try {
    const existingRaw = await fs.readFile(OUTPUT_PATH, 'utf-8');
    const existing = JSON.parse(existingRaw);
    if (isValidPulseSnapshot(existing) && semanticFingerprint(existing) === semanticFingerprint(snapshot)) {
      console.log('[sync-pulse] Snapshot unchanged — skipping write');
      return;
    }
  } catch {
    // Existing snapshot absent or unreadable; proceed with writing fresh file.
  }

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf-8');

  console.log(
    `[sync-pulse] Wrote ${OUTPUT_PATH} — tradingDate=${snapshot.tradingDate} (${snapshot.rocTradeDate}, ${snapshot.session}), watchlist=${snapshot.watchlist.length}, targets=${snapshot.targets.length}`,
  );
  for (const item of snapshot.watchlist) {
    console.log(
      `  #${item.rank} ${item.symbol} ${item.name} | score=${item.score} | ref=${item.referencePrice} | vol=${item.volumeLots} | badges=[${item.badges.join(', ')}]`,
    );
  }
}

main().catch((err) => {
  console.error('[sync-pulse] Fatal error:', err);
  process.exit(1);
});
