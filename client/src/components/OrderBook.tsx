import {
  formatTwsePrice,
  type QuoteSnapshot,
  type TargetPriceRule,
} from '@twse/shared';
import { getRelativePriceColorClass } from '../utils/targetStyles';

export interface OrderBookProps {
  quote?: QuoteSnapshot;
  targets: TargetPriceRule[];
}

export function OrderBook({ quote, targets }: OrderBookProps) {
  const bids = quote?.bids ?? [];
  const asks = quote?.asks ?? [];
  const totalBid = quote?.totalBidVolume ?? bids.reduce((a, b) => a + b.size, 0);
  const totalAsk = quote?.totalAskVolume ?? asks.reduce((a, b) => a + b.size, 0);
  const totalSum = Math.max(1, totalBid + totalAsk);
  const bidRatioPct = Math.round((totalBid / totalSum) * 100);
  const askRatioPct = 100 - bidRatioPct;

  const maxSize = Math.max(
    1,
    ...bids.map((b) => b.size),
    ...asks.map((a) => a.size),
  );

  const enabledTargetPrices = targets
    .filter((t) => t.enabled)
    .map((t) => t.targetPrice);

  const isTargetMatch = (price: number) =>
    price > 0 && enabledTargetPrices.some((tp) => Math.abs(tp - price) < 0.005);

  return (
    <div
      data-testid="order-book"
      className="rounded-2xl bg-[#111827] border border-[#1f2937] p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-white">最佳五檔委買／委賣</h3>
          <p className="text-[11px] text-slate-400">
            {quote ? `${quote.symbol} ${quote.name}` : '請選擇股票'}
          </p>
        </div>
        {quote?.isTrial && (
          <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-medium">
            試撮五檔
          </span>
        )}
      </div>

      {/* Bid / Ask Ratio Bar */}
      <div className="space-y-1">
        <div className="flex justify-between text-[11px] font-mono tabular-nums">
          <span className="text-red-400">買盤 {totalBid.toLocaleString()} ({bidRatioPct}%)</span>
          <span className="text-green-400">賣盤 {totalAsk.toLocaleString()} ({askRatioPct}%)</span>
        </div>
        <div className="h-1.5 rounded-full overflow-hidden flex bg-[#1f2937]">
          <div className="bg-red-500/80 transition-all" style={{ width: `${bidRatioPct}%` }} />
          <div className="bg-green-500/80 transition-all" style={{ width: `${askRatioPct}%` }} />
        </div>
      </div>

      {/* 5-Level Grid */}
      <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
        {/* Bids (Left) */}
        <div className="space-y-1">
          <div className="flex justify-between text-[10px] text-slate-400 px-1.5">
            <span>買量</span>
            <span>委買價</span>
          </div>
          {Array.from({ length: 5 }).map((_, i) => {
            const lvl = bids[i];
            if (!lvl) {
              return (
                <div
                  key={`b-${i}`}
                  className="h-7 rounded bg-[#0b0f17]/60 px-2 flex items-center justify-between text-slate-600"
                >
                  <span>--</span>
                  <span>--</span>
                </div>
              );
            }
            const widthPct = Math.round((lvl.size / maxSize) * 100);
            const hitTarget = isTargetMatch(lvl.price);
            const priceCls = lvl.isMarketOrder || lvl.price === 0
              ? 'text-amber-300 font-bold'
              : quote
                ? getRelativePriceColorClass(lvl.price, quote.referencePrice)
                : 'text-red-400';

            return (
              <div
                key={`b-${i}`}
                className={`relative h-7 rounded bg-[#0b0f17] overflow-hidden px-2 flex items-center justify-between border ${
                  hitTarget ? 'border-amber-400/70' : 'border-[#1f2937]/80'
                }`}
              >
                <div
                  className="absolute inset-y-0 right-0 bg-red-500/15"
                  style={{ width: `${widthPct}%` }}
                />
                <span className="relative text-slate-300">{lvl.size}</span>
                <span className={`relative flex items-center gap-1 ${priceCls}`}>
                  {hitTarget && (
                    <span className="px-1 rounded bg-amber-500/25 text-amber-300 text-[9px]">
                      目標
                    </span>
                  )}
                  {lvl.isMarketOrder || lvl.price === 0 ? '市價' : formatTwsePrice(lvl.price)}
                </span>
              </div>
            );
          })}
        </div>

        {/* Asks (Right) */}
        <div className="space-y-1">
          <div className="flex justify-between text-[10px] text-slate-400 px-1.5">
            <span>委賣價</span>
            <span>賣量</span>
          </div>
          {Array.from({ length: 5 }).map((_, i) => {
            const lvl = asks[i];
            if (!lvl) {
              return (
                <div
                  key={`a-${i}`}
                  className="h-7 rounded bg-[#0b0f17]/60 px-2 flex items-center justify-between text-slate-600"
                >
                  <span>--</span>
                  <span>--</span>
                </div>
              );
            }
            const widthPct = Math.round((lvl.size / maxSize) * 100);
            const hitTarget = isTargetMatch(lvl.price);
            const priceCls = lvl.isMarketOrder || lvl.price === 0
              ? 'text-amber-300 font-bold'
              : quote
                ? getRelativePriceColorClass(lvl.price, quote.referencePrice)
                : 'text-green-400';

            return (
              <div
                key={`a-${i}`}
                className={`relative h-7 rounded bg-[#0b0f17] overflow-hidden px-2 flex items-center justify-between border ${
                  hitTarget ? 'border-amber-400/70' : 'border-[#1f2937]/80'
                }`}
              >
                <div
                  className="absolute inset-y-0 left-0 bg-green-500/15"
                  style={{ width: `${widthPct}%` }}
                />
                <span className={`relative flex items-center gap-1 ${priceCls}`}>
                  {lvl.isMarketOrder || lvl.price === 0 ? '市價' : formatTwsePrice(lvl.price)}
                  {hitTarget && (
                    <span className="px-1 rounded bg-amber-500/25 text-amber-300 text-[9px]">
                      目標
                    </span>
                  )}
                </span>
                <span className="relative text-slate-300">{lvl.size}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
