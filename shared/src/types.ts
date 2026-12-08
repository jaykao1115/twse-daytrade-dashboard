// ============================================================================
// Core Primitives & Market Data (PROJECT.md § Interface Contracts §2)
// ============================================================================

export type DataSourceMode = 'demo' | 'live';
export type SimSpeed = 1 | 2 | 5;

export type TargetType =
  | 'entry_long'
  | 'entry_short'
  | 'take_profit'
  | 'stop_loss'
  | 'breakout'
  | 'breakdown'
  | 'custom';

export type TargetCondition = 'gte' | 'lte';
export type TargetStatus = 'WATCHING' | 'NEAR' | 'TRIGGERED';

export type TradeDirection = 'long' | 'short';
export type TradeSide = TradeDirection;

export type WatchlistSourceCategory = 'daytrade' | 'swing' | 'broker' | 'dedup';
export type WatchlistCategory = WatchlistSourceCategory | 'manual';

export interface OrderBookLevel {
  price: number;
  size: number;
  /** True when price === 0 (market-order level in Taiwan 5-level book). */
  isMarketOrder?: boolean;
}

export interface QuoteSnapshot {
  symbol: string;
  name: string;
  referencePrice: number;
  limitUpPrice: number;
  limitDownPrice: number;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  lastPrice: number;
  closePrice: number | null;
  /** Volume-Weighted Average Price (VWAP). */
  avgPrice: number;
  change: number;
  changePercent: number;
  /** Cumulative volume in whole lots (張). */
  volume: number;
  lastSize: number;
  /** Up to 5 bid levels (best bid first). */
  bids: OrderBookLevel[];
  /** Up to 5 ask levels (best ask first). */
  asks: OrderBookLevel[];
  totalBidVolume?: number;
  totalAskVolume?: number;
  isTrial: boolean;
  isLimitUp: boolean;
  isLimitDown: boolean;
  isHalted?: boolean;
  canDayTrade?: boolean;
  source: DataSourceMode;
  /** Unix timestamp in milliseconds (Fugle µs converted via Math.floor(us / 1000)). */
  timestamp: number;
}

export interface IntradayCandle {
  /** Unix timestamp in milliseconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  average: number;
}

export interface TargetPriceRule {
  id: string;
  symbol: string;
  type: TargetType;
  condition: TargetCondition;
  targetPrice: number;
  enabled: boolean;
  note?: string;
  triggeredAt?: number | null;
  acknowledged?: boolean;
  createdAt: number;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  symbol: string;
  name: string;
  type: TargetType;
  condition: TargetCondition;
  targetPrice: number;
  triggerPrice: number;
  timestamp: number;
  acknowledged: boolean;
  note?: string;
}

export interface WatchlistItem {
  symbol: string;
  name: string;
  addedAt: number;
  category?: WatchlistCategory;
  note?: string;
}

export interface FugleStatus {
  configured: boolean;
  wsSlotsUsed: number;
  /** 5 on Fugle MarketData Free tier. */
  wsSlotsMax: number;
  rateLimitRemaining: number | null;
  lastError: string | null;
}

// ============================================================================
// F1 — TWSE Tick & ±10% Daily Limit Types
// ============================================================================

export type TickSnapMode = 'nearest' | 'floor' | 'ceil';
export type SnapMode = TickSnapMode;
export type PriceFormatMode = 'fixed2' | 'tier';

export interface TwseTickTier {
  readonly minPrice: number;
  readonly maxPrice: number;
  readonly tickSize: number;
  readonly minCents: number;
  readonly maxCents: number;
  readonly tickCents: number;
  readonly startIndex: number;
}

export interface DailyPriceLimits {
  readonly referencePrice: number;
  readonly limitUp: number;
  readonly limitDown: number;
}

// ============================================================================
// F2 — Taipei Market Session & v6 Clock Types
// ============================================================================

export type MarketPhase =
  | 'PRE_MARKET'
  | 'CONTINUOUS'
  | 'CLOSING_AUCTION'
  | 'CLOSED';

export type MarketSessionPhase = MarketPhase;

export type V6DisciplinePhase =
  | 'BEFORE_OPEN'
  | 'ENTRY_WINDOW'
  | 'NO_NEW_ENTRY'
  | 'FORCE_EXIT_WARNING'
  | 'MARKET_CLOSED';

export interface TaipeiTimeParts {
  readonly year: number;
  /** 1..12 */
  readonly month: number;
  /** 1..31 */
  readonly day: number;
  /** 0 (Sun) .. 6 (Sat) */
  readonly dayOfWeek: number;
  /** 0..23 */
  readonly hour: number;
  /** 0..59 */
  readonly minute: number;
  /** 0..59 */
  readonly second: number;
  /** 0..86399 */
  readonly secondsOfDay: number;
  /** YYYY-MM-DD */
  readonly taipeiDateStr: string;
  /** HH:mm:ss */
  readonly taipeiTimeStr: string;
}

