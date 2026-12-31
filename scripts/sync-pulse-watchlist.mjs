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

export const DEFAULT_RAW_PULSE_LATEST_URL =
  'https://raw.githubusercontent.com/jaykao1115/twse-pulse/main/public/data/latest.json';
export const DEFAULT_RAW_PULSE_TDCC_URL =
  'https://raw.githubusercontent.com/jaykao1115/twse-pulse/main/public/data/tdcc/latest.json';

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  let pulseUrlArg = null;
  let fallbackPulseUrlArg = null;
  let tdccUrlArg = null;
  let outArg = null;
  let checkOnly = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pulse-url' && i + 1 < argv.length) {
      pulseUrlArg = argv[++i];
    } else if (arg.startsWith('--pulse-url=')) {
      pulseUrlArg = arg.slice('--pulse-url='.length);
    } else if (arg === '--fallback-pulse-url' && i + 1 < argv.length) {
      fallbackPulseUrlArg = argv[++i];
    } else if (arg.startsWith('--fallback-pulse-url=')) {
      fallbackPulseUrlArg = arg.slice('--fallback-pulse-url='.length);
    } else if (arg === '--tdcc-url' && i + 1 < argv.length) {
      tdccUrlArg = argv[++i];
    } else if (arg.startsWith('--tdcc-url=')) {
      tdccUrlArg = arg.slice('--tdcc-url='.length);
    } else if (arg === '--out' && i + 1 < argv.length) {
      outArg = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outArg = arg.slice('--out='.length);
    } else if (arg === '--check') {
      checkOnly = true;
    }
  }

  const explicitPrimary = pulseUrlArg ?? env.PULSE_LATEST_URL ?? null;
  const primaryUrl = explicitPrimary || DEFAULT_PULSE_LATEST_URL;
  const usingDefaultPrimary = primaryUrl === DEFAULT_PULSE_LATEST_URL;

  let fallbackUrl = null;
  if (fallbackPulseUrlArg !== null) {
    fallbackUrl = fallbackPulseUrlArg.trim() || null;
  } else if (env.PULSE_FALLBACK_URL !== undefined) {
    fallbackUrl = env.PULSE_FALLBACK_URL.trim() || null;
  } else if (usingDefaultPrimary) {
    fallbackUrl = DEFAULT_RAW_PULSE_LATEST_URL;
  }

  const tdccUrl = tdccUrlArg || env.PULSE_TDCC_URL || DEFAULT_PULSE_TDCC_URL;
  const tdccFallbackUrl =
    tdccUrl === DEFAULT_PULSE_TDCC_URL ? DEFAULT_RAW_PULSE_TDCC_URL : null;
  const outputPath = path.resolve(
    ROOT_DIR,
    outArg || env.PULSE_SNAPSHOT_OUT || 'client/public/data/pulse-watchlist.json',
  );

  return {
    primaryUrl,
    fallbackUrl,
    tdccUrl,
    tdccFallbackUrl,
    outputPath,
    checkOnly,
  };
}

export function semanticFingerprint(snap) {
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

export function isValidRawPulseLatest(payload) {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      payload.raw &&
      typeof payload.raw === 'object' &&
      Array.isArray(payload.raw.STOCK_DAY_ALL) &&
      payload.raw.STOCK_DAY_ALL.length > 0,
  );
}

export function sessionRank(session) {
  if (session === 'postmarket') return 2;
  if (session === 'premarket') return 1;
  return 0;
}

function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1912 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function parseStrictPulseTradingDate(t86Date, rocTradeDate) {
  const parseOne = (raw) => {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s === '--' || s === '-' || s === 'N/A') return '';

    const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoMatch) {
      const y = Number(isoMatch[1]);
      const m = Number(isoMatch[2]);
      const d = Number(isoMatch[3]);
      return isValidCalendarDate(y, m, d)
        ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        : '';
    }

    const compactMatch = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compactMatch) {
      const y = Number(compactMatch[1]);
      const m = Number(compactMatch[2]);
      const d = Number(compactMatch[3]);
      return isValidCalendarDate(y, m, d)
        ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        : '';
    }

    const rocMatch = s.match(/^(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (rocMatch) {
      const y = Number(rocMatch[1]) + 1911;
      const m = Number(rocMatch[2]);
      const d = Number(rocMatch[3]);
      return isValidCalendarDate(y, m, d)
        ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        : '';
    }

    return '';
  };

  return parseOne(t86Date) || parseOne(rocTradeDate) || '';
}

export function extractSnapshotFreshness(latestJson) {
  const tradingDate = parseStrictPulseTradingDate(
    latestJson?.meta?.t86_date,
    latestJson?.meta?.trade_date,
  );
  const session =
    latestJson?.meta?.session === 'premarket'
      ? 'premarket'
      : latestJson?.meta?.session === 'postmarket'
        ? 'postmarket'
        : '';
  const generatedAt = tradingDate ? resolvePulseGeneratedAt(latestJson?.meta, tradingDate) : '';
  const generatedAtMs = generatedAt && Number.isFinite(Date.parse(generatedAt)) ? Date.parse(generatedAt) : 0;
  return {
    tradingDate,
    session,
    sessionRank: sessionRank(session),
    generatedAt,
    generatedAtMs,
  };
}

/**
 * Compare freshness of two raw TWSE Pulse latest.json payloads.
 * Returns > 0 if `a` is fresher than `b`, < 0 if `b` is fresher, 0 if tied.
 */
