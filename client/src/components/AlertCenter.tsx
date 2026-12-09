import { useState, type RefObject } from 'react';
import {
  formatTwsePrice,
  getTaipeiTimeParts,
  type AlertEvent,
} from '@twse/shared';
import { BellRing, Check, RefreshCw, Trash2, X } from 'lucide-react';
import { formatConditionSymbol, TARGET_TYPE_STYLES } from '../utils/targetStyles';

export interface AlertCenterProps {
  alerts: AlertEvent[];
  toasts: AlertEvent[];
  onAckAlert: (id: string) => Promise<void>;
  onRearmRule: (ruleId: string) => Promise<void>;
  onClearAlerts: () => Promise<void>;
  onDismissToast: (id: string) => void;
  onSelectSymbol: (symbol: string) => void;
  panelRef?: RefObject<HTMLDivElement | null>;
  highlighted?: boolean;
}

export function AlertCenter({
  alerts,
  toasts,
  onAckAlert,
  onRearmRule,
  onClearAlerts,
  onDismissToast,
  onSelectSymbol,
  panelRef,
  highlighted = false,
}: AlertCenterProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');

  const visibleAlerts =
    filterMode === 'unread' ? alerts.filter((a) => !a.acknowledged) : alerts;

  return (
    <>
      {/* Floating Alert Toasts */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)]">
          {toasts.map((toast) => {
            const style = TARGET_TYPE_STYLES[toast.type];
            const tStr = getTaipeiTimeParts(toast.timestamp).taipeiTimeStr;
            return (
              <div
                key={toast.id}
                data-testid="alert-toast"
                className="p-3 rounded-xl bg-[#111827]/95 border border-amber-500/60 shadow-2xl backdrop-blur flex items-start justify-between gap-2.5"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <BellRing className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 text-xs space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono font-bold text-sky-400">{toast.symbol}</span>
                      <span className="font-semibold text-white">{toast.name}</span>
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] ${style.badgeClass}`}>
                        {style.shortLabel}
                      </span>
                    </div>
                    <p className="text-slate-200 font-mono tabular-nums">
                      觸及 {formatTwsePrice(toast.triggerPrice)}（目標{' '}
                      {formatConditionSymbol(toast.condition)}{' '}
                      {formatTwsePrice(toast.targetPrice)}）
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {tStr} TPE{toast.note ? ` · ${toast.note}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDismissToast(toast.id)}
                  className="text-slate-400 hover:text-white p-0.5 cursor-pointer"
                  aria-label="關閉通知"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Alert Log Panel */}
      <div
        ref={panelRef}
        data-testid="alert-log"
        className={`rounded-2xl bg-[#111827] border p-3.5 sm:p-4 space-y-3 transition-all duration-300 ${
          highlighted
            ? 'ring-2 ring-amber-400/80 border-amber-400/70 shadow-lg shadow-amber-500/15'
            : 'border-[#1f2937]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BellRing className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-white">即時觸發警示紀錄</h3>
            <span className="text-[11px] text-slate-400 tabular-nums">({alerts.length})</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer ${
                filterMode === 'all'
                  ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                  : 'bg-[#0b0f17] text-slate-400 border-[#1f2937]'
              }`}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('unread')}
              className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer ${
                filterMode === 'unread'
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-[#0b0f17] text-slate-400 border-[#1f2937]'
              }`}
            >
              未讀
            </button>
            <button
              type="button"
              onClick={() => void onClearAlerts()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-[#0b0f17] border border-[#1f2937] text-slate-400 hover:text-rose-300 hover:border-rose-500/40 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>清空</span>
            </button>
          </div>
        </div>

        <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5">
          {visibleAlerts.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">
              {alerts.length === 0 ? '尚無觸發警示紀錄' : '所有警示皆已確認'}
            </div>
          ) : (
            visibleAlerts.map((alert) => {
              const style = TARGET_TYPE_STYLES[alert.type];
              const timeStr = getTaipeiTimeParts(alert.timestamp).taipeiTimeStr;
              return (
                <div
                  key={alert.id}
                  className={`p-2.5 rounded-xl bg-[#0b0f17] border flex flex-wrap items-center justify-between gap-2 text-xs ${
                    alert.acknowledged
                      ? 'border-[#1f2937] opacity-70'
                      : 'border-amber-500/45'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSymbol(alert.symbol)}
                    className="text-left space-y-0.5 cursor-pointer min-w-0"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {timeStr}
                      </span>
                      <span className="font-mono font-bold text-sky-400">{alert.symbol}</span>
                      <span className="text-slate-100 font-medium">{alert.name}</span>
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] ${style.badgeClass}`}>
                        {style.label}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-300">
                      觸發價 <strong className="text-amber-300">{formatTwsePrice(alert.triggerPrice)}</strong>{' '}
                      （條件 {formatConditionSymbol(alert.condition)}{' '}
                      {formatTwsePrice(alert.targetPrice)}）
                      {alert.note && <span className="font-sans text-slate-400 ml-1.5">{alert.note}</span>}
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!alert.acknowledged ? (
                      <button
                        type="button"
                        onClick={() => void onAckAlert(alert.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/35 text-[11px] cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>確認</span>
                      </button>
                    ) : (
                      <span className="px-2 py-1 rounded-lg bg-slate-800 text-slate-400 text-[10px]">
                        已確認
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void onRearmRule(alert.ruleId)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 text-[11px] cursor-pointer"
                      title="重設此規則以便再次觸發"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重啟規則</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