export interface NextSessionTransition {
  readonly nextPhase: MarketPhase;
  /** '盤前試撮' | '盤中交易' | '收盤試撮' | '已收盤' */
  readonly label: string;
  /** Unix timestamp in milliseconds (UTC). */
  readonly targetTimestampMs: number;
  readonly targetTaipeiDateStr: string;
  readonly targetTaipeiTimeStr: string;
  /** Math.ceil(msUntil / 1000), >= 0 */
  readonly secondsUntil: number;
  /** HH:mm:ss */
  readonly countdownStr: string;
}

export interface MarketSessionInfo {
  readonly phase: MarketPhase;
  /** '盤前試撮' | '盤中交易' | '收盤試撮' | '已收盤' | '休市' */
  readonly label: string;
  readonly v6Phase: V6DisciplinePhase;
  readonly v6Label: string;
  readonly isTradingDay: boolean;
  /** True during CONTINUOUS or CLOSING_AUCTION. */
  readonly isMarketOpen: boolean;
  /** True during 09:00:00 <= t < 10:30:00 on a trading day. */
  readonly isEntryWindowOpen: boolean;
  /** True during 10:30:00 <= t < 13:30:00 on a trading day. */
  readonly isPastEntryCutoff: boolean;
  /** True during 13:20:00 <= t < 13:30:00 on a trading day. */
  readonly isForceExitWarning: boolean;
  /** HH:mm:ss */
  readonly taipeiTimeStr: string;
  /** YYYY-MM-DD */
  readonly taipeiDateStr: string;
  /** 0..6 */
  readonly dayOfWeek: number;
  /** Input Unix timestamp in milliseconds. */
  readonly timestamp: number;
  readonly nextTransition: NextSessionTransition;
}

export interface MarketSessionOptions {
  /** 'YYYY-MM-DD' holiday dates in Asia/Taipei calendar. */
  readonly holidays?: ReadonlySet<string>;
}

// ============================================================================
// F3 — Multi-Target Price Evaluation Engine Types
// ============================================================================

export interface TargetEvaluationOptions {
  /** Percentage distance threshold for NEAR status (default: 0.5, i.e. 0.5%). */
  nearPctThreshold?: number;
  /** Absolute TWSE tick distance threshold for NEAR status (default: 3). */
  nearTicksThreshold?: number;
}

export interface PriceLimits {
  limitDownPrice: number;
  limitUpPrice: number;
}

export interface OutOfLimitCheckResult {
  withinLimits: boolean;
  reason?: 'above_limit_up' | 'below_limit_down' | 'invalid_price' | 'invalid_limits';
  limitDownPrice: number;
  limitUpPrice: number;
}

export interface TargetEvaluation {
  rule: TargetPriceRule;
  /** targetPrice - lastPrice (rounded to 2 decimals; 0 if invalid price). */
  distanceTwd: number;
  /** ((targetPrice - lastPrice) / lastPrice) * 100 (0 if invalid price). */
  distancePct: number;
  /** Signed exact TWSE tick count from lastPrice to targetPrice. */
  distanceTicks: number;
  /** Math.abs(distanceTicks). */
  absDistanceTicks: number;
  /** 'TRIGGERED' | 'NEAR' | 'WATCHING'. Disabled rules are always 'WATCHING'. */
  status: TargetStatus;
  /** True iff rule.enabled && price satisfies rule.condition. */
  isConditionMet: boolean;
  /** Populated when PriceLimits are supplied (e.g. from QuoteSnapshot). */
  isOutOfLimits?: boolean;
}

export interface AlertTransitionOptions {
  /** Evaluation timestamp in Unix ms (default: quote.timestamp). */
  nowMs?: number;
  /** Minimum ms between repeated alerts for the same rule after re-arm (default: 0). */
  cooldownMs?: number;
  /** If true, do not trigger alerts while quote.isTrial === true (default: false). */
  ignoreTrialQuotes?: boolean;
  /** If true, auto-clear triggeredAt when condition ceases to be met (default: false). */
  autoRearmOnRetreat?: boolean;
  /** Previous tick's condition-met state by rule.id (for pure edge tracking). */
  previousMetByRuleId?: Readonly<Record<string, boolean>>;
  /** Last alert Unix ms by rule.id (enforces cooldownMs even after manual re-arm). */
  lastAlertAtByRuleId?: Readonly<Record<string, number>>;
  /** Deterministic ID factory for testing (default: `${rule.id}_${timestamp}`). */
  idGenerator?: (rule: TargetPriceRule, timestamp: number) => string;
}

