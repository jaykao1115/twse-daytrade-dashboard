import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  parsePremarketWatchlist,
  type ImportWatchlistResponse,
  type TargetPriceRule,
  type WatchlistItem,
} from '@twse/shared';
import { Download, FileJson, Upload, X } from 'lucide-react';

export interface WatchlistImportModalProps {
  open: boolean;
  watchlist: WatchlistItem[];
  targets: TargetPriceRule[];
  onClose: () => void;
  onImport: (payload: unknown) => Promise<ImportWatchlistResponse>;
}

const SAMPLE_JSON = JSON.stringify(
  {
    date: '2026-12-08',
    daytrade: ['2609', '2615', '2376'],
    swing: ['2308', '2881'],
  },
  null,
  2,
);

export function WatchlistImportModal({
  open,
  watchlist,
  targets,
  onClose,
  onImport,
}: WatchlistImportModalProps) {
  const [rawJson, setRawJson] = useState(SAMPLE_JSON);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const preview = useMemo(() => parsePremarketWatchlist(rawJson), [rawJson]);

  if (!open) return null;

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawJson(String(reader.result ?? ''));
      setError(null);
      setResultMsg(null);
    };
    reader.readAsText(file);
  };

  const handleExport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      daytrade: watchlist.filter((w) => w.category === 'daytrade').map((w) => w.symbol),
      swing: watchlist.filter((w) => w.category === 'swing').map((w) => w.symbol),
      dedup_codes: watchlist.map((w) => w.symbol),
      targets,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `twse-daytrade-watchlist.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResultMsg(null);
    let parsedObj: unknown;
    try {
      parsedObj = JSON.parse(rawJson);
    } catch {
      setError('JSON 語法錯誤，請檢查括號與引號');
      return;
    }

    setSubmitting(true);
    try {
      const res = await onImport(parsedObj);
      if (res.added.length > 0 || res.skipped.length > 0) {
        onClose();
      } else {
        setResultMsg('匯入完成：未發現可新增的股票代號。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '匯入失敗');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        data-testid="import-watchlist-modal"
        className="w-full max-w-lg rounded-2xl bg-[#111827] border border-[#1f2937] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-[#1f2937] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">匯入／匯出盤前觀察清單 JSON</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 cursor-pointer"
            aria-label="關閉匯入視窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-slate-400">
              相容 <code className="text-sky-300">twse-premarket-brief</code> 的{' '}
              <code className="text-sky-300">watchlist_YYYY-MM-DD.json</code> 格式
            </p>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] text-slate-200 hover:border-sky-500/50 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>選擇檔案</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={handleExport}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#1f2937] text-sky-300 hover:border-sky-500/50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>匯出目前清單</span>
              </button>
            </div>
          </div>

          <textarea
            data-testid="import-watchlist-textarea"
            rows={8}
            value={rawJson}
            onChange={(e) => {
              setRawJson(e.target.value);
              setError(null);
              setResultMsg(null);
            }}
            className="w-full p-3 rounded-xl bg-[#0b0f17] border border-[#1f2937] font-mono text-xs text-slate-100 focus:outline-none focus:border-sky-500"
          />

          <div className="p-2.5 rounded-xl bg-[#0b0f17] border border-[#1f2937] text-[11px]">
            {preview.ok ? (
              <div className="text-emerald-300">
                預覽有效代號（{preview.symbols.length} 檔）：
                <span className="font-mono ml-1 text-slate-200">
                  {preview.symbols.join(', ') || '（無）'}
                </span>
              </div>
            ) : (
              <div className="text-rose-300">解析提示：{preview.error}</div>
            )}
          </div>

          {error && (
            <div className="text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
              {error}
            </div>
          )}
          {resultMsg && (
            <div className="text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2">
              {resultMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1f2937]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-[#0b0f17] border border-[#1f2937] text-slate-300 hover:text-white cursor-pointer"
            >
              關閉
            </button>
            <button
              type="submit"
              data-testid="confirm-import-btn"
              disabled={submitting}
              className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {submitting ? '匯入中...' : '確認匯入'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
