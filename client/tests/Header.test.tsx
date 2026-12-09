// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  getMarketSession,
  type AlertEvent,
  type FugleStatus,
  type MarketSessionInfo,
} from '@twse/shared';
import { Header, type HeaderProps } from '../src/components/Header';

function makeSession(overrides: Partial<MarketSessionInfo> = {}): MarketSessionInfo {
  return {
    ...getMarketSession(Date.UTC(2026, 11, 9, 1, 35, 0)),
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

function makeAlert(overrides: Partial<AlertEvent> = {}): AlertEvent {
  return {
    id: 'alert-1',
    ruleId: 'rule-1',
    symbol: '2330',
    name: '台積電',
    type: 'breakout',
    condition: 'gte',
    targetPrice: 1005,
    triggerPrice: 1010,
    timestamp: Date.UTC(2026, 11, 9, 1, 30, 0),
    acknowledged: false,
    ...overrides,
  };
}

function renderHeader(overrides: Partial<HeaderProps> = {}) {
  const alerts = overrides.alerts ?? [];
  const unackAlertCount =
    overrides.unackAlertCount ?? alerts.filter((a) => !a.acknowledged).length;

  const props: HeaderProps = {
    mode: 'demo',
    connected: true,
    session: makeSession(),
    simRunning: true,
    simSpeed: 1,
    fugleStatus: makeFugleStatus(),
    unackAlertCount,
    alerts,
    muted: false,
    onToggleMute: vi.fn(),
    onToggleSimRunning: vi.fn(),
    onChangeSimSpeed: vi.fn(),
    onResetSim: vi.fn(),
    onOpenImport: vi.fn(),
    onOpenSettings: vi.fn(),
    onAckAlert: vi.fn(async () => {}),
    onAckAllAlerts: vi.fn(async () => {}),
    onSelectSymbol: vi.fn(),
    onJumpToAlertLog: vi.fn(),
    ...overrides,
  };

  return {
    props,
    ...render(<Header {...props} />),
  };
}

describe('Header alert notification bell & popover', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders an accessible clickable bell button for 0 and >0 unread counts and avoids mute regex collisions', () => {
    const muteRegex = /靜音|取消靜音|音效|聲音|提示音|Mute|Unmute|Audio|Sound|🔇|🔊|🔈/i;

    const { rerender, props } = renderHeader({ alerts: [], unackAlertCount: 0 });
    const bellBtn = screen.getByTestId('alert-bell-btn');

    expect(bellBtn.tagName).toBe('BUTTON');
    expect(bellBtn.getAttribute('type')).toBe('button');
    expect(bellBtn.getAttribute('aria-expanded')).toBe('false');
    expect(bellBtn.getAttribute('aria-haspopup')).toBe('dialog');
    expect(bellBtn.getAttribute('aria-controls')).toBe('header-alert-popover');
    expect(bellBtn.getAttribute('aria-label')).toBe('警示通知（無未讀）');
    expect(bellBtn.getAttribute('aria-label')).not.toMatch(muteRegex);
    expect(bellBtn.textContent?.trim()).toBe('0');
    expect(screen.queryByTestId('alert-popover')).toBeNull();

    const unreadAlert = makeAlert({ id: 'a-1', acknowledged: false });
    rerender(<Header {...props} alerts={[unreadAlert]} unackAlertCount={1} />);

    expect(bellBtn.getAttribute('aria-label')).toBe('警示通知（1 則未讀）');
    expect(bellBtn.getAttribute('aria-label')).not.toMatch(muteRegex);
    expect(bellBtn.textContent?.trim()).toBe('1');
  });

  it('toggles popover on click and dismisses on Escape (restoring focus) and outside click', () => {
    renderHeader({ alerts: [makeAlert()] });
    const bellBtn = screen.getByTestId('alert-bell-btn');

    // Open via click
    fireEvent.click(bellBtn);
    expect(bellBtn.getAttribute('aria-expanded')).toBe('true');
    const popover = screen.getByTestId('alert-popover');
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(popover.getAttribute('id')).toBe('header-alert-popover');

    // Toggle closed via second click
    fireEvent.click(bellBtn);
    expect(bellBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('alert-popover')).toBeNull();

    // Open again, dismiss via Escape and restore focus to bell button
    fireEvent.click(bellBtn);
    expect(screen.getByTestId('alert-popover')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('alert-popover')).toBeNull();
    expect(bellBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(bellBtn);

    // Open again, dismiss via outside pointerdown
    fireEvent.click(bellBtn);
    expect(screen.getByTestId('alert-popover')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('alert-popover')).toBeNull();
    expect(bellBtn.getAttribute('aria-expanded')).toBe('false');
  });

  it('sorts unread alerts before acknowledged alerts and preserves recency within groups', () => {
    const alerts: AlertEvent[] = [
      makeAlert({ id: 'ack-newest', symbol: '2317', name: '鴻海', acknowledged: true }),
      makeAlert({ id: 'unread-1', symbol: '2330', name: '台積電', acknowledged: false }),
      makeAlert({ id: 'ack-older', symbol: '2454', name: '聯發科', acknowledged: true }),
      makeAlert({ id: 'unread-2', symbol: '2603', name: '長榮', acknowledged: false }),
    ];

    renderHeader({ alerts });
    fireEvent.click(screen.getByTestId('alert-bell-btn'));

    const popover = screen.getByTestId('alert-popover');
    const text = popover.textContent ?? '';
    const idx2330 = text.indexOf('2330');
    const idx2603 = text.indexOf('2603');
    const idx2317 = text.indexOf('2317');
    const idx2454 = text.indexOf('2454');

    expect(idx2330).toBeGreaterThan(-1);
    expect(idx2603).toBeGreaterThan(idx2330);
    expect(idx2317).toBeGreaterThan(idx2603);
    expect(idx2454).toBeGreaterThan(idx2317);
  });

  it('supports single ack (keeping popover open) and ack-all button without Clear/清空 labels', () => {
    const clearRegex = /清除|清空|Clear/i;
    const alerts: AlertEvent[] = [
      makeAlert({ id: 'u-1', symbol: '2330', acknowledged: false }),
      makeAlert({ id: 'u-2', symbol: '2317', name: '鴻海', acknowledged: false }),
    ];

    const { props } = renderHeader({ alerts });
    fireEvent.click(screen.getByTestId('alert-bell-btn'));

    const popover = screen.getByTestId('alert-popover');

    // Ensure no button inside popover matches Clear/清空 regex
    const popoverButtons = within(popover).getAllByRole('button');
    for (const btn of popoverButtons) {
      expect(btn.textContent ?? '').not.toMatch(clearRegex);
      expect(btn.getAttribute('aria-label') ?? '').not.toMatch(clearRegex);
    }

    // Single ack calls onAckAlert with the alert id and keeps popover open
    const singleAckButtons = within(popover).getAllByRole('button', { name: '確認' });
    expect(singleAckButtons).toHaveLength(2);
    fireEvent.click(singleAckButtons[0]!);
    expect(props.onAckAlert).toHaveBeenCalledTimes(1);
    expect(props.onAckAlert).toHaveBeenCalledWith('u-1');
    expect(screen.getByTestId('alert-popover')).toBeTruthy();

    // Ack-all button calls onAckAllAlerts
    const ackAllBtn = screen.getByTestId('alert-popover-ack-all-btn');
    fireEvent.click(ackAllBtn);
    expect(props.onAckAllAlerts).toHaveBeenCalledTimes(1);
  });

  it('calls onSelectSymbol and closes popover when clicking an alert row', () => {
    const alerts = [makeAlert({ id: 'u-1', symbol: '2454', name: '聯發科', acknowledged: false })];
    const { props } = renderHeader({ alerts });

    fireEvent.click(screen.getByTestId('alert-bell-btn'));
    const popover = screen.getByTestId('alert-popover');
    fireEvent.click(within(popover).getByText('2454'));

    expect(props.onSelectSymbol).toHaveBeenCalledTimes(1);
    expect(props.onSelectSymbol).toHaveBeenCalledWith('2454');
    expect(screen.queryByTestId('alert-popover')).toBeNull();
  });

  it('calls onJumpToAlertLog and closes popover when clicking 查看完整警示紀錄', () => {
    const { props } = renderHeader({ alerts: [makeAlert()] });

    fireEvent.click(screen.getByTestId('alert-bell-btn'));
    fireEvent.click(screen.getByTestId('alert-popover-jump-log-btn'));

    expect(props.onJumpToAlertLog).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('alert-popover')).toBeNull();
  });

  it('renders a clean empty state and hides ack-all when there are no alerts', () => {
    renderHeader({ alerts: [], unackAlertCount: 0 });

    fireEvent.click(screen.getByTestId('alert-bell-btn'));
    const popover = screen.getByTestId('alert-popover');

    expect(popover.textContent).toContain('尚無觸發警示紀錄');
    expect(screen.queryByTestId('alert-popover-ack-all-btn')).toBeNull();
  });

  it('catches rejected promises from single ack and ack-all without unhandled rejections', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const onAckAlert = vi.fn(async () => {
        throw new Error('network error');
      });
      const onAckAllAlerts = vi.fn(async () => {
        throw new Error('bulk network error');
      });

      renderHeader({
        alerts: [makeAlert({ id: 'u-err', acknowledged: false })],
        onAckAlert,
        onAckAllAlerts,
      });

      fireEvent.click(screen.getByTestId('alert-bell-btn'));
      const popover = screen.getByTestId('alert-popover');

      fireEvent.click(within(popover).getByRole('button', { name: '確認' }));
      fireEvent.click(screen.getByTestId('alert-popover-ack-all-btn'));

      // Flush microtasks/macrotasks to ensure any unhandledRejection would surface
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(onAckAlert).toHaveBeenCalledWith('u-err');
      expect(onAckAllAlerts).toHaveBeenCalledTimes(1);
      expect(unhandled).toHaveLength(0);
      expect(screen.getByTestId('alert-popover')).toBeTruthy();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
