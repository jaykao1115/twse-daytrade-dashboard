import { useEffect, useState, type FormEvent } from 'react';
import {
  checkTargetWithinLimits,
  evaluateTargetsForQuote,
  formatTwsePrice,
  getDefaultConditionForTargetType,
  getTickSize,
  snapToTick,
  stepPriceByTicks,
  type CreateTargetRequest,
  type DataSourceMode,
  type QuoteSnapshot,
  type TargetCondition,
  type TargetPriceRule,
  type TargetType,
  type UpdateTargetRequest,
} from '@twse/shared';
import {
  AlertTriangle,
  Crosshair,
  Minus,
  Plus,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  ALL_TARGET_TYPES,
  formatConditionLabel,
  formatConditionSymbol,
  getTargetStatusMeta,
  TARGET_TYPE_STYLES,
} from '../utils/targetStyles';

export interface TargetEditorProps {
  symbol: string;
  mode: DataSourceMode;
  quote?: QuoteSnapshot;
  targets: TargetPriceRule[];
  onCreateTarget: (body: CreateTargetRequest) => Promise<TargetPriceRule>;
  onUpdateTarget: (id: string, body: UpdateTargetRequest) => Promise<TargetPriceRule>;
  onDeleteTarget: (id: string) => Promise<void>;
  onTriggerSimPrice: (symbol: string, price: number) => Promise<unknown>;
}