export interface AlertTransitionResult {
  newAlerts: AlertEvent[];
  /** New array of rules; triggered rules are cloned with updated triggeredAt. */
  updatedRules: TargetPriceRule[];
  nextMetByRuleId: Record<string, boolean>;
  nextLastAlertAtByRuleId: Record<string, number>;
}

// ============================================================================
// F4 — Day-Trade P&L & v6 Risk Guardrails Types
// ============================================================================

export interface DayTradePnLInput {
  direction: TradeDirection;
  entryPrice: number;
  exitPrice: number;
  /** Whole lots (張, 1 張 = 1000 shares); must be positive integer >= 1. */
  lots: number;
  /** Default: 0.28 (2.8折). Must be >= 0. */
  feeDiscount?: number;
  /** Default: 20 TWD per leg. Must be >= 0. */
  minFee?: number;
  /** Default: true (0.15% STT); false => 0.30% STT. */
  isDayTrade?: boolean;
  /** Default: false; true overrides stock STT to 0.10%. */
  isEtf?: boolean;
}

export interface DayTradePnLResult {
  direction: TradeDirection;
  lots: number;
  shares: number;
  buyPrice: number;
  sellPrice: number;
  buyValue: number;
  sellValue: number;
  entryNotional: number;
  buyFee: number;
  sellFee: number;
  taxRate: number;
  tax: number;
  grossPnL: number;
  totalCost: number;
  netPnL: number;
  grossRoiPct: number;
  netRoiPct: number;
  breakevenPriceRaw: number;
  breakevenPrice: number;
}

export interface NetRiskRewardInput {
  direction: TradeDirection;
  entryPrice: number;
  takeProfitPrice: number;
  stopLossPrice: number;
  lots: number;
  feeDiscount?: number;
  minFee?: number;
  isDayTrade?: boolean;
  isEtf?: boolean;
}

export interface NetRiskRewardResult {
  valid: boolean;
  invalidReason?: string;
  rewardNet: number;
  riskNet: number;
  netRR: number | null;
  stopLossPct: number;
  takeProfitPct: number;
  takeProfitPnL: DayTradePnLResult;
  stopLossPnL: DayTradePnLResult;
}

export interface V6Guardrails {
  maxPriceTwd: number;
  maxStopLossPct: number;
  minNetRR: number;
  maxLotsPerTrade: number;
  buyLimitTwd: number;
  entryBeforeTaipei: string;
  forceExitFromTaipei: string;
  intradayDrawdownStopBuyPct: number;
  consecutiveStopLossStopBuyCount: number;
}

export const DEFAULT_V6_GUARDRAILS: Readonly<V6Guardrails> = {
  maxPriceTwd: 300,
  maxStopLossPct: 3.0,
  minNetRR: 1.5,
  maxLotsPerTrade: 1,
  buyLimitTwd: 300_000,
  entryBeforeTaipei: '10:30',
  forceExitFromTaipei: '13:20',
  intradayDrawdownStopBuyPct: 1.5,
  consecutiveStopLossStopBuyCount: 2,
};

export type GuardrailRuleCode =
  | 'MAX_PRICE'
  | 'MAX_LOTS'
  | 'BUY_LIMIT'
  | 'STOP_LOSS_PCT'
  | 'MIN_NET_RR'
  | 'ENTRY_CUTOFF'
  | 'FORCE_EXIT_WINDOW'
  | 'CIRCUIT_BREAKER_DRAWDOWN'
  | 'CIRCUIT_BREAKER_CONSECUTIVE_SL';

export interface GuardrailIssue {
  code: GuardrailRuleCode;
  severity: 'violation' | 'warning';
  message: string;
  actual: number | string;
  limit: number | string;
}

export interface V6GuardrailCheckInput {
  entryPrice: number;
  lots: number;
  stopLossPct?: number | null;
  netRR?: number | null;
  taipeiTimeHHMM?: string;
  intradayDrawdownPct?: number;
  consecutiveStopLosses?: number;
  guardrails?: Partial<V6Guardrails>;
}

export interface V6GuardrailResult {
  passed: boolean;
  buyBlocked: boolean;
  circuitBreakerTriggered: boolean;
  forceExitActive: boolean;
  violations: GuardrailIssue[];
  warnings: GuardrailIssue[];
}

// ============================================================================
// F5 — Premarket Watchlist JSON Parser Types
// ============================================================================

