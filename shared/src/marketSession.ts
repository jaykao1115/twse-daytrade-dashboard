import type {
  MarketPhase,
  MarketSessionInfo,
  MarketSessionOptions,
  NextSessionTransition,
  TaipeiTimeParts,
  V6DisciplinePhase,
} from './types.js';

/** Taiwan (Asia/Taipei) is permanently UTC+8 with no DST. */
export const TAIPEI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

const SEC_PRE_MARKET_START = 8 * 3600 + 30 * 60;      // 08:30:00 (30_600)
const SEC_CONTINUOUS_START = 9 * 3600;                 // 09:00:00 (32_400)
const SEC_ENTRY_CUTOFF = 10 * 3600 + 30 * 60;          // 10:30:00 (37_800)
const SEC_FORCE_EXIT_START = 13 * 3600 + 20 * 60;      // 13:20:00 (48_000)
const SEC_CLOSING_AUCTION_START = 13 * 3600 + 25 * 60; // 13:25:00 (48_300)
const SEC_MARKET_CLOSE = 13 * 3600 + 30 * 60;          // 13:30:00 (48_600)

const MAX_TRADING_DAY_SEARCH = 366;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function resolveUtcMs(now?: Date | number): number {
  const utcMs = now instanceof Date ? now.getTime() : (now ?? Date.now());
  if (typeof utcMs !== 'number' || !Number.isFinite(utcMs)) {
    throw new RangeError(`Invalid timestamp: ${String(now)}`);
  }
  return utcMs;
}

function taipeiWallToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  return Date.UTC(year, month - 1, day, hour, minute, second, 0) - TAIPEI_UTC_OFFSET_MS;
}

function isTradingCalendarDay(
  dayOfWeek: number,
  taipeiDateStr: string,
  holidays?: ReadonlySet<string>,
): boolean {
  if (dayOfWeek === 0 || dayOfWeek === 6) return false;
  if (holidays?.has(taipeiDateStr)) return false;
  return true;
}

/**
 * Extracts deterministic Asia/Taipei (UTC+8) calendar and clock components
 * without relying on host OS timezone or Intl tzdata.
 */
