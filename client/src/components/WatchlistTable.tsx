import { useMemo, useState, type FormEvent } from 'react';
import {
  evaluateTargetsForQuote,
  formatTwsePrice,
  type PulseSyncMeta,
  type QuoteSnapshot,
  type TargetEvaluation,
  type TargetPriceRule,
  type WatchlistItem,
} from '@twse/shared';
import { Plus, RefreshCw, Search, Target, Trash2 } from 'lucide-react';
import {
  formatConditionSymbol,
  getPriceColorClass,
  getTargetStatusMeta,
  TARGET_TYPE_STYLES,
} from '../utils/targetStyles';

export interface PulseSyncActionResult {
  applied: boolean;
  tradingDate: string | null;
  watchlistCount: number;
  targetCount: number;
}

export interface WatchlistTableProps {
  watchlist: WatchlistItem[];
  quotes: Record<string, QuoteSnapshot>;
  targets: TargetPriceRule[];
  selectedSymbol: string;
  flashingSymbols: Record<string, number>;
  pulseMeta?: PulseSyncMeta;
  onSelectSymbol: (symbol: string) => void;
  onAddSymbol: (symbol: string) => Promise<void>;
  onRemoveSymbol: (symbol: string) => Promise<void>;
  onSyncPulse?: () => Promise<PulseSyncActionResult>;
}

type StatusFilter = 'all' | 'TRIGGERED' | 'NEAR' | 'has_targets';

function pickPrimaryEvaluation(evals: TargetEvaluation[]): TargetEvaluation | null {
  if (evals.length === 0) return null;
  const enabled = evals.filter((e) => e.rule.enabled);
  const pool = enabled.length > 0 ? enabled : evals;
  const rank = { TRIGGERED: 0, NEAR: 1, WATCHING: 2 } as const;
  return [...pool].sort((a, b) => {
    const r = rank[a.status] - rank[b.status];
    if (r !== 0) return r;
    return Math.abs(a.distancePct) - Math.abs(b.distancePct);
  })[0] ?? null;
}