export function TargetEditor({
  symbol,
  mode,
  quote,
  targets,
  onCreateTarget,
  onUpdateTarget,
  onDeleteTarget,
  onTriggerSimPrice,
}: TargetEditorProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [type, setType] = useState<TargetType>('breakout');
  const [condition, setCondition] = useState<TargetCondition>('gte');
  const [priceStr, setPriceStr] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Reset form when symbol changes
  useEffect(() => {
    setFormOpen(false);
    setEditingId(null);
    setError(null);
  }, [symbol]);

  const openNewForm = () => {
    const defaultPrice = quote ? stepPriceByTicks(quote.lastPrice, 2) : 100;
    setEditingId(null);
    setType('breakout');
    setCondition(getDefaultConditionForTargetType('breakout'));
    setPriceStr(formatTwsePrice(defaultPrice));
    setNote('');
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (rule: TargetPriceRule) => {
    setEditingId(rule.id);
    setType(rule.type);
    setCondition(rule.condition);
    setPriceStr(formatTwsePrice(rule.targetPrice));
    setNote(rule.note ?? '');
    setError(null);
    setFormOpen(true);
  };

  const parsedPrice = Number(priceStr);
  const validNumeric = Number.isFinite(parsedPrice) && parsedPrice > 0;
  const tickStep = validNumeric ? getTickSize(parsedPrice) : 0.1;

  const limitCheck =
    validNumeric && quote && quote.limitUpPrice > 0 && quote.limitDownPrice > 0
      ? checkTargetWithinLimits(parsedPrice, quote.limitDownPrice, quote.limitUpPrice)
      : null;

  const stepPrice = (deltaTicks: number) => {
    const base = validNumeric ? parsedPrice : quote?.lastPrice ?? 100;
    const next = stepPriceByTicks(snapToTick(base, 'nearest'), deltaTicks);
    setPriceStr(formatTwsePrice(next));
  };

  const snapCurrentInput = () => {
    if (!validNumeric) return;
    setPriceStr(formatTwsePrice(snapToTick(parsedPrice, 'nearest')));
  };

  const handleTypeChange = (nextType: TargetType) => {
    setType(nextType);
    setCondition(getDefaultConditionForTargetType(nextType));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!symbol) return;
    if (!validNumeric) {
      setError('請輸入大於 0 的有效目標價格');
      return;
    }
    const snapped = snapToTick(parsedPrice, 'nearest');
    setSaving(true);
    setError(null);
    try {
      if (editingId) {
        await onUpdateTarget(editingId, {
          type,
          condition,
          targetPrice: snapped,
          note: note.trim(),
          triggeredAt: null,
        });
      } else {
        await onCreateTarget({
          symbol,
          type,
          condition,
          targetPrice: snapped,
          enabled: true,
          note: note.trim() || undefined,
        });
      }
      setFormOpen(false);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存目標價失敗');
    } finally {
      setSaving(false);
    }
  };

  const evaluations = quote
    ? evaluateTargetsForQuote(targets, quote)
    : targets.map((rule) => ({
        rule,
        distanceTwd: 0,
        distancePct: 0,
        distanceTicks: 0,
        absDistanceTicks: 0,
        status: rule.triggeredAt ? ('TRIGGERED' as const) : ('WATCHING' as const),
        isConditionMet: false,
      }));

  return (
    <div className="rounded-2xl bg-[#111827] border border-[#1f2937] p-3.5 sm:p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Crosshair className="w-4 h-4 text-amber-400" />
          <div>
            <h3 className="text-sm font-semibold text-white">
              目標價規則管理 <span className="font-mono text-sky-400">{symbol}</span>
            </h3>
            <p className="text-[11px] text-slate-400">
              自動依 TWSE 六級升降單位對齊 Tick，支援突破／跌破／停利／停損多組警示
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="add-target-btn"
          onClick={openNewForm}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-medium transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增目標價</span>
        </button>
      </div>

      {/* Add / Edit Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="p-3 rounded-xl bg-[#0b0f17] border border-sky-500/40 space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-300">
              {editingId ? '編輯目標價規則' : `新增 ${symbol} 目標價`}
            </span>
            <span className="text-[11px] text-slate-400 font-mono">
              目前 Tick: {tickStep} 元
              {quote ? `｜現價 ${formatTwsePrice(quote.lastPrice)}` : ''}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400 block">目標類型</span>
              <select
                data-testid="target-type-select"
                value={type}
                onChange={(e) => handleTypeChange(e.target.value as TargetType)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs text-slate-100 focus:outline-none focus:border-sky-500"
              >
                {ALL_TARGET_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TARGET_TYPE_STYLES[t].label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-400 block">觸發條件</span>
              <select
                data-testid="target-condition-select"
                value={condition}
                onChange={(e) => setCondition(e.target.value as TargetCondition)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs text-slate-100 focus:outline-none focus:border-sky-500"
              >
                <option value="gte">{formatConditionLabel('gte')}</option>
                <option value="lte">{formatConditionLabel('lte')}</option>
              </select>
            </label>
          </div>

          {/* Price Stepper */}
          <div className="space-y-1">
            <span className="text-[11px] text-slate-400 block">目標價格（TWD，自動對齊 TWSE Tick）</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepPrice(-1)}
                className="p-2 rounded-lg bg-[#111827] border border-[#1f2937] text-slate-300 hover:border-sky-500 transition cursor-pointer"
                title="減少 1 個 Tick"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="number"
                step="any"
                data-testid="target-price-input"
                value={priceStr}
                onChange={(e) => setPriceStr(e.target.value)}
                onBlur={snapCurrentInput}
                placeholder="輸入目標價"
                className="flex-1 px-3 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-sm font-mono font-semibold text-white tabular-nums focus:outline-none focus:border-sky-500"
              />
              <button
                type="button"
                onClick={() => stepPrice(1)}
                className="p-2 rounded-lg bg-[#111827] border border-[#1f2937] text-slate-300 hover:border-sky-500 transition cursor-pointer"
                title="增加 1 個 Tick"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {limitCheck && !limitCheck.withinLimits && (
            <div className="flex items-center gap-1.5 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                提醒：此價格超出今日漲跌停範圍（{formatTwsePrice(limitCheck.limitDownPrice)} ~{' '}
                {formatTwsePrice(limitCheck.limitUpPrice)}）
              </span>
            </div>
          )}

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 block">備註（選填）</span>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：突破開盤高點、跌破 VWAP 停損..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </label>

          {error && (
            <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setEditingId(null);
              }}
              className="px-3 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="save-target-btn"
              disabled={saving}
              className="px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50"
            >
              {saving ? '儲存中...' : editingId ? '更新目標價' : '儲存目標價'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Targets List */}
      <div className="space-y-2">
        {evaluations.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 bg-[#0b0f17]/60 rounded-xl border border-dashed border-[#1f2937]">
            尚未為 {symbol} 設定任何目標價規則，點擊上方「新增目標價」開始監控。
          </div>
        ) : (
          evaluations.map((ev) => {
            const { rule } = ev;
            const typeStyle = TARGET_TYPE_STYLES[rule.type];
            const statusMeta = getTargetStatusMeta(ev.status);

            return (
              <div
                key={rule.id}
                className={`p-2.5 rounded-xl bg-[#0b0f17] border transition space-y-1.5 ${
                  ev.status === 'TRIGGERED'
                    ? 'border-red-500/50'
                    : ev.status === 'NEAR'
                      ? 'border-amber-500/40'
                      : 'border-[#1f2937]'
                } ${!rule.enabled ? 'opacity-55' : ''}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${typeStyle.badgeClass}`}>
                      {typeStyle.label}
                    </span>
                    <span className="font-mono font-bold text-sm text-white tabular-nums">
                      {formatConditionSymbol(rule.condition)} {formatTwsePrice(rule.targetPrice)}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${statusMeta.badgeClass}`}>
                      {statusMeta.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {mode === 'demo' && (
                      <button
                        type="button"
                        onClick={() => void onTriggerSimPrice(symbol, rule.targetPrice)}
                        className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 text-[10px] cursor-pointer"
                        title="模擬盤中價直接觸及此目標價（Demo 測試用）"
                      >
                        <Zap className="w-3 h-3" />
                        <span>模擬觸發</span>
                      </button>
                    )}

                    {rule.triggeredAt != null && (
                      <button
                        type="button"
                        onClick={() => void onUpdateTarget(rule.id, { triggeredAt: null })}
                        className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 text-[10px] cursor-pointer"
                        title="重新武裝（Re-arm）以便下次再次觸發"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>重啟</span>
                      </button>
                    )}

                    <label
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] border cursor-pointer select-none ${
                        rule.enabled
                          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) =>
                          void onUpdateTarget(rule.id, { enabled: e.target.checked })
                        }
                        aria-label={rule.enabled ? '停用目標規則' : '啟用目標規則'}
                        className="accent-emerald-500 cursor-pointer"
                      />
                      <span>{rule.enabled ? '啟用' : '停用'}</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => openEditForm(rule)}
                      className="px-2 py-1 rounded bg-[#111827] border border-[#1f2937] text-[10px] text-slate-300 hover:text-white cursor-pointer"
                    >
                      編輯
                    </button>

                    <button
                      type="button"
                      aria-label="刪除目標規則"
                      onClick={() => void onDeleteTarget(rule.id)}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                  <span>
                    距離：{ev.distanceTwd >= 0 ? '+' : ''}
                    {ev.distanceTwd.toFixed(2)} 元（{ev.distancePct >= 0 ? '+' : ''}
                    {ev.distancePct.toFixed(2)}% / {ev.distanceTicks >= 0 ? '+' : ''}
                    {ev.distanceTicks} 檔）
                  </span>
                  {rule.note && <span className="font-sans text-slate-300">{rule.note}</span>}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