export function getTaipeiTimeParts(now?: Date | number): TaipeiTimeParts {
  const utcMs = resolveUtcMs(now);
  const shifted = new Date(utcMs + TAIPEI_UTC_OFFSET_MS);

  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const secondsOfDay = hour * 3600 + minute * 60 + second;

  const taipeiDateStr = `${year}-${pad2(month)}-${pad2(day)}`;
  const taipeiTimeStr = `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

  return {
    year,
    month,
    day,
    dayOfWeek,
    hour,
    minute,
    second,
    secondsOfDay,
    taipeiDateStr,
    taipeiTimeStr,
  };
}

/**
 * Returns true if the Taipei date for `now` is a weekday (Mon–Fri) and not in `options.holidays`.
 */
export function isTradingDay(
  now?: Date | number,
  options?: MarketSessionOptions,
): boolean {
  const parts = getTaipeiTimeParts(now);
  return isTradingCalendarDay(parts.dayOfWeek, parts.taipeiDateStr, options?.holidays);
}

/**
 * Formats a non-negative duration in seconds as `HH:mm:ss` (hours >= 100 keep full digits).
 */
export function formatCountdown(totalSeconds: number): string {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '00:00:00';
  }
  const s = Math.floor(totalSeconds);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
}

function buildTransition(
  nextPhase: MarketPhase,
  label: string,
  targetTimestampMs: number,
  utcMs: number,
): NextSessionTransition {
  const targetParts = getTaipeiTimeParts(targetTimestampMs);
  const secondsUntil = Math.max(0, Math.ceil((targetTimestampMs - utcMs) / 1000));
  return {
    nextPhase,
    label,
    targetTimestampMs,
    targetTaipeiDateStr: targetParts.taipeiDateStr,
    targetTaipeiTimeStr: targetParts.taipeiTimeStr,
    secondsUntil,
    countdownStr: formatCountdown(secondsUntil),
  };
}

function findNextTradingDayPreMarket(
  parts: TaipeiTimeParts,
  utcMs: number,
  holidays?: ReadonlySet<string>,
): NextSessionTransition {
  for (let dayOffset = 1; dayOffset <= MAX_TRADING_DAY_SEARCH; dayOffset += 1) {
    const candidateMs = taipeiWallToUtcMs(
      parts.year,
      parts.month,
      parts.day + dayOffset,
      8,
      30,
      0,
    );
    const candidateParts = getTaipeiTimeParts(candidateMs);
    if (isTradingCalendarDay(candidateParts.dayOfWeek, candidateParts.taipeiDateStr, holidays)) {
      return buildTransition('PRE_MARKET', '盤前試撮', candidateMs, utcMs);
    }
  }
  // Safety fallback if caller passed a holiday set blocking an entire year
  const fallbackMs = taipeiWallToUtcMs(parts.year, parts.month, parts.day + 1, 8, 30, 0);
  return buildTransition('PRE_MARKET', '盤前試撮', fallbackMs, utcMs);
}

/**
 * Evaluates the current TWSE market session phase, v6 day-trading discipline window,
 * and exact countdown to the next session transition.
 */
export function getMarketSession(
  now?: Date | number,
  options?: MarketSessionOptions,
): MarketSessionInfo {
  const utcMs = resolveUtcMs(now);
  const parts = getTaipeiTimeParts(utcMs);
  const tradingDay = isTradingCalendarDay(
    parts.dayOfWeek,
    parts.taipeiDateStr,
    options?.holidays,
  );
  const sec = parts.secondsOfDay;

  let phase: MarketPhase;
  let label: string;
  let nextTransition: NextSessionTransition;

  if (!tradingDay) {
    phase = 'CLOSED';
    label = '休市';
    nextTransition = findNextTradingDayPreMarket(parts, utcMs, options?.holidays);
  } else if (sec < SEC_PRE_MARKET_START) {
    phase = 'CLOSED';
    label = '休市';
    const targetMs = taipeiWallToUtcMs(parts.year, parts.month, parts.day, 8, 30, 0);
    nextTransition = buildTransition('PRE_MARKET', '盤前試撮', targetMs, utcMs);
  } else if (sec < SEC_CONTINUOUS_START) {
    phase = 'PRE_MARKET';
    label = '盤前試撮';
    const targetMs = taipeiWallToUtcMs(parts.year, parts.month, parts.day, 9, 0, 0);
    nextTransition = buildTransition('CONTINUOUS', '盤中交易', targetMs, utcMs);
  } else if (sec < SEC_CLOSING_AUCTION_START) {
    phase = 'CONTINUOUS';
    label = '盤中交易';
    const targetMs = taipeiWallToUtcMs(parts.year, parts.month, parts.day, 13, 25, 0);
    nextTransition = buildTransition('CLOSING_AUCTION', '收盤試撮', targetMs, utcMs);
  } else if (sec < SEC_MARKET_CLOSE) {
    phase = 'CLOSING_AUCTION';
    label = '收盤試撮';
    const targetMs = taipeiWallToUtcMs(parts.year, parts.month, parts.day, 13, 30, 0);
    nextTransition = buildTransition('CLOSED', '已收盤', targetMs, utcMs);
  } else {
    phase = 'CLOSED';
    label = '已收盤';
    nextTransition = findNextTradingDayPreMarket(parts, utcMs, options?.holidays);
  }

  const isMarketOpen = phase === 'CONTINUOUS' || phase === 'CLOSING_AUCTION';
  const isEntryWindowOpen =
    tradingDay && sec >= SEC_CONTINUOUS_START && sec < SEC_ENTRY_CUTOFF;
  const isPastEntryCutoff =
    tradingDay && sec >= SEC_ENTRY_CUTOFF && sec < SEC_MARKET_CLOSE;
  const isForceExitWarning =
    tradingDay && sec >= SEC_FORCE_EXIT_START && sec < SEC_MARKET_CLOSE;

  let v6Phase: V6DisciplinePhase;
  let v6Label: string;
  if (!tradingDay || sec >= SEC_MARKET_CLOSE) {
    v6Phase = 'MARKET_CLOSED';
    v6Label = '休市';
  } else if (sec < SEC_CONTINUOUS_START) {
    v6Phase = 'BEFORE_OPEN';
    v6Label = '開盤前';
  } else if (sec < SEC_ENTRY_CUTOFF) {
    v6Phase = 'ENTRY_WINDOW';
    v6Label = '可進場時段';
  } else if (sec < SEC_FORCE_EXIT_START) {
    v6Phase = 'NO_NEW_ENTRY';
    v6Label = '禁止新進場 (10:30後)';
  } else {
    v6Phase = 'FORCE_EXIT_WARNING';
    v6Label = '強制平倉警戒 (13:20後)';
  }

  return {
    phase,
    label,
    v6Phase,
    v6Label,
    isTradingDay: tradingDay,
    isMarketOpen,
    isEntryWindowOpen,
    isPastEntryCutoff,
    isForceExitWarning,
    taipeiTimeStr: parts.taipeiTimeStr,
    taipeiDateStr: parts.taipeiDateStr,
    dayOfWeek: parts.dayOfWeek,
    timestamp: utcMs,
    nextTransition,
  };
}
