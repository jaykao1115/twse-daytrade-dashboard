import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_FEE_DISCOUNT,
  DEFAULT_V6_GUARDRAILS,
  type AlertEvent,
  type DataSourceMode,
  type PulseWatchlistSnapshot,
  type TargetCondition,
  type TargetPriceRule,
  type TargetType,
  type V6Guardrails,
  type WatchlistCategory,
  type WatchlistItem,
} from '@twse/shared';
import {
  DEFAULT_TWSE_CATALOG,
  DEFAULT_WATCHLIST_SYMBOLS,
  getKnownStockName,
} from './providers/simulatedProvider.js';

export interface PersistedSettings {
  mode: DataSourceMode;
  feeDiscount: number;
  v6Guardrails: V6Guardrails;
}

export interface PersistedState {
  version: 1;
  settings: PersistedSettings;
  watchlist: WatchlistItem[];
  targets: TargetPriceRule[];
  alerts: AlertEvent[];
  pulseSyncedDate?: string | null;
}

export interface StoreOptions {
  /** File path for JSON persistence. Pass null for pure in-memory store (unit tests). */
  filePath?: string | null;
  /** Optional initial seed mode (defaults to 'demo'). */
  defaultMode?: DataSourceMode;
}

const MAX_ALERTS_RETAINED = 200;

function createDefaultState(defaultMode: DataSourceMode): PersistedState {
  const now = Date.now();
  const watchlist: WatchlistItem[] = DEFAULT_WATCHLIST_SYMBOLS.map((symbol, idx) => ({
    symbol,
    name: DEFAULT_TWSE_CATALOG[symbol]?.name ?? getKnownStockName(symbol),
    addedAt: now - (DEFAULT_WATCHLIST_SYMBOLS.length - idx) * 1000,
    category: idx < 4 ? 'daytrade' : 'manual',
  }));

  const targets: TargetPriceRule[] = [
    {
      id: 'seed-2330-breakout',
      symbol: '2330',
      type: 'breakout',
      condition: 'gte',
      targetPrice: 1060,
      enabled: true,
      note: '突破整數壓力關卡',
      triggeredAt: null,
      acknowledged: false,
      createdAt: now - 3000,
    },
    {
      id: 'seed-2330-sl',
      symbol: '2330',
      type: 'stop_loss',
      condition: 'lte',
      targetPrice: 1035,
      enabled: true,
      note: '跌破開盤支撐停損',
      triggeredAt: null,
      acknowledged: false,
      createdAt: now - 2500,
    },
    {
      id: 'seed-2317-entry',
      symbol: '2317',
      type: 'entry_long',
      condition: 'gte',
      targetPrice: 201,
      enabled: true,
      note: '站上 200 關卡偏多操作',
      triggeredAt: null,
      acknowledged: false,
      createdAt: now - 2000,
    },
    {
      id: 'seed-2603-tp',
      symbol: '2603',
      type: 'take_profit',
      condition: 'gte',
      targetPrice: 224,
      enabled: true,
      note: '波段前高停利觀察',
      triggeredAt: null,
      acknowledged: false,
      createdAt: now - 1500,
    },
  ];

  return {
    version: 1,
    settings: {
      mode: defaultMode,
      feeDiscount: DEFAULT_FEE_DISCOUNT,
      v6Guardrails: { ...DEFAULT_V6_GUARDRAILS },
    },
    watchlist,
    targets,
    alerts: [],
  };
}

export class DashboardStore {
  private readonly filePath: string | null;
  private state: PersistedState;

  constructor(options: StoreOptions = {}) {
    this.filePath = options.filePath === undefined ? null : options.filePath;
    const defaultMode = options.defaultMode ?? 'demo';
    this.state = this.loadFromDisk(defaultMode) ?? createDefaultState(defaultMode);
  }

  private loadFromDisk(defaultMode: DataSourceMode): PersistedState | null {
    if (!this.filePath) return null;
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!parsed || typeof parsed !== 'object') return null;

