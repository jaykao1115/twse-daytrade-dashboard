// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_FEE_DISCOUNT, DEFAULT_V6_GUARDRAILS, type AppConfigResponse, type FugleStatus } from '@twse/shared';
import { SettingsModal } from '../src/components/SettingsModal';

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    mode: 'demo',
    fugleKeyConfigured: false,
    fugleKeyMasked: null,
    simRunning: true,
    simSpeed: 1,
    feeDiscount: DEFAULT_FEE_DISCOUNT,
    v6Guardrails: { ...DEFAULT_V6_GUARDRAILS },
    ...overrides,
  };
}

function makeFugleStatus(overrides: Partial<FugleStatus> = {}): FugleStatus {
  return {
    configured: false,
    wsSlotsUsed: 0,
    wsSlotsMax: 5,
    rateLimitRemaining: null,
    lastError: null,
    ...overrides,
  };
}

describe('SettingsModal', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders GitHub Pages localStorage copy when isPagesMode=true', () => {
    render(
      <SettingsModal
        open={true}
        isPagesMode={true}
        config={makeConfig({
          mode: 'live',
          fugleKeyConfigured: true,
          fugleKeyMasked: 'FUGL****9988',
        })}
        fugleStatus={makeFugleStatus({ configured: true })}
        onClose={vi.fn()}
        onSaveConfig={vi.fn()}
      />,
    );

    const modal = screen.getByTestId('settings-modal');
    expect(modal.textContent).toContain('已設定（已保存於此瀏覽器 localStorage）：FUGL****9988');
    expect(modal.textContent).toContain('靜態網頁模式會將 API Key 與模式保存於此瀏覽器本機（localStorage）');
    expect(screen.getByTestId('clear-fugle-key-btn').textContent).toContain('清除');
  });

  it('renders full-stack server-memory copy when isPagesMode=false', () => {
    render(
      <SettingsModal
        open={true}
        isPagesMode={false}
        config={makeConfig({
          mode: 'live',
          fugleKeyConfigured: true,
          fugleKeyMasked: 'FUGL****1122',
        })}
        fugleStatus={makeFugleStatus({ configured: true })}
        onClose={vi.fn()}
        onSaveConfig={vi.fn()}
      />,
    );

    const modal = screen.getByTestId('settings-modal');
    expect(modal.textContent).toContain('已設定（僅存於伺服器記憶體）：FUGL****1122');
    expect(modal.textContent).toContain(
      'API Key 僅保存於後端記憶體，絕不寫入磁碟、不回傳明文，也不暴露於瀏覽器。',
    );
  });

  it('wipes API key input immediately on submit and never renders raw key in DOM', async () => {
    const secret = 'FUGLE_RAW_SECRET_KEY_778899';
    const onClose = vi.fn();
    let resolveSave!: (cfg: AppConfigResponse) => void;
    const onSaveConfig = vi.fn(
      () =>
        new Promise<AppConfigResponse>((resolve) => {
          resolveSave = resolve;
        }),
    );

    render(
      <SettingsModal
        open={true}
        isPagesMode={true}
        config={makeConfig({ mode: 'demo' })}
        fugleStatus={makeFugleStatus()}
        onClose={onClose}
        onSaveConfig={onSaveConfig}
      />,
    );

    const input = screen.getByTestId('fugle-key-input') as HTMLInputElement;
    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;

    fireEvent.change(input, { target: { value: `  ${secret}  ` } });
    // Auto-switches from demo to live when typing a non-empty key
    expect(modeSelect.value).toBe('live');

    fireEvent.submit(input.closest('form')!);

    // Input must be wiped immediately before onSaveConfig resolves
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(secret);
    expect(onSaveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'live',
        fugleApiKey: secret,
      }),
    );

    resolveSave(
      makeConfig({
        mode: 'live',
        fugleKeyConfigured: true,
        fugleKeyMasked: 'FUGL****8899',
      }),
    );
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('syncs mode dropdown and shows Pages notice when clearing key in Pages mode', async () => {
    const onSaveConfig = vi.fn(async () =>
      makeConfig({
        mode: 'demo',
        fugleKeyConfigured: false,
        fugleKeyMasked: null,
      }),
    );

    render(
      <SettingsModal
        open={true}
        isPagesMode={true}
        config={makeConfig({
          mode: 'live',
          fugleKeyConfigured: true,
          fugleKeyMasked: 'FUGL****9988',
        })}
        fugleStatus={makeFugleStatus({ configured: true })}
        onClose={vi.fn()}
        onSaveConfig={onSaveConfig}
      />,
    );

    const modeSelect = screen.getByTestId('mode-select') as HTMLSelectElement;
    expect(modeSelect.value).toBe('live');

    fireEvent.click(screen.getByTestId('clear-fugle-key-btn'));

    await waitFor(() => {
      expect(onSaveConfig).toHaveBeenCalledWith({ fugleApiKey: '' });
      expect(modeSelect.value).toBe('demo');
      expect(screen.getByTestId('settings-modal').textContent).toContain(
        '已清除瀏覽器本機儲存的 Fugle API Key，並切回模擬盤中 DEMO',
      );
    });
  });

  it('shows demo-only Pages clear notice when clearing key while already in demo mode', async () => {
    const onSaveConfig = vi.fn(async () =>
      makeConfig({
        mode: 'demo',
        fugleKeyConfigured: false,
        fugleKeyMasked: null,
      }),
    );

    render(
      <SettingsModal
        open={true}
        isPagesMode={true}
        config={makeConfig({
          mode: 'demo',
          fugleKeyConfigured: true,
          fugleKeyMasked: 'FUGL****9988',
        })}
        fugleStatus={makeFugleStatus({ configured: true })}
        onClose={vi.fn()}
        onSaveConfig={onSaveConfig}
      />,
    );

    fireEvent.click(screen.getByTestId('clear-fugle-key-btn'));

    await waitFor(() => {
      expect(onSaveConfig).toHaveBeenCalledWith({ fugleApiKey: '' });
      const text = screen.getByTestId('settings-modal').textContent ?? '';
      expect(text).toContain('已清除瀏覽器本機儲存的 Fugle API Key');
      expect(text).not.toContain('並切回模擬盤中 DEMO');
    });
  });

  it('shows full-stack clear notice when clearing key in full-stack mode', async () => {
    const onSaveConfig = vi.fn(async () =>
      makeConfig({
        mode: 'live',
        fugleKeyConfigured: false,
        fugleKeyMasked: null,
      }),
    );

    render(
      <SettingsModal
        open={true}
        isPagesMode={false}
        config={makeConfig({
          mode: 'live',
          fugleKeyConfigured: true,
          fugleKeyMasked: 'FUGL****9988',
        })}
        fugleStatus={makeFugleStatus({ configured: true })}
        onClose={vi.fn()}
        onSaveConfig={onSaveConfig}
      />,
    );

    fireEvent.click(screen.getByTestId('clear-fugle-key-btn'));

    await waitFor(() => {
      expect(onSaveConfig).toHaveBeenCalledWith({ fugleApiKey: '' });
      expect(screen.getByTestId('settings-modal').textContent).toContain(
        '已清除記憶體中的 Fugle API Key',
      );
    });
  });
});
