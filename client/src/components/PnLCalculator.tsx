import { useEffect, useMemo, useState } from 'react';
import {
  calculateDayTradePnL,
  calculateNetRiskReward,
  evaluateV6Guardrails,
  formatTwsePrice,
  stepPriceByTicks,
  type MarketSessionInfo,
  type QuoteSnapshot,
  type TargetPriceRule,
  type TradeDirection,
  type V6Guardrails,
} from '@twse/shared';
import { Calculator, ShieldAlert, ShieldCheck } from 'lucide-react';

export interface PnLCalculatorProps {
  symbol: string;
  quote?: QuoteSnapshot;
  targets: TargetPriceRule[];
  feeDiscount: number;
  v6Guardrails: V6Guardrails;
  session: MarketSessionInfo;
}

export function PnLCalculator({
  symbol,
  quote,
  targets,
  feeDiscount,
  v6Guardrails,
  session,
}: PnLCalculatorProps) {
  const [direction, setDirection] = useState<TradeDirection>('long');
  const [lots, setLots] = useState(1);
  const [entryPrice, setEntryPrice] = useState('');
  const [takeProfitPrice, setTakeProfitPrice] = useState('');
  const [stopLossPrice, setStopLossPrice] = useState('');
  const [isDayTrade, setIsDayTrade] = useState(true);
  const [drawdownPct, setDrawdownPct] = useState(0);
  const [consecutiveSL, setConsecutiveSL] = useState(0);

  // Auto-fill when symbol changes
  useEffect(() => {
    if (!quote) return;
    const entryRule = targets.find(
      (t) => t.type === 'entry_long' || t.type === 'entry_short' || t.type === 'breakout',
    );
    const tpRule = targets.find((t) => t.type === 'take_profit');
    const slRule = targets.find((t) => t.type === 'stop_loss');

    const baseEntry = entryRule?.targetPrice ?? quote.lastPrice;
    const nextDir: TradeDirection = entryRule?.type === 'entry_short' ? 'short' : 'long';
    setDirection(nextDir);
    setEntryPrice(formatTwsePrice(baseEntry));

    if (nextDir === 'long') {
      setTakeProfitPrice(formatTwsePrice(tpRule?.targetPrice ?? stepPriceByTicks(baseEntry, 5)));
      setStopLossPrice(formatTwsePrice(slRule?.targetPrice ?? stepPriceByTicks(baseEntry, -3)));
    } else {
      setTakeProfitPrice(formatTwsePrice(tpRule?.targetPrice ?? stepPriceByTicks(baseEntry, -5)));
      setStopLossPrice(formatTwsePrice(slRule?.targetPrice ?? stepPriceByTicks(baseEntry, 3)));
    }
  }, [symbol, quote?.symbol]);

  const entryNum = Number(entryPrice);
  const tpNum = Number(takeProfitPrice);
  const slNum = Number(stopLossPrice);
  const validLots = Math.max(1, Math.floor(lots) || 1);

  const rrResult = useMemo(() => {
    if (!Number.isFinite(entryNum) || entryNum <= 0) return null;
    if (!Number.isFinite(tpNum) || tpNum <= 0) return null;
    if (!Number.isFinite(slNum) || slNum <= 0) return null;
    try {
      return calculateNetRiskReward({
        direction,
        entryPrice: entryNum,
        takeProfitPrice: tpNum,
        stopLossPrice: slNum,
        lots: validLots,
        feeDiscount,
        isDayTrade,
      });
    } catch {
      return null;
    }
  }, [direction, entryNum, tpNum, slNum, validLots, feeDiscount, isDayTrade]);

  const livePnL = useMemo(() => {
    if (!Number.isFinite(entryNum) || entryNum <= 0) return null;
    const exitNum = Number.isFinite(tpNum) && tpNum > 0 ? tpNum : quote?.lastPrice ?? entryNum;
    if (!Number.isFinite(exitNum) || exitNum <= 0) return null;
    try {
      return calculateDayTradePnL({
        direction,
        entryPrice: entryNum,
        exitPrice: exitNum,
        lots: validLots,
        feeDiscount,
        isDayTrade,
      });
    } catch {
      return null;
    }
  }, [direction, entryNum, tpNum, quote?.lastPrice, validLots, feeDiscount, isDayTrade]);

  const guardrailCheck = useMemo(() => {
    if (!Number.isFinite(entryNum) || entryNum <= 0) return null;
    return evaluateV6Guardrails({
      entryPrice: entryNum,
      lots: validLots,
      stopLossPct: rrResult?.stopLossPct ?? null,
      netRR: rrResult?.netRR ?? null,
      taipeiTimeHHMM: session.taipeiTimeStr.slice(0, 5),
      intradayDrawdownPct: drawdownPct,
      consecutiveStopLosses: consecutiveSL,
      guardrails: v6Guardrails,
    });
  }, [
    entryNum,
    validLots,
    rrResult?.stopLossPct,
    rrResult?.netRR,
    session.taipeiTimeStr,
    drawdownPct,
    consecutiveSL,
    v6Guardrails,
  ]);

  const applyFromQuote = () => {
    if (!quote) return;
    const base = quote.lastPrice;
    setEntryPrice(formatTwsePrice(base));
    if (direction === 'long') {
      setTakeProfitPrice(formatTwsePrice(stepPriceByTicks(base, 5)));
      setStopLossPrice(formatTwsePrice(stepPriceByTicks(base, -3)));
    } else {
      setTakeProfitPrice(formatTwsePrice(stepPriceByTicks(base, -5)));
      setStopLossPrice(formatTwsePrice(stepPriceByTicks(base, 3)));
    }
  };

  return (
    <div
      data-testid="pnl-calculator"
      className="rounded-2xl bg-[#111827] border border-[#1f2937] p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 text-sky-400" />
          <div>
            <h3 className="text-sm font-semibold text-white">當沖損益試算 & v6 風控守門員</h3>
            <p className="text-[11px] text-slate-400">
              整張（1,000 股）計算｜手續費 {(feeDiscount * 10).toFixed(1)} 折｜
              {isDayTrade ? '當沖證交稅 0.15%' : '一般證交稅 0.30%'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={applyFromQuote}
          className="px-2.5 py-1 rounded-lg bg-[#0b0f17] border border-[#1f2937] text-[11px] text-sky-300 hover:border-sky-500/50 cursor-pointer"
        >
          帶入 {symbol} 現價
        </button>
      </div>

      {/* Direction + Tax Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg bg-[#0b0f17] border border-[#1f2937] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setDirection('long')}
            className={`px-3 py-1 rounded-md font-medium transition cursor-pointer ${
              direction === 'long'
                ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            做多 (先買後賣)
          </button>
          <button
            type="button"
            onClick={() => setDirection('short')}
            className={`px-3 py-1 rounded-md font-medium transition cursor-pointer ${
              direction === 'short'
                ? 'bg-green-500/20 text-green-300 border border-green-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            放空 (先賣後買)
          </button>
        </div>

        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={isDayTrade}
            onChange={(e) => setIsDayTrade(e.target.checked)}
            className="accent-sky-500"
          />
          <span>當沖減半證交稅 (0.15%)</span>
        </label>
      </div>

      {/* Inputs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400 block">進場價</span>
          <input
            type="number"
            step="any"
            value={entryPrice}
            onChange={(e) => setEntryPrice(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] font-mono text-white tabular-nums focus:outline-none focus:border-sky-500"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400 block">停利目標價</span>
          <input
            type="number"
            step="any"
            value={takeProfitPrice}
            onChange={(e) => setTakeProfitPrice(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] font-mono text-amber-300 tabular-nums focus:outline-none focus:border-sky-500"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400 block">停損防守價</span>
          <input
            type="number"
            step="any"
            value={stopLossPrice}
            onChange={(e) => setStopLossPrice(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] font-mono text-rose-300 tabular-nums focus:outline-none focus:border-sky-500"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400 block">交易張數 (張)</span>
          <input
            type="number"
            min={1}
            step={1}
            value={lots}
            onChange={(e) => setLots(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] font-mono text-white tabular-nums focus:outline-none focus:border-sky-500"
          />
        </label>
      </div>

      {/* Summary KPIs */}
      {livePnL && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
          <div className="p-2.5 rounded-xl bg-[#0b0f17] border border-[#1f2937]">
            <div className="text-[10px] text-slate-400 font-sans">停利淨損益</div>
            <div
              className={`text-sm font-bold mt-0.5 ${
                livePnL.netPnL > 0
                  ? 'text-red-400'
                  : livePnL.netPnL < 0
                    ? 'text-green-400'
                    : 'text-slate-200'
              }`}
            >
              {livePnL.netPnL >= 0 ? '+' : ''}
              {Math.round(livePnL.netPnL).toLocaleString()} 元
            </div>
            <div className="text-[10px] text-slate-400">
              淨報酬 {livePnL.netRoiPct >= 0 ? '+' : ''}
              {livePnL.netRoiPct.toFixed(2)}%
            </div>
          </div>

          <div className="p-2.5 rounded-xl bg-[#0b0f17] border border-[#1f2937]">
            <div className="text-[10px] text-slate-400 font-sans">交易總成本</div>
            <div className="text-sm font-bold text-slate-100 mt-0.5">
              {Math.round(livePnL.totalCost).toLocaleString()} 元
            </div>
            <div className="text-[10px] text-slate-400">
              費 {livePnL.buyFee + livePnL.sellFee} + 稅 {livePnL.tax}
            </div>
          </div>

          <div className="p-2.5 rounded-xl bg-[#0b0f17] border border-[#1f2937]">
            <div className="text-[10px] text-slate-400 font-sans">損益兩平價</div>
            <div className="text-sm font-bold text-sky-300 mt-0.5">
              {formatTwsePrice(livePnL.breakevenPrice)}
            </div>
            <div className="text-[10px] text-slate-400">
              含雙邊手續費與稅
            </div>
          </div>

          <div className="p-2.5 rounded-xl bg-[#0b0f17] border border-[#1f2937]">
            <div className="text-[10px] text-slate-400 font-sans">淨風報比 (Net R:R)</div>
            <div
              className={`text-sm font-bold mt-0.5 ${
                rrResult?.netRR !== null && rrResult?.netRR !== undefined
                  ? rrResult.netRR >= v6Guardrails.minNetRR
                    ? 'text-emerald-300'
                    : 'text-amber-300'
                  : 'text-slate-400'
              }`}
            >
              {rrResult?.netRR !== null && rrResult?.netRR !== undefined
                ? `${rrResult.netRR.toFixed(2)}x`
                : '--'}
            </div>
            <div className="text-[10px] text-slate-400">
              停損幅 {rrResult ? `${rrResult.stopLossPct.toFixed(2)}%` : '--'}
            </div>
          </div>
        </div>
      )}

      {/* v6 Guardrails & Circuit Breakers */}
      {guardrailCheck && (
        <div
          className={`p-3 rounded-xl border space-y-2 ${
            guardrailCheck.passed && !guardrailCheck.buyBlocked
              ? 'bg-emerald-500/10 border-emerald-500/30'
              : 'bg-amber-500/10 border-amber-500/35'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 font-semibold">
              {guardrailCheck.passed && !guardrailCheck.buyBlocked ? (
                <>
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span className="text-emerald-300">v6 紀律檢查通過</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4 text-amber-400" />
                  <span className="text-amber-200">
                    v6 風控提醒（{guardrailCheck.violations.length} 項超標 /{' '}
                    {guardrailCheck.warnings.length} 項提醒）
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 text-[11px] text-slate-300">
              <label className="inline-flex items-center gap-1">
                <span>當日回撤%</span>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  value={drawdownPct}
                  onChange={(e) => setDrawdownPct(Math.max(0, Number(e.target.value) || 0))}
                  className="w-14 px-1.5 py-0.5 rounded bg-[#0b0f17] border border-[#1f2937] font-mono text-right tabular-nums"
                />
              </label>
              <label className="inline-flex items-center gap-1">
                <span>連虧次數</span>
                <input
                  type="number"
                  step={1}
                  min={0}
                  value={consecutiveSL}
                  onChange={(e) =>
                    setConsecutiveSL(Math.max(0, Number.parseInt(e.target.value, 10) || 0))
                  }
                  className="w-12 px-1.5 py-0.5 rounded bg-[#0b0f17] border border-[#1f2937] font-mono text-right tabular-nums"
                />
              </label>
            </div>
          </div>

          {(guardrailCheck.violations.length > 0 || guardrailCheck.warnings.length > 0) && (
            <ul className="space-y-1 text-[11px]">
              {guardrailCheck.violations.map((v, i) => (
                <li key={`v-${i}`} className="text-rose-300">
                  • [違規] {v.message}
                </li>
              ))}
              {guardrailCheck.warnings.map((w, i) => (
                <li key={`w-${i}`} className="text-amber-300">
                  • [提醒] {w.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
