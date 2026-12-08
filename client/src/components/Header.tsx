import type {
  DataSourceMode,
  FugleStatus,
  MarketSessionInfo,
  SimSpeed,
} from '@twse/shared';
import {
  Activity,
  Bell,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Upload,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';

export interface HeaderProps {
  mode: DataSourceMode;
  connected: boolean;
  session: MarketSessionInfo;
  simRunning: boolean;
  simSpeed: SimSpeed;
  fugleStatus: FugleStatus;
  unackAlertCount: number;
  muted: boolean;
  onToggleMute: () => void;
  onToggleSimRunning: () => void;
  onChangeSimSpeed: (speed: SimSpeed) => void;
  onResetSim: () => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
}

export function Header({
  mode,
  connected,
  session,
  simRunning,
  simSpeed,
  fugleStatus,
  unackAlertCount,
  muted,
  onToggleMute,
  onToggleSimRunning,
  onChangeSimSpeed,
  onResetSim,
  onOpenImport,
  onOpenSettings,
}: HeaderProps) {
  const isLive = mode === 'live';

  const v6Tone =
    session.v6Phase === 'FORCE_EXIT_WARNING'
      ? 'bg-red-500/20 text-red-300 border-red-500/40'
      : session.v6Phase === 'ENTRY_WINDOW'
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
        : session.v6Phase === 'NO_NEW_ENTRY'
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
          : 'bg-slate-800 text-slate-400 border-slate-700';

  return (
    <header className="sticky top-0 z-30 border-b border-[#1f2937] bg-[#0b0f17]/95 backdrop-blur">
      {/* Mode Banner */}
      <div
        data-testid="mode-banner"
        className={`px-3 sm:px-5 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2 border-b ${
          isLive
            ? 'bg-red-500/15 border-red-500/30 text-red-200'
            : 'bg-amber-500/15 border-amber-500/30 text-amber-200'
        }`}
      >
        <div className="flex items-center gap-2 font-semibold">
          <span
            className={`inline-block w-2 h-2 rounded-full ${
              isLive ? 'bg-red-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          <span>{isLive ? '富果即時 LIVE' : '模擬盤中 DEMO'}</span>
          <span className="hidden sm:inline font-normal text-[11px] opacity-85">
            {isLive
              ? `Fugle MarketData v1.0｜WS 插槽 ${fugleStatus.wsSlotsUsed}/${fugleStatus.wsSlotsMax}${
                  fugleStatus.rateLimitRemaining !== null
                    ? `｜REST 餘額 ${fugleStatus.rateLimitRemaining}`
                    : ''
                }`
              : '內建台股 Tick-Accurate 盤中模擬引擎（免 API Key 即開即用，可於設定切換富果即時行情）'}
          </span>
        </div>

        {isLive && fugleStatus.lastError && (
          <span className="text-[11px] text-rose-300 truncate max-w-md">
            {fugleStatus.lastError}
          </span>
        )}
      </div>

      {/* Main Toolbar */}
      <div className="max-w-[1600px] mx-auto px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Title + Clock */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/35 flex items-center justify-center text-sky-400">
              <Activity className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold text-white leading-tight">
                台股當沖即時目標價儀表板
              </h1>
              <p className="text-[10px] text-slate-400 hidden sm:block">
                TWSE Intraday Target Monitor · 紅漲綠跌 · 富果 Fugle API
              </p>
            </div>
          </div>

          <div className="h-6 w-px bg-[#1f2937] hidden md:block" />

          {/* Taipei Clock & Session Badge */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-semibold text-slate-100 tabular-nums bg-[#111827] border border-[#1f2937] px-2.5 py-1 rounded-lg">
              {session.taipeiDateStr} {session.taipeiTimeStr}
              <span className="text-[10px] text-slate-400 ml-1">TPE</span>
            </span>
            <span
              data-testid="session-badge"
              className="px-2.5 py-1 rounded-lg border text-[11px] font-medium bg-sky-500/15 text-sky-300 border-sky-500/35"
            >
              {session.label}
            </span>
            <span
              className={`px-2 py-1 rounded-lg border text-[11px] font-medium hidden lg:inline-flex ${v6Tone}`}
              title={`距離 ${session.nextTransition.label}：${session.nextTransition.countdownStr}`}
            >
              v6：{session.v6Label}
            </span>
          </div>
        </div>

        {/* Right: Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* WS Connection Indicator */}
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
              connected
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
            }`}
          >
            {connected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{connected ? '已連線' : '重新連線中'}</span>
          </span>

          {/* Demo Playback Controls */}
          {!isLive && (
            <div className="flex items-center gap-1 bg-[#111827] border border-[#1f2937] rounded-lg p-1">
              <button
                type="button"
                data-testid="sim-play-pause-btn"
                onClick={onToggleSimRunning}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-slate-200 hover:bg-[#1f2937] transition cursor-pointer"
                title={simRunning ? '暫停模擬行情' : '開始模擬行情'}
              >
                {simRunning ? (
                  <>
                    <Pause className="w-3.5 h-3.5 text-amber-400" />
                    <span className="hidden sm:inline">暫停</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="hidden sm:inline">播放</span>
                  </>
                )}
              </button>
              <select
                data-testid="sim-speed-select"
                aria-label="模擬行情速度"
                value={simSpeed}
                onChange={(e) => onChangeSimSpeed(Number(e.target.value) as SimSpeed)}
                className="bg-[#0b0f17] border border-[#1f2937] text-xs text-slate-200 rounded px-1.5 py-1 tabular-nums focus:outline-none focus:border-sky-500 cursor-pointer"
              >
                <option value={1}>1x</option>
                <option value={2}>2x</option>
                <option value={5}>5x</option>
              </select>
              <button
                type="button"
                onClick={onResetSim}
                className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-[#1f2937] transition cursor-pointer"
                title="重設模擬盤中走勢"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Audio Mute */}
          <button
            type="button"
            onClick={onToggleMute}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs text-slate-200 hover:border-slate-600 transition cursor-pointer"
            title={muted ? '開啟警示音效' : '靜音警示音效'}
          >
            {muted ? (
              <VolumeX className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <Volume2 className="w-3.5 h-3.5 text-sky-400" />
            )}
            <span className="hidden md:inline">{muted ? '已靜音' : '音效開'}</span>
          </button>

          {/* Alert Badge */}
          <div className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs tabular-nums">
            <Bell
              className={`w-3.5 h-3.5 ${
                unackAlertCount > 0 ? 'text-amber-400 animate-bounce' : 'text-slate-400'
              }`}
            />
            <span className={unackAlertCount > 0 ? 'text-amber-300 font-bold' : 'text-slate-400'}>
              {unackAlertCount}
            </span>
          </div>

          {/* Watchlist Import */}
          <button
            type="button"
            data-testid="import-watchlist-btn"
            onClick={onOpenImport}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#111827] border border-[#1f2937] text-xs font-medium text-slate-200 hover:border-sky-500/60 hover:text-sky-300 transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">匯入清單</span>
          </button>

          {/* Settings / Fugle API */}
          <button
            type="button"
            data-testid="open-settings-btn"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-xs font-medium text-sky-300 hover:bg-sky-500/25 transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>設定 / 富果 API</span>
          </button>
        </div>
      </div>
    </header>
  );
}