      const settings: PersistedSettings = {
        mode: parsed.settings?.mode === 'live' ? 'live' : defaultMode,
        feeDiscount:
          typeof parsed.settings?.feeDiscount === 'number' &&
          Number.isFinite(parsed.settings.feeDiscount) &&
          parsed.settings.feeDiscount >= 0
            ? parsed.settings.feeDiscount
            : DEFAULT_FEE_DISCOUNT,
        v6Guardrails: {
          ...DEFAULT_V6_GUARDRAILS,
          ...(parsed.settings?.v6Guardrails ?? {}),
        },
      };

      const watchlist = Array.isArray(parsed.watchlist) ? parsed.watchlist : [];
      const targets = Array.isArray(parsed.targets) ? parsed.targets : [];
      const alerts = Array.isArray(parsed.alerts) ? parsed.alerts : [];
      const pulseSyncedDate =
        typeof parsed.pulseSyncedDate === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.pulseSyncedDate)
          ? parsed.pulseSyncedDate
          : null;

      return {
        version: 1,
        settings,
        watchlist,
        targets,
        alerts,
        ...(pulseSyncedDate ? { pulseSyncedDate } : {}),
      };
    } catch {
      return null;
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      // Never write fugleApiKey anywhere — PersistedState contains only sanitized settings.
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Non-fatal persistence error; keep serving from memory.
    }
  }

  // ---- Settings ----

  getSettings(): PersistedSettings {
    return {
      mode: this.state.settings.mode,
      feeDiscount: this.state.settings.feeDiscount,
      v6Guardrails: { ...this.state.settings.v6Guardrails },
    };
  }

  updateSettings(patch: {
    mode?: DataSourceMode;
    feeDiscount?: number;
    v6Guardrails?: Partial<V6Guardrails>;
  }): PersistedSettings {
    if (patch.mode === 'demo' || patch.mode === 'live') {
      this.state.settings.mode = patch.mode;
    }
    if (
      typeof patch.feeDiscount === 'number' &&
      Number.isFinite(patch.feeDiscount) &&
      patch.feeDiscount >= 0 &&
      patch.feeDiscount <= 1
    ) {
      this.state.settings.feeDiscount = patch.feeDiscount;
    }
    if (patch.v6Guardrails && typeof patch.v6Guardrails === 'object') {
      this.state.settings.v6Guardrails = {
        ...this.state.settings.v6Guardrails,
        ...patch.v6Guardrails,
      };
    }
    this.persist();
    return this.getSettings();
  }

  // ---- Watchlist ----

  getWatchlist(): WatchlistItem[] {
    return this.state.watchlist.map((item) => ({ ...item }));
  }

  hasWatchlistSymbol(symbol: string): boolean {
    const upper = symbol.trim().toUpperCase();
    return this.state.watchlist.some((w) => w.symbol === upper);
  }

  addWatchlistItem(input: {
    symbol: string;
    name?: string;
    category?: WatchlistCategory;
    note?: string;
  }): WatchlistItem {
    const symbol = input.symbol.trim().toUpperCase();
    const item: WatchlistItem = {
      symbol,
      name: input.name?.trim() || getKnownStockName(symbol),
      addedAt: Date.now(),
      category: input.category ?? 'manual',
      ...(input.note !== undefined ? { note: input.note } : {}),
    };
    this.state.watchlist.push(item);
    this.persist();
    return { ...item };
  }

  removeWatchlistItem(symbol: string): boolean {
    const upper = symbol.trim().toUpperCase();
    const before = this.state.watchlist.length;
    this.state.watchlist = this.state.watchlist.filter((w) => w.symbol !== upper);
    const removed = this.state.watchlist.length < before;
    if (removed) {
      // Also remove orphan target rules for deleted symbol? Keep or remove?
      // Removing targets for a deleted symbol prevents ghost alerts on unwatched symbols.
      this.state.targets = this.state.targets.filter((t) => t.symbol !== upper);
      this.persist();
    }
    return removed;
  }

  // ---- Targets ----

  getTargets(symbol?: string): TargetPriceRule[] {
    const list = symbol
      ? this.state.targets.filter((t) => t.symbol === symbol.trim().toUpperCase())
      : this.state.targets;
    return list.map((t) => ({ ...t }));
  }

  getTargetById(id: string): TargetPriceRule | undefined {
    const found = this.state.targets.find((t) => t.id === id);
    return found ? { ...found } : undefined;
  }

  createTarget(input: {
    symbol: string;
    type: TargetType;
    condition: TargetCondition;
    targetPrice: number;
    enabled?: boolean;
    note?: string;
  }): TargetPriceRule {
    const rule: TargetPriceRule = {
      id: randomUUID(),
      symbol: input.symbol.trim().toUpperCase(),
      type: input.type,
      condition: input.condition,
      targetPrice: input.targetPrice,
      enabled: input.enabled ?? true,
      ...(input.note !== undefined ? { note: input.note } : {}),
      triggeredAt: null,
      acknowledged: false,
      createdAt: Date.now(),
    };
    this.state.targets.push(rule);
    this.persist();
    return { ...rule };
  }

  updateTarget(
    id: string,
    patch: {
      type?: TargetType;
      condition?: TargetCondition;
      targetPrice?: number;
      enabled?: boolean;
      note?: string;
      triggeredAt?: number | null;
      acknowledged?: boolean;
    },
  ): TargetPriceRule | null {
    const idx = this.state.targets.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const current = this.state.targets[idx]!;
    const updated: TargetPriceRule = {
      ...current,
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      ...(patch.condition !== undefined ? { condition: patch.condition } : {}),
      ...(patch.targetPrice !== undefined ? { targetPrice: patch.targetPrice } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.triggeredAt !== undefined ? { triggeredAt: patch.triggeredAt } : {}),
      ...(patch.acknowledged !== undefined ? { acknowledged: patch.acknowledged } : {}),
    };
    this.state.targets[idx] = updated;
    this.persist();
    return { ...updated };
  }

  replaceTargets(updatedRules: TargetPriceRule[]): void {
    this.state.targets = updatedRules.map((r) => ({ ...r }));
    this.persist();
  }

  deleteTarget(id: string): boolean {
    const before = this.state.targets.length;
    this.state.targets = this.state.targets.filter((t) => t.id !== id);
    const removed = this.state.targets.length < before;
    if (removed) this.persist();
    return removed;
  }

  // ---- Alerts ----

  getAlerts(): AlertEvent[] {
    return this.state.alerts.map((a) => ({ ...a }));
  }

  appendAlerts(events: AlertEvent[]): void {
    if (events.length === 0) return;
    // Newest first
    this.state.alerts = [...events.slice().reverse(), ...this.state.alerts].slice(
      0,
      MAX_ALERTS_RETAINED,
    );
    this.persist();
  }

  acknowledgeAlert(id: string): AlertEvent | null {
    const found = this.state.alerts.find((a) => a.id === id);
    if (!found) return null;
    found.acknowledged = true;
    this.persist();
    return { ...found };
  }

  clearAlerts(): void {
    this.state.alerts = [];
    this.persist();
  }

  // ---- TWSE Pulse Sync ----

  getPulseSyncedDate(): string | null {
    return this.state.pulseSyncedDate ?? null;
  }

  applyPulseSnapshot(snapshot: PulseWatchlistSnapshot): {
    tradingDate: string;
    watchlist: WatchlistItem[];
    targets: TargetPriceRule[];
  } {
    const now = Date.now();
    const len = snapshot.watchlist.length;
    this.state.watchlist = snapshot.watchlist.map((entry, idx) => ({
      symbol: entry.symbol,
      name: entry.name,
      addedAt: now - (len - idx) * 1000,
      category: idx < 4 ? 'daytrade' : 'manual',
      note: entry.note,
    }));
    this.state.targets = snapshot.targets.map((rule) => ({ ...rule }));
    this.state.pulseSyncedDate = snapshot.tradingDate;
    this.persist();
    return {
      tradingDate: snapshot.tradingDate,
      watchlist: this.getWatchlist(),
      targets: this.getTargets(),
    };
  }
}
