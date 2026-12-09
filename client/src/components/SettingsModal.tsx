import { useEffect, useState, type FormEvent } from 'react';
import type {
  AppConfigResponse,
  DataSourceMode,
  FugleStatus,
  UpdateConfigRequest,
} from '@twse/shared';
import { ExternalLink, KeyRound, Shield, Trash2, X } from 'lucide-react';
import { IS_PAGES_MODE } from '../hooks/useMarketStream';

export interface SettingsModalProps {
  open: boolean;
  config: AppConfigResponse;
  fugleStatus: FugleStatus;
  onClose: () => void;
  onSaveConfig: (body: UpdateConfigRequest) => Promise<AppConfigResponse>;
  isPagesMode?: boolean;
}

export function SettingsModal({
  open,
  config,
  fugleStatus,
  onClose,
  onSaveConfig,
  isPagesMode = IS_PAGES_MODE,
}: SettingsModalProps) {
  const [mode, setMode] = useState<DataSourceMode>(config.mode);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [feeDiscount, setFeeDiscount] = useState(String(config.feeDiscount));
  const [maxPriceTwd, setMaxPriceTwd] = useState(String(config.v6Guardrails.maxPriceTwd));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Sync form fields only when the modal opens so background WS status updates
  // never clobber the user's in-progress selection.
  useEffect(() => {
    if (!open) return;
    setMode(config.mode);
    setApiKeyInput('');
    setFeeDiscount(String(config.feeDiscount));
    setMaxPriceTwd(String(config.v6Guardrails.maxPriceTwd));
    setError(null);
    setNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const keyToSubmit = apiKeyInput.trim();
    // Immediately wipe plaintext API key from React state & DOM before awaiting network I/O
    setApiKeyInput('');
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload: UpdateConfigRequest = {
        mode,
        feeDiscount: Number(feeDiscount),
        v6Guardrails: {
          maxPriceTwd: Number(maxPriceTwd) || config.v6Guardrails.maxPriceTwd,
        },
      };
      if (keyToSubmit.length > 0) {
        payload.fugleApiKey = keyToSubmit;
      }
      await onSaveConfig(payload);
      setNotice('設定已更新');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存設定失敗');
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    setError(null);
    try {
      const wasLive = mode === 'live';
      const updated = await onSaveConfig({ fugleApiKey: '' });
      setApiKeyInput('');
      setMode(updated.mode);
      setNotice(
        isPagesMode
          ? wasLive && updated.mode === 'demo'
            ? '已清除瀏覽器本機儲存的 Fugle API Key，並切回模擬盤中 DEMO'
            : '已清除瀏覽器本機儲存的 Fugle API Key'
          : '已清除記憶體中的 Fugle API Key',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '清除失敗');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        data-testid="settings-modal"
        className="w-full max-w-lg rounded-2xl bg-[#111827] border border-[#1f2937] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-[#1f2937] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">資料來源與富果 Fugle API 設定</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 cursor-pointer"
            aria-label="關閉設定"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {/* Mode Select */}
          <label className="block space-y-1.5">
            <span className="text-slate-300 font-medium block">行情資料來源模式</span>
            <select
              data-testid="mode-select"
              value={mode}
              onChange={(e) => setMode(e.target.value as DataSourceMode)}
              className="w-full px-3 py-2 rounded-xl bg-[#0b0f17] border border-[#1f2937] text-slate-100 focus:outline-none focus:border-sky-500"
            >
              <option value="demo">模擬盤中 DEMO（免 API Key，內建台股 Tick 模擬引擎）</option>
              <option value="live">富果即時 LIVE（Fugle MarketData v1.0 即時行情）</option>
            </select>
          </label>

          {/* Fugle API Key */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-300 font-medium">Fugle MarketData API Key</span>
              <a
                href="https://developer.fugle.tw/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 text-[11px]"
              >
                <span>前往富果開發者平台申請</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {config.fugleKeyConfigured && (
              <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200">
                <span className="font-mono">
                  {isPagesMode
                    ? `已設定（已保存於此瀏覽器 localStorage）：${config.fugleKeyMasked ?? '****'}`
                    : `已設定（僅存於伺服器記憶體）：${config.fugleKeyMasked ?? '****'}`}
                </span>
                <button
                  type="button"
                  data-testid="clear-fugle-key-btn"
                  onClick={() => void handleClearKey()}
                  disabled={saving}
                  className="inline-flex items-center gap-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清除</span>
                </button>
              </div>
            )}

            <input
              type="password"
              data-testid="fugle-key-input"
              value={apiKeyInput}
              onChange={(e) => {
                const val = e.target.value;
                setApiKeyInput(val);
                if (val.trim().length > 0 && mode === 'demo') {
                  setMode('live');
                }
              }}
              placeholder={
                config.fugleKeyConfigured
                  ? '若要更換請輸入新的 API Key（留空則維持現有）'
                  : '貼上您的 Fugle MarketData API Key（填入後自動切換至富果即時 LIVE）'
              }
              autoComplete="off"
              className="w-full px-3 py-2 rounded-xl bg-[#0b0f17] border border-[#1f2937] font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
            <p className="text-[11px] text-slate-400 flex items-center gap-1">
              <Shield className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>
                {isPagesMode
                  ? '靜態網頁模式會將 API Key 與模式保存於此瀏覽器本機（localStorage），重整網頁後仍會自動保留並直連富果加密 WebSocket；若使用公用電腦，離開前請按上方「清除」移除金鑰。'
                  : 'API Key 僅保存於後端記憶體，絕不寫入磁碟、不回傳明文，也不暴露於瀏覽器。'}
              </span>
            </p>
          </div>

          {/* Fugle Status Telemetry */}
          <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-[#0b0f17] border border-[#1f2937] tabular-nums">
            <div>
              <div className="text-[10px] text-slate-400">Free 方案 WS 訂閱插槽</div>
              <div className="font-mono font-bold text-slate-100 mt-0.5">
                {fugleStatus.wsSlotsUsed} / {fugleStatus.wsSlotsMax} 檔
              </div>
              <div className="text-[10px] text-slate-500">超出 5 檔自動切換 REST 節流輪詢</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">REST Rate Limit 剩餘</div>
              <div className="font-mono font-bold text-slate-100 mt-0.5">
                {fugleStatus.rateLimitRemaining !== null ? `${fugleStatus.rateLimitRemaining} 次` : '--'}
              </div>
              <div className="text-[10px] text-slate-500">Free 上限 60 次 / 分鐘</div>
            </div>
            {fugleStatus.lastError && (
              <div className="col-span-2 text-[11px] text-rose-300 pt-1 border-t border-[#1f2937]">
                最近狀態：{fugleStatus.lastError}
              </div>
            )}
          </div>

          {/* Fee Discount & Guardrail */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-slate-300 block">券商手續費折數（如 0.28 = 2.8折）</span>
              <input
                type="number"
                step="0.01"
                min={0}
                max={1}
                value={feeDiscount}
                onChange={(e) => setFeeDiscount(e.target.value)}
                className="w-full px-3 py-1.5 rounded-xl bg-[#0b0f17] border border-[#1f2937] font-mono text-slate-100 tabular-nums focus:outline-none focus:border-sky-500"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-300 block">v6 單股股價上限（TWD）</span>
              <input
                type="number"
                step={10}
                min={10}
                value={maxPriceTwd}
                onChange={(e) => setMaxPriceTwd(e.target.value)}
                className="w-full px-3 py-1.5 rounded-xl bg-[#0b0f17] border border-[#1f2937] font-mono text-slate-100 tabular-nums focus:outline-none focus:border-sky-500"
              />
            </label>
          </div>

          {error && (
            <div className="text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
              {error}
            </div>
          )}
          {notice && (
            <div className="text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2">
              {notice}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1f2937]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-[#0b0f17] border border-[#1f2937] text-slate-300 hover:text-white cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="save-settings-btn"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {saving ? '套用中...' : '儲存並套用'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
