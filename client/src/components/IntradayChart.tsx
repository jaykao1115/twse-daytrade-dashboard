import {
  formatTwsePrice,
  type IntradayCandle,
  type QuoteSnapshot,
  type TargetPriceRule,
} from '@twse/shared';
import { formatConditionSymbol, TARGET_TYPE_STYLES } from '../utils/targetStyles';

export interface IntradayChartProps {
  symbol: string;
  quote?: QuoteSnapshot;
  candles: IntradayCandle[];
  targets: TargetPriceRule[];
}

function formatTimeHHMM(ms: number): string {
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function IntradayChart({ symbol, quote, candles, targets }: IntradayChartProps) {
  const width = 680;
  const height = 250;
  const pad = { top: 20, right: 78, bottom: 26, left: 16 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const activeTargets = targets.filter((t) => t.enabled);
  const points = candles.length > 0
    ? candles
    : quote
      ? [
          {
            time: quote.timestamp - 60_000,
            open: quote.referencePrice || quote.lastPrice,
            high: quote.lastPrice,
            low: quote.lastPrice,
            close: quote.referencePrice || quote.lastPrice,
            volume: 0,
            average: quote.avgPrice,
          },
          {
            time: quote.timestamp,
            open: quote.lastPrice,
            high: quote.lastPrice,
            low: quote.lastPrice,
            close: quote.lastPrice,
            volume: quote.volume,
            average: quote.avgPrice,
          },
        ]
      : [];

  const allPrices: number[] = [];
  points.forEach((c) => {
    allPrices.push(c.high, c.low, c.close, c.average);
  });
  if (quote) {
    if (quote.referencePrice > 0) allPrices.push(quote.referencePrice);
    allPrices.push(quote.lastPrice, quote.avgPrice);
  }
  activeTargets.forEach((t) => allPrices.push(t.targetPrice));

  const validPrices = allPrices.filter((v) => Number.isFinite(v) && v > 0);
  let minP = validPrices.length > 0 ? Math.min(...validPrices) : 100;
  let maxP = validPrices.length > 0 ? Math.max(...validPrices) : 110;
  const span = Math.max(maxP - minP, minP * 0.01, 0.5);
  minP -= span * 0.12;
  maxP += span * 0.12;

  const xOf = (idx: number) =>
    points.length <= 1 ? pad.left + plotW / 2 : pad.left + (idx / (points.length - 1)) * plotW;
  const yOf = (price: number) => pad.top + ((maxP - price) / (maxP - minP)) * plotH;

  const pricePath = points
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(c.close).toFixed(1)}`)
    .join(' ');

  const vwapPath = points
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(c.average).toFixed(1)}`)
    .join(' ');

  const areaPath =
    points.length > 1
      ? `${pricePath} L ${xOf(points.length - 1).toFixed(1)} ${(pad.top + plotH).toFixed(1)} L ${xOf(0).toFixed(1)} ${(pad.top + plotH).toFixed(1)} Z`
      : '';

  const lineColor =
    quote && quote.change > 0
      ? '#ef4444'
      : quote && quote.change < 0
        ? '#22c55e'
        : '#38bdf8';

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => maxP - (maxP - minP) * t);

  return (
    <div className="rounded-2xl bg-[#111827] border border-[#1f2937] p-3.5 sm:p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">
            盤中走勢與目標價水位{' '}
            <span className="font-mono text-sky-400">{symbol}</span>
          </h3>
          <p className="text-[11px] text-slate-400">
            即時分時價、VWAP 均價線與水平目標價警示線
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-0.5 inline-block" style={{ backgroundColor: lineColor }} />
            分時現價
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-0.5 inline-block bg-amber-400" />
            VWAP
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-0.5 inline-block border-t border-dashed border-slate-400" />
            昨收平盤
          </span>
        </div>
      </div>

      <div data-testid="intraday-chart" className="w-full overflow-hidden">
        {points.length === 0 ? (
          <div className="h-[220px] flex items-center justify-center text-xs text-slate-500">
            尚無 {symbol} 的盤中走勢資料
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto max-h-[260px]"
            role="img"
            aria-label={`${symbol} 盤中價格走勢與目標價圖表`}
          >
            <defs>
              <linearGradient id="priceFillGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={lineColor} stopOpacity="0.22" />
                <stop offset="100%" stopColor={lineColor} stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal gridlines + Y labels */}
            {yTicks.map((val, idx) => {
              const y = yOf(val);
              return (
                <g key={idx}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={width - pad.right}
                    y2={y + 0.1}
                    stroke="#1f2937"
                    strokeWidth="1"
                  />
                  <text
                    x={width - pad.right + 6}
                    y={y + 3.5}
                    fill="#64748b"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatTwsePrice(val)}
                  </text>
                </g>
              );
            })}

            {/* Reference price (previous close) line */}
            {quote && quote.referencePrice > 0 && (
              <line
                x1={pad.left}
                y1={yOf(quote.referencePrice)}
                x2={width - pad.right}
                y2={yOf(quote.referencePrice) + 0.1}
                stroke="#64748b"
                strokeDasharray="4 4"
                strokeWidth="1"
              />
            )}

            {/* Area & Price & VWAP paths */}
            {areaPath && <path d={areaPath} fill="url(#priceFillGrad)" />}
            <path d={vwapPath} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 2" />
            <path d={pricePath} fill="none" stroke={lineColor} strokeWidth="2.2" strokeLinejoin="round" />

            {/* Target price horizontal lines */}
            {activeTargets.map((rule) => {
              const y = yOf(rule.targetPrice);
              const style = TARGET_TYPE_STYLES[rule.type];
              const label = `${style.shortLabel} ${formatConditionSymbol(rule.condition)}${formatTwsePrice(rule.targetPrice)}`;
              return (
                <g key={rule.id} data-target-line={rule.id}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={width - pad.right}
                    y2={y + 0.1}
                    stroke={style.stroke}
                    strokeWidth="1.5"
                    strokeDasharray="6 3"
                  />
                  <rect
                    x={pad.left + 4}
                    y={y - 14}
                    width={Math.max(82, label.length * 7.2)}
                    height={14}
                    rx={3}
                    fill="#0b0f17"
                    fillOpacity="0.9"
                    stroke={style.stroke}
                    strokeWidth="0.8"
                  />
                  <text
                    x={pad.left + 8}
                    y={y - 4}
                    fill={style.stroke}
                    fontSize="9.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {label}
                  </text>
                </g>
              );
            })}

            {/* Current Price Marker */}
            {quote && (
              <g>
                <circle
                  cx={xOf(points.length - 1)}
                  cy={yOf(quote.lastPrice)}
                  r="4"
                  fill={lineColor}
                  stroke="#0b0f17"
                  strokeWidth="1.5"
                />
                <rect
                  x={width - pad.right + 2}
                  y={yOf(quote.lastPrice) - 9}
                  width={72}
                  height={18}
                  rx={4}
                  fill={lineColor}
                />
                <text
                  x={width - pad.right + 38}
                  y={yOf(quote.lastPrice) + 3.5}
                  textAnchor="middle"
                  fill="#ffffff"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {formatTwsePrice(quote.lastPrice)}
                </text>
              </g>
            )}

            {/* X-axis timestamps */}
            {points.length > 0 &&
              [0, Math.floor(points.length / 2), points.length - 1]
                .filter((v, i, arr) => arr.indexOf(v) === i)
                .map((idx) => (
                  <text
                    key={idx}
                    x={xOf(idx)}
                    y={height - 6}
                    textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
                    fill="#64748b"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatTimeHHMM(points[idx]!.time)}
                  </text>
                ))}
          </svg>
        )}
      </div>
    </div>
  );
}
