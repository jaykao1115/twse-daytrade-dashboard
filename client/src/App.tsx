import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatTwsePrice } from '@twse/shared';
import { Header } from './components/Header';
import { WatchlistTable } from './components/WatchlistTable';
import { IntradayChart } from './components/IntradayChart';
import { OrderBook } from './components/OrderBook';
import { TargetEditor } from './components/TargetEditor';
import { AlertCenter } from './components/AlertCenter';
import { PnLCalculator } from './components/PnLCalculator';
import { SettingsModal } from './components/SettingsModal';
import { WatchlistImportModal } from './components/WatchlistImportModal';
import { useAudioAlert } from './hooks/useAudioAlert';
import { useMarketStream } from './hooks/useMarketStream';
import { useTaipeiClock } from './hooks/useTaipeiClock';
import { getPriceColorClass } from './utils/targetStyles';

export function App() {
  const session = useTaipeiClock();
  const { muted, toggleMute, playChime } = useAudioAlert();
  const { state, actions } = useMarketStream((alert) => {
    playChime(alert.type === 'stop_loss' || alert.type === 'breakdown');
  });

  const [selectedSymbol, setSelectedSymbol] = useState<string>('2330');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [alertLogHighlighted, setAlertLogHighlighted] = useState(false);
  const alertLogRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Keep selectedSymbol valid whenever watchlist updates
  useEffect(() => {
    if (state.watchlist.length === 0) return;
    if (!state.watchlist.some((w) => w.symbol === selectedSymbol)) {
      setSelectedSymbol(state.watchlist[0]!.symbol);
    }
  }, [state.watchlist, selectedSymbol]);

  // Fetch candles on-demand when switching selected symbol if not cached
  useEffect(() => {
    if (!selectedSymbol) return;
    if (!state.candles[selectedSymbol] || state.candles[selectedSymbol]!.length === 0) {
      void actions.fetchCandles(selectedSymbol).catch(() => {});
    }
  }, [selectedSymbol]);

  const selectedItem = useMemo(
    () => state.watchlist.find((w) => w.symbol === selectedSymbol),
    [state.watchlist, selectedSymbol],
  );
  const selectedQuote = state.quotes[selectedSymbol];
  const selectedCandles = state.candles[selectedSymbol] ?? [];
  const selectedTargets = useMemo(
    () => state.targets.filter((t) => t.symbol === selectedSymbol),
    [state.targets, selectedSymbol],
  );
  const unackAlertCount = useMemo(
    () => state.alerts.filter((a) => !a.acknowledged).length,
    [state.alerts],
  );

  const handleRearmRule = async (ruleId: string) => {
    await actions.updateTarget(ruleId, { triggeredAt: null });
  };

  const handleAckAllAlerts = useCallback(async () => {
    const unread = state.alerts.filter((a) => !a.acknowledged);
    if (unread.length === 0) return;
    await Promise.allSettled(unread.map((a) => actions.ackAlert(a.id)));
  }, [state.alerts, actions]);

  const handleJumpToAlertLog = useCallback(() => {
    alertLogRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setAlertLogHighlighted(true);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setAlertLogHighlighted(false);
      highlightTimerRef.current = null;
    }, 1800);
  }, []);

  return (
    <div className="min-h-screen bg-[#0b0f17] text-slate-100 flex flex-col">
      <Header
        mode={state.mode}
        connected={state.connected}
        session={session}
        simRunning={state.simRunning}
        simSpeed={state.simSpeed}
        fugleStatus={state.fugleStatus}
        unackAlertCount={unackAlertCount}
        alerts={state.alerts}
        muted={muted}
        onToggleMute={toggleMute}
        onToggleSimRunning={() => void actions.controlSim({ running: !state.simRunning })}
        onChangeSimSpeed={(speed) => void actions.controlSim({ speed })}
        onResetSim={() => void actions.controlSim({ reset: true })}
        onOpenImport={() => setImportOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onAckAlert={actions.ackAlert}
        onAckAllAlerts={handleAckAllAlerts}
        onSelectSymbol={setSelectedSymbol}
        onJumpToAlertLog={handleJumpToAlertLog}
      />

      <main className="flex-1 max-w-[1600px] w-full mx-auto px-3 sm:px-5 py-4 space-y-4">
        {/* Selected Stock Summary Strip */}
        {selectedSymbol && (
          <section className="rounded-2xl bg-[#111827] border border-[#1f2937] p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-baseline gap-3">
              <div className="flex items-center gap-2">
                <span className="font-mono text-lg sm:text-xl font-bold text-sky-400">
                  {selectedSymbol}
                </span>
                <span className="text-base sm:text-lg font-semibold text-white">
                  {selectedQuote?.name ?? selectedItem?.name ?? selectedSymbol}
                </span>
                {selectedQuote?.isLimitUp && (
                  <span className="px-2 py-0.5 rounded bg-red-600 text-white text-xs font-bold">
                    漲停
                  </span>
                )}
                {selectedQuote?.isLimitDown && (
                  <span className="px-2 py-0.5 rounded bg-green-600 text-white text-xs font-bold">
                    跌停
                  </span>
                )}
              </div>

              {selectedQuote && (
                <div className="flex items-baseline gap-2.5 font-mono tabular-nums">
                  <span className={`text-2xl sm:text-3xl font-bold ${getPriceColorClass(selectedQuote.change)}`}>
                    {formatTwsePrice(selectedQuote.lastPrice)}
                  </span>
                  <span className={`text-sm font-semibold ${getPriceColorClass(selectedQuote.change)}`}>
                    {selectedQuote.change > 0 ? '+' : ''}
                    {selectedQuote.change.toFixed(2)} (
                    {selectedQuote.changePercent > 0 ? '+' : ''}
                    {selectedQuote.changePercent.toFixed(2)}%)
                  </span>
                </div>
              )}
            </div>

            {selectedQuote && (
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-x-4 gap-y-1 text-xs font-mono tabular-nums">
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">開盤</span>
                  <span className="text-slate-200">
                    {selectedQuote.openPrice !== null ? formatTwsePrice(selectedQuote.openPrice) : '--'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">最高 / 最低</span>
                  <span>
                    <span className="text-red-400">
                      {selectedQuote.highPrice !== null ? formatTwsePrice(selectedQuote.highPrice) : '--'}
                    </span>
                    <span className="text-slate-500"> / </span>
                    <span className="text-green-400">
                      {selectedQuote.lowPrice !== null ? formatTwsePrice(selectedQuote.lowPrice) : '--'}
                    </span>
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">均價 (VWAP)</span>
                  <span className="text-amber-300">{formatTwsePrice(selectedQuote.avgPrice)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">昨收參考</span>
                  <span className="text-slate-300">{formatTwsePrice(selectedQuote.referencePrice)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">漲停 / 跌停</span>
                  <span>
                    <span className="text-red-400">{formatTwsePrice(selectedQuote.limitUpPrice)}</span>
                    <span className="text-slate-500"> / </span>
                    <span className="text-green-400">{formatTwsePrice(selectedQuote.limitDownPrice)}</span>
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">總量 (張)</span>
                  <span className="text-slate-100">{selectedQuote.volume.toLocaleString()}</span>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left Column: Watchlist + Alert Center */}
          <div className="xl:col-span-6 space-y-4">
            <WatchlistTable
              watchlist={state.watchlist}
              quotes={state.quotes}
              targets={state.targets}
              selectedSymbol={selectedSymbol}
              flashingSymbols={state.flashingSymbols}
              pulseMeta={state.pulseMeta}
              onSelectSymbol={setSelectedSymbol}
              onAddSymbol={async (sym) => {
                await actions.addSymbol(sym);
              }}
              onRemoveSymbol={async (sym) => {
                await actions.removeSymbol(sym);
              }}
              onSyncPulse={actions.syncPulseWatchlist}
            />

            <AlertCenter
              alerts={state.alerts}
              toasts={state.toasts}
              onAckAlert={actions.ackAlert}
              onRearmRule={handleRearmRule}
              onClearAlerts={actions.clearAlerts}
              onDismissToast={actions.dismissToast}
              onSelectSymbol={setSelectedSymbol}
              panelRef={alertLogRef}
              highlighted={alertLogHighlighted}
            />
          </div>

          {/* Right Column: Chart + OrderBook + Target Editor + P&L Calculator */}
          <div className="xl:col-span-6 space-y-4">
            <IntradayChart
              symbol={selectedSymbol}
              quote={selectedQuote}
              candles={selectedCandles}
              targets={selectedTargets}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <OrderBook quote={selectedQuote} targets={selectedTargets} />
              <TargetEditor
                symbol={selectedSymbol}
                mode={state.mode}
                quote={selectedQuote}
                targets={selectedTargets}
                onCreateTarget={actions.createTarget}
                onUpdateTarget={actions.updateTarget}
                onDeleteTarget={actions.deleteTarget}
                onTriggerSimPrice={actions.triggerSimPrice}
              />
            </div>

            <PnLCalculator
              symbol={selectedSymbol}
              quote={selectedQuote}
              targets={selectedTargets}
              feeDiscount={state.config.feeDiscount}
              v6Guardrails={state.config.v6Guardrails}
              session={session}
            />
          </div>
        </div>
      </main>

      <footer className="border-t border-[#1f2937] bg-[#080b12] py-3 px-4 text-[11px] text-slate-500">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <span>TWSE Day-Trade Monitor — 支援富果 Fugle MarketData v1.0 即時行情與模擬盤中演練（紅漲綠跌）</span>
          <span>免責聲明：本儀表板僅供盤中行情與目標價觀察之用，不構成任何投資建議，當沖交易風險極高請審慎評估。</span>
        </div>
      </footer>

      <SettingsModal
        open={settingsOpen}
        config={state.config}
        fugleStatus={state.fugleStatus}
        onClose={() => setSettingsOpen(false)}
        onSaveConfig={actions.updateConfig}
      />

      <WatchlistImportModal
        open={importOpen}
        watchlist={state.watchlist}
        targets={state.targets}
        onClose={() => setImportOpen(false)}
        onImport={actions.importWatchlist}
      />
    </div>
  );
}