export function WatchlistTable({
  watchlist,
  quotes,
  targets,
  selectedSymbol,
  flashingSymbols,
  pulseMeta,
  onSelectSymbol,
  onAddSymbol,
  onRemoveSymbol,
  onSyncPulse,
}: WatchlistTableProps) {
  const [newSymbol, setNewSymbol] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [syncingPulse, setSyncingPulse] = useState(false);
  const [pulseNotice, setPulseNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const handleSyncPulse = async () => {
    if (!onSyncPulse || syncingPulse) return;
    setSyncingPulse(true);
    setAddError(null);
    setPulseNotice(null);
    try {
      const res = await onSyncPulse();
      if (res.applied) {
        setPulseNotice(
          `已同步 TWSE Pulse${res.tradingDate ? ` (${res.tradingDate})` : ''}：${res.watchlistCount} 檔潛力股 / ${res.targetCount} 組目標價`,
        );
      } else {
        setPulseNotice('目前無法取得最新 TWSE Pulse 快照，保留現有觀察清單');
      }
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '同步 TWSE Pulse 失敗');
    } finally {
      setSyncingPulse(false);
    }
  };

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newSymbol.trim().toUpperCase();
    if (!cleaned) return;
    setAddError(null);
    setAdding(true);
    try {
      await onAddSymbol(cleaned);
      setNewSymbol('');
      onSelectSymbol(cleaned);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '新增失敗');
    } finally {
      setAdding(false);
    }
  };

  const rows = useMemo(() => {
    const qLower = searchQuery.trim().toLowerCase();
    return watchlist
      .map((item) => {
        const quote = quotes[item.symbol];
        const symTargets = targets.filter((t) => t.symbol === item.symbol);
        const evals = quote ? evaluateTargetsForQuote(symTargets, quote) : [];
        const primary = pickPrimaryEvaluation(evals);
        return { item, quote, symTargets, evals, primary };
      })
      .filter(({ item, evals }) => {
        if (qLower) {
          const hit =
            item.symbol.toLowerCase().includes(qLower) ||
            item.name.toLowerCase().includes(qLower);
          if (!hit) return false;
        }
        if (statusFilter === 'TRIGGERED') {
          return evals.some((e) => e.status === 'TRIGGERED');
        }
        if (statusFilter === 'NEAR') {
          return evals.some((e) => e.status === 'NEAR' || e.status === 'TRIGGERED');
        }
        if (statusFilter === 'has_targets') {
          return evals.length > 0;
        }
        return true;
      });
  }, [watchlist, quotes, targets, searchQuery, statusFilter]);

  return (
    <section className="rounded-2xl bg-[#111827] border border-[#1f2937] overflow-hidden flex flex-col">
      {/* Header & Add Form */}
      <div className="p-3.5 sm:p-4 border-b border-[#1f2937] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Target className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">盤中觀察清單與目標價監控</h2>
            <span className="text-[11px] text-slate-400 tabular-nums">
              ({rows.length}/{watchlist.length})
            </span>
            {pulseMeta?.tradingDate && (
              <span
                data-testid="pulse-sync-date"
                className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300"
              >
                Pulse {pulseMeta.tradingDate}
              </span>
            )}
          </div>

          {/* Pulse Sync + Add Symbol Form */}
          <div className="flex flex-wrap items-center gap-1.5">
            {onSyncPulse && (
              <button
                type="button"
                data-testid="sync-pulse-btn"
                onClick={() => void handleSyncPulse()}
                disabled={syncingPulse}
                title="依最新 TWSE Pulse 潛力股快照同步觀察清單與目標價（保留 Fugle Key 與 LIVE 模式）"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/35 text-xs font-medium transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingPulse ? 'animate-spin' : ''}`} />
                <span>同步 Pulse 潛力股</span>
              </button>
            )}
            <form onSubmit={handleAdd} className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="add-symbol-input"
                value={newSymbol}
                onChange={(e) => {
                  setNewSymbol(e.target.value);
                  if (addError) setAddError(null);
                }}
                placeholder="輸入代號如 2609"
                className="w-32 sm:w-36 px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500 font-mono uppercase"
              />
              <button
                type="submit"
                data-testid="add-symbol-btn"
                disabled={adding}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 text-xs font-medium transition cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新增</span>
              </button>
            </form>
          </div>
        </div>

        {pulseNotice && (
          <div
            data-testid="pulse-sync-notice"
            className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-2.5 py-1.5"
          >
            {pulseNotice}
          </div>
        )}

        {addError && (
          <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
            {addError}
          </div>
        )}

        {/* Search + Filter */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[160px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="篩選代號或名稱..."
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-center gap-1 text-[11px]">
            {(
              [
                ['all', '全部'],
                ['TRIGGERED', '已觸發'],
                ['NEAR', '逼近中'],
                ['has_targets', '有設目標'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-2 py-1 rounded-lg border transition cursor-pointer ${
                  statusFilter === key
                    ? 'bg-sky-500/20 text-sky-300 border-sky-500/40 font-medium'
                    : 'bg-[#0b0f17] text-slate-400 border-[#1f2937] hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs whitespace-nowrap">
          <thead className="bg-[#0d1320] text-[11px] text-slate-400 border-b border-[#1f2937]">
            <tr>
              <th className="py-2.5 px-3">代號／名稱</th>
              <th className="py-2.5 px-2.5 text-right">現價</th>
              <th className="py-2.5 px-2.5 text-right">漲跌 / %</th>
              <th className="py-2.5 px-2.5 text-right hidden sm:table-cell">VWAP</th>
              <th className="py-2.5 px-2.5 text-right hidden md:table-cell">成交量(張)</th>
              <th className="py-2.5 px-3">最近目標價 / 距離</th>
              <th className="py-2.5 px-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1f2937]/70 tabular-nums">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">
                  尚無符合條件的觀察股票，請輸入台股代號新增或匯入盤前清單。
                </td>
              </tr>
            ) : (
              rows.map(({ item, quote, symTargets, primary }) => {
                const isSelected = item.symbol === selectedSymbol;
                const isFlashing = Boolean(flashingSymbols[item.symbol]);
                const priceColor = quote ? getPriceColorClass(quote.change) : 'text-slate-400';
                const aboveVwap = quote ? quote.lastPrice >= quote.avgPrice : null;

                // Proximity bar fill: 100% when triggered, scales from 0..100% within 3% distance
                const proximityPct = primary
                  ? primary.status === 'TRIGGERED'
                    ? 100
                    : Math.max(8, Math.min(96, Math.round((1 - Math.abs(primary.distancePct) / 3) * 100)))
                  : 0;

                return (
                  <tr
                    key={`${item.symbol}-${flashingSymbols[item.symbol] ?? 0}`}
                    data-testid={`watchlist-row-${item.symbol}`}
                    onClick={() => onSelectSymbol(item.symbol)}
                    className={`cursor-pointer transition ${
                      isSelected
                        ? 'bg-sky-500/10 hover:bg-sky-500/15'
                        : 'hover:bg-[#161f30]/70'
                    } ${isFlashing ? 'animate-alert-flash' : ''}`}
                  >
                    {/* Symbol & Name */}
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-1 h-7 rounded-full ${
                            isSelected ? 'bg-sky-400' : 'bg-transparent'
                          }`}
                        />
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-sky-400">{item.symbol}</span>
                            <span className="text-slate-100 font-medium">
                              {quote?.name ?? item.name}
                            </span>
                            {quote?.isLimitUp && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-600 text-white">
                                漲停
                              </span>
                            )}
                            {quote?.isLimitDown && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-green-600 text-white">
                                跌停
                              </span>
                            )}
                            {quote?.isTrial && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                試撮
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {symTargets.length > 0 ? `${symTargets.length} 組目標規則` : '點擊設定目標價'}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Last Price */}
                    <td className={`py-2.5 px-2.5 text-right font-mono font-bold text-sm ${priceColor}`}>
                      {quote ? formatTwsePrice(quote.lastPrice) : '--'}
                    </td>

                    {/* Change & % */}
                    <td className={`py-2.5 px-2.5 text-right font-mono ${priceColor}`}>
                      {quote ? (
                        <div>
                          <div>
                            {quote.change > 0 ? '+' : ''}
                            {quote.change.toFixed(2)}
                          </div>
                          <div className="text-[11px] opacity-90">
                            {quote.changePercent > 0 ? '+' : ''}
                            {quote.changePercent.toFixed(2)}%
                          </div>
                        </div>
                      ) : (
                        '--'
                      )}
                    </td>

                    {/* VWAP */}
                    <td className="py-2.5 px-2.5 text-right font-mono hidden sm:table-cell">
                      {quote ? (
                        <div className="inline-flex flex-col items-end">
                          <span className="text-slate-300">{formatTwsePrice(quote.avgPrice)}</span>
                          <span
                            className={`text-[10px] ${
                              aboveVwap ? 'text-red-400/90' : 'text-green-400/90'
                            }`}
                          >
                            {aboveVwap ? '▲ 站上均價' : '▼ 均價之下'}
                          </span>
                        </div>
                      ) : (
                        '--'
                      )}
                    </td>

                    {/* Volume */}
                    <td className="py-2.5 px-2.5 text-right font-mono text-slate-300 hidden md:table-cell">
                      {quote ? quote.volume.toLocaleString('en-US') : '--'}
                    </td>

                    {/* Primary Target Status & Proximity */}
                    <td className="py-2.5 px-3 min-w-[180px]">
                      {primary ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                                TARGET_TYPE_STYLES[primary.rule.type].badgeClass
                              }`}
                            >
                              {TARGET_TYPE_STYLES[primary.rule.type].shortLabel}{' '}
                              {formatConditionSymbol(primary.rule.condition)}{' '}
                              {formatTwsePrice(primary.rule.targetPrice)}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                                getTargetStatusMeta(primary.status).badgeClass
                              }`}
                            >
                              {getTargetStatusMeta(primary.status).label}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                            <span>
                              {primary.distancePct >= 0 ? '+' : ''}
                              {primary.distancePct.toFixed(2)}%
                            </span>
                            <span>
                              {primary.distanceTicks >= 0 ? '+' : ''}
                              {primary.distanceTicks} 檔
                            </span>
                          </div>
                          <div className="h-1 w-full bg-[#1f2937] rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                getTargetStatusMeta(primary.status).barClass
                              }`}
                              style={{ width: `${proximityPct}%` }}
                            />
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500">尚未設定目標價</span>
                      )}
                    </td>

                    {/* Delete */}
                    <td className="py-2.5 px-2 text-right">
                      <button
                        type="button"
                        aria-label={`移除 ${item.symbol}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onRemoveSymbol(item.symbol);
                        }}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                        title="從觀察清單移除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
