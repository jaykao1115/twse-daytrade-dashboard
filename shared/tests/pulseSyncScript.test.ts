import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RAW_PULSE_LATEST_URL,
  comparePulseSnapshots,
  extractSnapshotFreshness,
  fetchFreshestPulseLatest,
  parseCliArgs,
  parseStrictPulseTradingDate,
  selectFresherPulseSource,
} from '../../scripts/sync-pulse-watchlist.mjs';
import { DEFAULT_PULSE_LATEST_URL } from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function makePulsePayload({
  tradeDate = '115/12/30',
  t86Date = '20261230',
  session = 'postmarket',
  updatedAt = '2026-12-30 17:48 Asia/Taipei',
  stocks = [{ Code: '2330', Name: '台積電', ClosingPrice: '1080' }],
}: {
  tradeDate?: string;
  t86Date?: string;
  session?: string;
  updatedAt?: string;
  stocks?: unknown[];
} = {}) {
  return {
    meta: {
      trade_date: tradeDate,
      t86_date: t86Date,
      session,
      updated_at_taipei: updatedAt,
    },
    raw: {
      STOCK_DAY_ALL: stocks,
    },
  };
}

describe('sync-pulse-watchlist.mjs freshness comparison & fallback', () => {
  it('ranks newer tradingDate > same-day postmarket over premarket > newer generatedAt', () => {
    const dec29Pre = makePulsePayload({
      tradeDate: '115/12/29',
      t86Date: '20261229',
      session: 'premarket',
      updatedAt: '2026-12-29 07:48 Asia/Taipei',
    });
    const dec29Post = makePulsePayload({
      tradeDate: '115/12/29',
      t86Date: '20261229',
      session: 'postmarket',
      updatedAt: '2026-12-29 17:48 Asia/Taipei',
    });
    const dec30Pre = makePulsePayload({
      tradeDate: '115/12/30',
      t86Date: '20261230',
      session: 'premarket',
      updatedAt: '2026-12-30 07:48 Asia/Taipei',
    });
    const dec30PostEarly = makePulsePayload({
      tradeDate: '115/12/30',
      t86Date: '20261230',
      session: 'postmarket',
      updatedAt: '2026-12-30 17:48 Asia/Taipei',
    });
    const dec30PostLater = makePulsePayload({
      tradeDate: '115/12/30',
      t86Date: '20261230',
      session: 'postmarket',
      updatedAt: '2026-12-30 18:05 Asia/Taipei',
    });

    expect(comparePulseSnapshots(dec29Post, dec29Pre)).toBeGreaterThan(0);
    expect(comparePulseSnapshots(dec30Pre, dec29Post)).toBeGreaterThan(0);
    expect(comparePulseSnapshots(dec30PostEarly, dec30Pre)).toBeGreaterThan(0);
    expect(comparePulseSnapshots(dec30PostLater, dec30PostEarly)).toBeGreaterThan(0);
    expect(comparePulseSnapshots(dec30PostEarly, dec30PostEarly)).toBe(0);
  });

  it('prefers primary Pages source on exact freshness tie and skips invalid payloads', () => {
    const snap = makePulsePayload();
    const tied = selectFresherPulseSource([
      { url: DEFAULT_PULSE_LATEST_URL, data: snap },
      { url: DEFAULT_RAW_PULSE_LATEST_URL, data: snap },
    ]);
    expect(tied?.url).toBe(DEFAULT_PULSE_LATEST_URL);

    const invalidPrimary = makePulsePayload({ stocks: [] });
    const recovered = selectFresherPulseSource([
      { url: DEFAULT_PULSE_LATEST_URL, data: invalidPrimary },
      { url: DEFAULT_RAW_PULSE_LATEST_URL, data: snap },
    ]);
    expect(recovered?.url).toBe(DEFAULT_RAW_PULSE_LATEST_URL);
  });

  it('selects fresher raw-GitHub snapshot when GitHub Pages lags behind or fails', async () => {
    const stalePages = makePulsePayload({
      tradeDate: '115/12/29',
      t86Date: '20261229',
      session: 'premarket',
      updatedAt: '2026-12-30 11:47 Asia/Taipei',
    });
    const freshRaw = makePulsePayload({
      tradeDate: '115/12/30',
      t86Date: '20261230',
      session: 'postmarket',
      updatedAt: '2026-12-30 17:48 Asia/Taipei',
    });

    const res1 = await fetchFreshestPulseLatest({
      primaryUrl: DEFAULT_PULSE_LATEST_URL,
      fallbackUrl: DEFAULT_RAW_PULSE_LATEST_URL,
      fetchJsonImpl: async (url: string) =>
        url === DEFAULT_PULSE_LATEST_URL ? stalePages : freshRaw,
    });
    expect(res1.url).toBe(DEFAULT_RAW_PULSE_LATEST_URL);
    expect(res1.data).toBe(freshRaw);

    // Primary completely unavailable (returns null on optional fetch) -> raw fallback succeeds
    const res2 = await fetchFreshestPulseLatest({
      primaryUrl: DEFAULT_PULSE_LATEST_URL,
      fallbackUrl: DEFAULT_RAW_PULSE_LATEST_URL,
      fetchJsonImpl: async (url: string) =>
        url === DEFAULT_PULSE_LATEST_URL ? null : freshRaw,
    });
    expect(res2.url).toBe(DEFAULT_RAW_PULSE_LATEST_URL);
  });

  it('parses CLI flags cleanly and disables default raw fallback when custom --pulse-url is set', () => {
    const defaults = parseCliArgs([], {});
    expect(defaults.primaryUrl).toBe(DEFAULT_PULSE_LATEST_URL);
    expect(defaults.fallbackUrl).toBe(DEFAULT_RAW_PULSE_LATEST_URL);
    expect(defaults.checkOnly).toBe(false);

    const custom = parseCliArgs(['--pulse-url', 'https://example.test/latest.json', '--check'], {});
    expect(custom.primaryUrl).toBe('https://example.test/latest.json');
    expect(custom.fallbackUrl).toBeNull();
    expect(custom.checkOnly).toBe(true);

    const customWithFallback = parseCliArgs(
      [
        '--pulse-url=https://example.test/p.json',
        '--fallback-pulse-url=https://example.test/f.json',
      ],
      {},
    );
    expect(customWithFallback.primaryUrl).toBe('https://example.test/p.json');
    expect(customWithFallback.fallbackUrl).toBe('https://example.test/f.json');
  });

  it('validates sync-pulse-watchlist.yml schedule, inputs, dedup, holiday guard, and safe push', () => {
    const wfPath = path.join(REPO_ROOT, '.github', 'workflows', 'sync-pulse-watchlist.yml');
    const stdout = execFileSync(
      'ruby',
      [
        '-ryaml',
        '-rjson',
        '-e',
        'puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))',
        wfPath,
      ],
      { encoding: 'utf-8' },
    );
    const wf = JSON.parse(stdout);
    const onBlock = wf.on ?? wf.true;
    expect(onBlock.schedule.map((s: { cron: string }) => s.cron)).toEqual(['13 10 * * 1-5']);
    expect(Object.keys(onBlock.workflow_dispatch.inputs)).toEqual(
      expect.arrayContaining(['force_deploy', 'skip_if_exists', 'force_run']),
    );
    expect(wf.concurrency).toEqual({
      group: 'sync-pulse-watchlist',
      'cancel-in-progress': false,
    });
    expect(wf.jobs.sync.env.TZ).toBe('Asia/Taipei');

    const raw = fs.readFileSync(wfPath, 'utf-8');
    expect(raw).toContain('holidaySchedule');
    expect(raw).toContain('if [ "$HOUR" -lt 14 ]; then');
    expect(raw).toContain('git fetch origin +refs/heads/main:refs/remotes/origin/main');
    expect(raw).not.toContain('git fetch origin main --depth=1');
    expect(raw).not.toContain('+refs/heads/main:refs/remotes/origin/main --depth=1');
    expect(raw).toContain('["git", "rev-parse", "--verify", "origin/main"]');
    expect(raw).toContain('.lower() == "ok"');
    expect(raw).toContain('git pull --rebase --autostash origin main');
  });

  it('never lets a degraded undated Pages payload beat a valid dated raw-GitHub snapshot', () => {
    expect(parseStrictPulseTradingDate('20261230', '')).toBe('2026-12-30');
    expect(parseStrictPulseTradingDate('2026-12-30', '')).toBe('2026-12-30');
    expect(parseStrictPulseTradingDate('', '115/12/30')).toBe('2026-12-30');
    expect(parseStrictPulseTradingDate('', '115-12-30')).toBe('2026-12-30');
    expect(parseStrictPulseTradingDate('', '--')).toBe('');
    expect(parseStrictPulseTradingDate('', '115/02/29')).toBe('');
    expect(parseStrictPulseTradingDate(undefined, undefined)).toBe('');

    const degradedPages = makePulsePayload({
      t86Date: '',
      tradeDate: '--',
      session: 'postmarket',
      updatedAt: '',
    });
    const validRawDec30 = makePulsePayload({
      t86Date: '20261230',
      tradeDate: '115/12/30',
      session: 'postmarket',
      updatedAt: '2026-12-30 17:48 Asia/Taipei',
    });

    expect(extractSnapshotFreshness(degradedPages).tradingDate).toBe('');
    expect(comparePulseSnapshots(validRawDec30, degradedPages)).toBeGreaterThan(0);

    const winner = selectFresherPulseSource([
      { url: DEFAULT_PULSE_LATEST_URL, data: degradedPages },
      { url: DEFAULT_RAW_PULSE_LATEST_URL, data: validRawDec30 },
    ]);
    expect(winner?.url).toBe(DEFAULT_RAW_PULSE_LATEST_URL);
    expect(winner?.data).toBe(validRawDec30);
  });
});
