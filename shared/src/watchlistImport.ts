import type {
  ImportedWatchlistEntry,
  InvalidSymbolReport,
  ParsedWatchlistResult,
  WatchlistSourceCategory,
} from './types.js';

/**
 * Strict TWSE / TPEx stock, preferred stock, ETF, ETN, and TDR symbol format:
 * - 4-digit common stock: 1101, 2330, 6770
 * - 4-digit + uppercase letter preferred stock: 2881A, 2882B
 * - 4/5/6-digit ETF (optionally leveraged/inverse/bond/currency suffix): 0050, 00878, 006208, 00631L, 00632R, 00679B
 * - 6-digit ETN: 020000
 * - 4/6-digit TDR: 9103, 911608
 */
const TWSE_SYMBOL_REGEX =
  /^(?:[1-9]\d{3}[A-Z]?|00[1-9]\d{1,2}[A-Z]?|00[1-9]\d{3}|02\d{4}|91\d{2}|91\d{4})$/;

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS_PER_CATEGORY = 500;

const CATEGORY_FIELDS: ReadonlyArray<{
  field: string;
  source: WatchlistSourceCategory;
}> = [
  { field: 'daytrade', source: 'daytrade' },
  { field: 'swing', source: 'swing' },
  { field: 'broker', source: 'broker' },
  { field: 'dedup_codes', source: 'dedup' },
];

/**
 * Strict validator for an already-normalized TWSE/TPEx symbol
 * (no leading/trailing whitespace, uppercase ASCII only).
 */
export function isValidTwseSymbol(symbol: unknown): symbol is string {
  return typeof symbol === 'string' && TWSE_SYMBOL_REGEX.test(symbol);
}

/**
 * Trims and uppercases string input; returns the valid normalized symbol or null.
 * Rejects non-strings (including numbers, since numeric 0050 loses leading zeros)
 * and any input containing internal whitespace or invalid characters.
 */
export function normalizeTwseSymbol(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\r\n]/.test(raw)) return null;
  const trimmed = raw.trim().toUpperCase();
  return TWSE_SYMBOL_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * Parses a raw JSON string or pre-parsed object matching the `twse-premarket-brief`
 * `watchlist_YYYY-MM-DD.json` schema (`date`, `daytrade`, `swing`, `broker`, `dedup_codes`).
 * Never throws; returns `{ ok: false, error, ... }` on malformed input.
 */
export function parsePremarketWatchlist(input: string | unknown): ParsedWatchlistResult {
  let parsed: unknown = input;

  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch (err) {
      return {
        ok: false,
        date: null,
        entries: [],
        symbols: [],
        invalidSymbols: [],
        error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      date: null,
      entries: [],
      symbols: [],
      invalidSymbols: [],
      error: 'Watchlist payload must be a JSON object',
    };
  }

  const obj = parsed as Record<string, unknown>;
  const rawDate = obj['date'];
  const date =
    typeof rawDate === 'string' && DATE_REGEX.test(rawDate.trim())
      ? rawDate.trim()
      : null;

  const entryMap = new Map<string, ImportedWatchlistEntry>();
  const invalidSymbols: InvalidSymbolReport[] = [];

  for (const { field, source } of CATEGORY_FIELDS) {
    const value = obj[field];
    if (value === undefined || value === null) {
      continue;
    }
    if (!Array.isArray(value)) {
      invalidSymbols.push({
        raw: value,
        source,
        reason: 'expected_array',
      });
      continue;
    }

    const limit = Math.min(value.length, MAX_ITEMS_PER_CATEGORY);
    for (let i = 0; i < limit; i += 1) {
      const item: unknown = value[i];
      if (typeof item !== 'string') {
        invalidSymbols.push({
          raw: item,
          source,
          reason: 'not_a_string',
        });
        continue;
      }

      const normalized = normalizeTwseSymbol(item);
      if (normalized === null) {
        invalidSymbols.push({
          raw: item,
          source,
          reason: 'invalid_format',
        });
        continue;
      }

      const existing = entryMap.get(normalized);
      if (existing) {
        if (source !== 'dedup' && !existing.categories.includes(source)) {
          existing.categories.push(source);
        }
      } else {
        entryMap.set(normalized, {
          symbol: normalized,
          categories: [source],
          primaryCategory: source,
        });
      }
    }
  }

  const entries = Array.from(entryMap.values());
  const symbols = entries.map((e) => e.symbol);

  return {
    ok: true,
    date,
    entries,
    symbols,
    invalidSymbols,
  };
}
