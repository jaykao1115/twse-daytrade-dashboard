import { describe, expect, it } from 'vitest';
import {
  isValidTwseSymbol,
  normalizeTwseSymbol,
  parsePremarketWatchlist,
} from '@twse/shared';

describe('F5: watchlistImport — TWSE Symbol Validation & Premarket Watchlist Parser', () => {
  describe('isValidTwseSymbol & normalizeTwseSymbol', () => {
    it('accepts valid 4-digit stocks, ETFs, leveraged/inverse/bond ETFs, preferred stocks, ETNs, and TDRs', () => {
      const valid = [
        '1101',
        '2330',
        '2317',
        '6770',
        '8069',
        '0050',
        '0056',
        '00878',
        '00919',
        '00929',
        '006208',
        '00631L',
        '00632R',
        '00679B',
        '00635U',
        '2881A',
        '2882B',
        '020000',
        '9103',
        '911608',
      ];
      for (const sym of valid) {
        expect(isValidTwseSymbol(sym)).toBe(true);
        expect(normalizeTwseSymbol(sym)).toBe(sym);
      }
    });

    it('normalizes trimmed/lowercase inputs in normalizeTwseSymbol while rejecting them in strict isValidTwseSymbol', () => {
      expect(isValidTwseSymbol(' 00631l ')).toBe(false);
      expect(isValidTwseSymbol('00631l')).toBe(false);
      expect(isValidTwseSymbol(' 2330 ')).toBe(false);
      expect(normalizeTwseSymbol(' 00631l ')).toBe('00631L');
      expect(normalizeTwseSymbol(' 2881a ')).toBe('2881A');
      expect(normalizeTwseSymbol('  2330  ')).toBe('2330');
    });

    it('strictly rejects invalid, whitespace-embedded, non-string, XSS, and SQLi inputs', () => {
      const invalid: unknown[] = [
        '',
        '   ',
        '233',
        '0000',
        '23300',
        '1234567',
        'AAPL',
        '23 30',
        '2330\n',
        "2330' OR '1'='1",
        '2330; DROP TABLE stocks;',
        '<script>alert(1)</script>',
        2330,
        null,
        undefined,
        {},
        [],
      ];
      for (const bad of invalid) {
        expect(isValidTwseSymbol(bad)).toBe(false);
        expect(normalizeTwseSymbol(bad)).toBeNull();
      }
    });
  });

  describe('parsePremarketWatchlist', () => {
    const sampleWatchlist = {
      date: '2026-12-02',
      swing: ['2344', '2313', '1802', '6770', '3231'],
      daytrade: ['2344', '2313', '1802', '6770', '2615'],
      broker: [],
      dedup_codes: ['2344', '2313', '1802', '6770', '3231', '2615'],
    };

    it('parses real watchlist_YYYY-MM-DD.json from both string and object with priority deduplication and multi-category membership', () => {
      for (const input of [sampleWatchlist, JSON.stringify(sampleWatchlist)]) {
        const res = parsePremarketWatchlist(input);
        expect(res.ok).toBe(true);
        expect(res.date).toBe('2026-12-02');
        expect(res.invalidSymbols).toEqual([]);
        // Priority order: daytrade first, then remaining swing
        expect(res.symbols).toEqual(['2344', '2313', '1802', '6770', '2615', '3231']);

        const entry2344 = res.entries.find((e) => e.symbol === '2344');
        expect(entry2344).toEqual({
          symbol: '2344',
          categories: ['daytrade', 'swing'],
          primaryCategory: 'daytrade',
        });

        const entry3231 = res.entries.find((e) => e.symbol === '3231');
        expect(entry3231).toEqual({
          symbol: '3231',
          categories: ['swing'],
          primaryCategory: 'swing',
        });
      }
    });

    it('handles dedup_codes-only payloads', () => {
      const res = parsePremarketWatchlist({ dedup_codes: ['2330', '0050'] });
      expect(res.ok).toBe(true);
      expect(res.date).toBeNull();
      expect(res.entries).toEqual([
        { symbol: '2330', categories: ['dedup'], primaryCategory: 'dedup' },
        { symbol: '0050', categories: ['dedup'], primaryCategory: 'dedup' },
      ]);
    });

    it('reports invalid symbols and non-string items while keeping valid ones', () => {
      const res = parsePremarketWatchlist({
        date: '2026-12-07',
        daytrade: ['2330', '<script>', 2317, '00631l'],
      });
      expect(res.ok).toBe(true);
      expect(res.symbols).toEqual(['2330', '00631L']);
      expect(res.invalidSymbols).toEqual([
        { raw: '<script>', source: 'daytrade', reason: 'invalid_format' },
        { raw: 2317, source: 'daytrade', reason: 'not_a_string' },
      ]);
    });

    it('handles non-array category fields and invalid date gracefully', () => {
      const res = parsePremarketWatchlist({
        date: 'not-a-date',
        daytrade: '2330',
        swing: ['2317'],
      });
      expect(res.ok).toBe(true);
      expect(res.date).toBeNull();
      expect(res.symbols).toEqual(['2317']);
      expect(res.invalidSymbols).toEqual([
        { raw: '2330', source: 'daytrade', reason: 'expected_array' },
      ]);
    });

    it('returns ok=false with error message on malformed JSON or non-object payloads without throwing', () => {
      for (const bad of ['{bad json', '[]', 'null', null, 42, ['2330']]) {
        const res = parsePremarketWatchlist(bad);
        expect(res.ok).toBe(false);
        expect(res.error).toBeTruthy();
        expect(res.entries).toEqual([]);
        expect(res.symbols).toEqual([]);
      }
    });
  });
});
