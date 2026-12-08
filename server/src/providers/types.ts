import type {
  DataSourceMode,
  FugleStatus,
  IntradayCandle,
  QuoteSnapshot,
  SimSpeed,
} from '@twse/shared';

export interface ProviderStatusEvent {
  mode: DataSourceMode;
  wsConnected: boolean;
  fugleStatus: FugleStatus;
}

export type QuoteListener = (quote: QuoteSnapshot) => void;
export type CandleListener = (symbol: string, candle: IntradayCandle) => void;
export type StatusListener = (status: ProviderStatusEvent) => void;

export interface MarketDataProvider {
  readonly mode: DataSourceMode;

  /** Start streaming / polling / simulation loop. Idempotent if already started. */
  start(): Promise<void>;

  /** Gracefully close sockets, clear timers, and stop emitting events. Idempotent. */
  stop(): Promise<void>;

  /** True between start() and stop(). */
  isRunning(): boolean;

  /** True when live upstream WS is authenticated & open, or simulator is active. */
  isConnected(): boolean;

  /** Replace the active watched symbol set (deduplicated, trimmed, uppercased). */
  setSymbols(symbols: string[]): Promise<void>;

  /** Add a single symbol to the active watched set. No-op if already present. */
  addSymbol(symbol: string, name?: string): Promise<void>;

  /** Remove a single symbol from the active watched set and release its WS slot if held. */
  removeSymbol(symbol: string): Promise<void>;

  /** Ordered list of currently tracked symbols. */
  getSymbols(): string[];

  /** Shallow copy of all latest quotes keyed by symbol. */
  getQuotes(): Record<string, QuoteSnapshot>;

  /** Latest quote snapshot for a single symbol, if available. */
  getQuote(symbol: string): QuoteSnapshot | undefined;

  /** Cached intraday 1m candles for a single symbol (ascending by `time`). */
  getCandles(symbol: string): IntradayCandle[];

  /** Map of all cached intraday candles keyed by symbol (used for WS `init`). */
  getAllCandles(): Record<string, IntradayCandle[]>;

  /** Optional on-demand candle refresh (used by FugleLiveProvider). */
  fetchCandles?(symbol: string): Promise<IntradayCandle[]>;

  /** Subscribe to normalized quote updates. Returns an unsubscribe disposer. */
  onQuote(listener: QuoteListener): () => void;

  /** Subscribe to 1m candle updates. Returns an unsubscribe disposer. */
  onCandle(listener: CandleListener): () => void;

  /** Subscribe to connection / rate-limit / error status changes. Returns an unsubscribe disposer. */
  onStatus(listener: StatusListener): () => void;

  /** Current Fugle status summary (safe to serialize; never contains raw API key). */
  getFugleStatus(): FugleStatus;
}

export interface SimulatedMarketController extends MarketDataProvider {
  setSimRunning(running: boolean): void;
  setSimSpeed(speed: SimSpeed): void;
  getSimState(): { simRunning: boolean; simSpeed: SimSpeed };
  reset(): void;
  triggerPrice(symbol: string, price: number): QuoteSnapshot | null;
}

/**
 * Mask a Fugle API key for safe display in API responses and UI.
 * Never returns the full key.
 */
export function maskApiKey(key: string | null | undefined): string | null {
  const trimmed = (key ?? '').trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length < 8) return '****';
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}