export function comparePulseSnapshots(a, b) {
  const fa = extractSnapshotFreshness(a);
  const fb = extractSnapshotFreshness(b);

  if (fa.tradingDate !== fb.tradingDate) {
    return fa.tradingDate > fb.tradingDate ? 1 : -1;
  }
  if (fa.sessionRank !== fb.sessionRank) {
    return fa.sessionRank - fb.sessionRank;
  }
  if (fa.generatedAtMs !== fb.generatedAtMs) {
    return fa.generatedAtMs - fb.generatedAtMs;
  }
  return 0;
}

/**
 * Select the freshest valid snapshot candidate from `[{ url, data }]`.
 * On ties, keeps the earlier candidate (primary GitHub Pages source).
 */
export function selectFresherPulseSource(candidates) {
  let best = null;
  for (const candidate of candidates) {
    if (!candidate || !isValidRawPulseLatest(candidate.data)) {
      continue;
    }
    if (!best || comparePulseSnapshots(candidate.data, best.data) > 0) {
      best = candidate;
    }
  }
  return best;
}

export async function fetchJsonWithRetry(url, { required = true, retries = 3, timeoutMs = 20_000, fetchImpl = fetch } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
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

export async function fetchFreshestPulseLatest({
  primaryUrl,
  fallbackUrl = null,
  fetchJsonImpl = fetchJsonWithRetry,
} = {}) {
  if (!fallbackUrl || fallbackUrl === primaryUrl) {
    const data = await fetchJsonImpl(primaryUrl, { required: true });
    if (!isValidRawPulseLatest(data)) {
      throw new Error(`Pulse payload from ${primaryUrl} is missing valid STOCK_DAY_ALL data.`);
    }
    return { url: primaryUrl, data };
  }

  const [primaryData, fallbackData] = await Promise.all([
    fetchJsonImpl(primaryUrl, { required: false }),
    fetchJsonImpl(fallbackUrl, { required: false }),
  ]);

  const selected = selectFresherPulseSource([
    { url: primaryUrl, data: primaryData },
    { url: fallbackUrl, data: fallbackData },
  ]);

  if (!selected) {
    throw new Error(
      `Failed to fetch valid TWSE Pulse snapshot from both primary (${primaryUrl}) and fallback (${fallbackUrl}).`,
    );
  }

  if (selected.url !== primaryUrl) {
    const pFresh = isValidRawPulseLatest(primaryData) ? extractSnapshotFreshness(primaryData) : null;
    const fFresh = extractSnapshotFreshness(selected.data);
    console.log(
      `[sync-pulse] Selected fresher fallback source (${selected.url}: ${fFresh.tradingDate} ${fFresh.session}) over primary (${pFresh ? `${pFresh.tradingDate} ${pFresh.session}` : 'unavailable'}).`,
    );
  }

  return selected;
}

async function main() {
  const { primaryUrl, fallbackUrl, tdccUrl, tdccFallbackUrl, outputPath, checkOnly } = parseCliArgs();

  console.log(
    `[sync-pulse] Fetching TWSE Pulse latest snapshot: ${primaryUrl}${fallbackUrl ? ` (fallback: ${fallbackUrl})` : ''}`,
  );
  const [selectedLatest, primaryTdcc] = await Promise.all([
    fetchFreshestPulseLatest({ primaryUrl, fallbackUrl }),
    fetchJsonWithRetry(tdccUrl, { required: false }),
  ]);

  let tdccJson = primaryTdcc;
  if (!tdccJson && tdccFallbackUrl) {
    tdccJson = await fetchJsonWithRetry(tdccFallbackUrl, { required: false });
  }

  const latestJson = selectedLatest.data;
  const tradingDate = normalizePulseTradingDate(
    latestJson?.meta?.t86_date,
    latestJson?.meta?.trade_date,
  );
  const generatedAt = resolvePulseGeneratedAt(latestJson?.meta, tradingDate);

  const snapshot = buildPulseWatchlistSnapshot(latestJson, tdccJson, {
    topN: 8,
    targetStockCount: 4,
    sourceUrl: selectedLatest.url,
    generatedAt,
  });

  if (!isValidPulseSnapshot(snapshot)) {
    throw new Error('Generated Pulse watchlist snapshot failed schema validation.');
  }

  let unchanged = false;
  try {
    const existingRaw = await fs.readFile(outputPath, 'utf-8');
    const existing = JSON.parse(existingRaw);
    if (isValidPulseSnapshot(existing) && semanticFingerprint(existing) === semanticFingerprint(snapshot)) {
      unchanged = true;
    }
  } catch {
    // Existing snapshot absent or unreadable; proceed with writing fresh file.
  }

  if (checkOnly) {
    console.log(
      `[sync-pulse] --check: tradingDate=${snapshot.tradingDate} (${snapshot.session}), unchanged=${unchanged}`,
    );
    return;
  }

  if (unchanged) {
    console.log('[sync-pulse] Snapshot unchanged — skipping write');
    return;
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf-8');

  console.log(
    `[sync-pulse] Wrote ${outputPath} — tradingDate=${snapshot.tradingDate} (${snapshot.rocTradeDate}, ${snapshot.session}), watchlist=${snapshot.watchlist.length}, targets=${snapshot.targets.length}`,
  );
  for (const item of snapshot.watchlist) {
    console.log(
      `  #${item.rank} ${item.symbol} ${item.name} | score=${item.score} | ref=${item.referencePrice} | vol=${item.volumeLots} | badges=[${item.badges.join(', ')}]`,
    );
  }
}

const isDirectRun = Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error('[sync-pulse] Fatal error:', err);
    process.exit(1);
  });
}
