import type {
  AddWatchlistRequest,
  AddWatchlistResponse,
  AlertResponse,
  AlertsResponse,
  AppConfigResponse,
  CandlesResponse,
  ClearAlertsResponse,
  CreateTargetRequest,
  DeleteTargetResponse,
  DeleteWatchlistResponse,
  HealthResponse,
  ImportWatchlistResponse,
  PulseWatchlistSnapshot,
  QuoteSnapshot,
  QuotesResponse,
  SimControlRequest,
  SimControlResponse,
  SimTriggerPriceRequest,
  SimTriggerPriceResponse,
  TargetPriceRule,
  TargetResponse,
  TargetsResponse,
  UpdateConfigRequest,
  UpdateTargetRequest,
  WatchlistItem,
  WatchlistResponse,
} from '@twse/shared';

export interface PulseSnapshotApiResponse {
  snapshot: PulseWatchlistSnapshot | null;
  pulseSyncedDate: string | null;
}

export interface PulseSyncApiResponse {
  applied: boolean;
  tradingDate: string;
  watchlistCount: number;
  targetCount: number;
  watchlist: WatchlistItem[];
  targets: TargetPriceRule[];
  quotes: Record<string, QuoteSnapshot>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errObj = (data ?? {}) as { error?: string; code?: string };
    throw new ApiError(
      errObj.error ?? `請求失敗 (HTTP ${res.status})`,
      res.status,
      errObj.code,
    );
  }

  return data as T;
}

export const apiClient = {
  getHealth: () => requestJson<HealthResponse>('/api/health'),
  getConfig: () => requestJson<AppConfigResponse>('/api/config'),
  updateConfig: (body: UpdateConfigRequest) =>
    requestJson<AppConfigResponse>('/api/config', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getWatchlist: () => requestJson<WatchlistResponse>('/api/watchlist'),
  addWatchlist: (body: AddWatchlistRequest) =>
    requestJson<AddWatchlistResponse>('/api/watchlist', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteWatchlist: (symbol: string) =>
    requestJson<DeleteWatchlistResponse>(`/api/watchlist/${encodeURIComponent(symbol)}`, {
      method: 'DELETE',
    }),
  importWatchlist: (payload: unknown) =>
    requestJson<ImportWatchlistResponse>('/api/import/watchlist', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTargets: (symbol?: string) =>
    requestJson<TargetsResponse>(
      symbol ? `/api/targets?symbol=${encodeURIComponent(symbol)}` : '/api/targets',
    ),
  createTarget: (body: CreateTargetRequest) =>
    requestJson<TargetResponse>('/api/targets', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateTarget: (id: string, body: UpdateTargetRequest) =>
    requestJson<TargetResponse>(`/api/targets/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteTarget: (id: string) =>
    requestJson<DeleteTargetResponse>(`/api/targets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getQuotes: () => requestJson<QuotesResponse>('/api/quotes'),
  getCandles: (symbol: string) =>
    requestJson<CandlesResponse>(`/api/candles/${encodeURIComponent(symbol)}`),

  getAlerts: () => requestJson<AlertsResponse>('/api/alerts'),
  ackAlert: (id: string) =>
    requestJson<AlertResponse>(`/api/alerts/${encodeURIComponent(id)}/ack`, {
      method: 'POST',
    }),
  clearAlerts: () =>
    requestJson<ClearAlertsResponse>('/api/alerts', {
      method: 'DELETE',
    }),

  controlSim: (body: SimControlRequest) =>
    requestJson<SimControlResponse>('/api/sim/control', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  triggerSimPrice: (body: SimTriggerPriceRequest) =>
    requestJson<SimTriggerPriceResponse>('/api/sim/trigger-price', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPulseSnapshot: () => requestJson<PulseSnapshotApiResponse>('/api/pulse/snapshot'),
  syncPulseWatchlist: () =>
    requestJson<PulseSyncApiResponse>('/api/pulse/sync', {
      method: 'POST',
    }),
};