export interface ImportedWatchlistEntry {
  symbol: string;
  /** All non-dedup categories this symbol appeared in (or ['dedup'] if only in dedup_codes). */
  categories: WatchlistSourceCategory[];
  /** Highest-priority category: daytrade > swing > broker > dedup. */
  primaryCategory: WatchlistSourceCategory;
}

export interface InvalidSymbolReport {
  raw: unknown;
  source: WatchlistSourceCategory;
  reason: 'not_a_string' | 'invalid_format' | 'expected_array';
}

export interface ParsedWatchlistResult {
  ok: boolean;
  date: string | null;
  entries: ImportedWatchlistEntry[];
  /** Deduplicated valid symbols in priority order (daytrade → swing → broker → dedup). */
  symbols: string[];
  invalidSymbols: InvalidSymbolReport[];
  error?: string;
}

// ============================================================================
// REST API Request & Response DTOs (PROJECT.md § Interface Contracts §3)
// ============================================================================

export interface HealthResponse {
  status: 'ok';
  mode: DataSourceMode;
  wsConnected: boolean;
  uptimeMs: number;
  fugle: FugleStatus;
}

export interface AppConfigResponse {
  mode: DataSourceMode;
  fugleKeyConfigured: boolean;
  fugleKeyMasked: string | null;
  simRunning: boolean;
  simSpeed: SimSpeed;
  feeDiscount: number;
  v6Guardrails: V6Guardrails;
}

export interface UpdateConfigRequest {
  mode?: DataSourceMode;
  fugleApiKey?: string;
  feeDiscount?: number;
  v6Guardrails?: Partial<V6Guardrails>;
}

export interface WatchlistResponse {
  items: WatchlistItem[];
}

export interface AddWatchlistRequest {
  symbol: string;
  name?: string;
  category?: WatchlistCategory;
  note?: string;
}

export interface AddWatchlistResponse {
  item: WatchlistItem;
}

export interface DeleteWatchlistResponse {
  deleted: true;
  symbol: string;
}

export interface ImportWatchlistResponse {
  added: string[];
  skipped: string[];
  items: WatchlistItem[];
}

export interface TargetsResponse {
  targets: TargetPriceRule[];
}

export interface CreateTargetRequest {
  symbol: string;
  type: TargetType;
  condition: TargetCondition;
  targetPrice: number;
  enabled?: boolean;
  note?: string;
}

export interface UpdateTargetRequest {
  type?: TargetType;
  condition?: TargetCondition;
  targetPrice?: number;
  enabled?: boolean;
  note?: string;
  triggeredAt?: number | null;
  acknowledged?: boolean;
}

export interface TargetResponse {
  target: TargetPriceRule;
}

export interface DeleteTargetResponse {
  deleted: true;
  id: string;
}

export interface QuotesResponse {
  mode: DataSourceMode;
  quotes: Record<string, QuoteSnapshot>;
}

export interface CandlesResponse {
  symbol: string;
  candles: IntradayCandle[];
}

export interface AlertsResponse {
  alerts: AlertEvent[];
}

export interface AlertResponse {
  alert: AlertEvent;
}

export interface ClearAlertsResponse {
  cleared: true;
}

export interface SimControlRequest {
  running?: boolean;
  speed?: SimSpeed;
  reset?: boolean;
}

export interface SimControlResponse {
  simRunning: boolean;
  simSpeed: SimSpeed;
}

export interface SimTriggerPriceRequest {
  symbol: string;
  price: number;
}

export interface SimTriggerPriceResponse {
  quote: QuoteSnapshot;
  triggeredAlerts: AlertEvent[];
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  details?: unknown;
}

// ============================================================================
// WebSocket Message Contracts (PROJECT.md § Interface Contracts §4)
// ============================================================================

export type ServerToClientMessage =
  | {
      type: 'init';
      mode: DataSourceMode;
      quotes: Record<string, QuoteSnapshot>;
      candles: Record<string, IntradayCandle[]>;
      watchlist: WatchlistItem[];
      targets: TargetPriceRule[];
      alerts: AlertEvent[];
      simRunning: boolean;
      simSpeed: SimSpeed;
      fugleStatus: FugleStatus;
    }
  | { type: 'quote'; data: QuoteSnapshot }
  | { type: 'candle'; symbol: string; data: IntradayCandle }
  | { type: 'alert'; data: AlertEvent }
  | {
      type: 'status';
      mode: DataSourceMode;
      wsConnected: boolean;
      simRunning: boolean;
      simSpeed: SimSpeed;
      fugleStatus: FugleStatus;
    }
  | { type: 'pong'; time: number };

export type ClientToServerMessage =
  | { type: 'subscribe'; symbols: string[] }
  | { type: 'ping' };
