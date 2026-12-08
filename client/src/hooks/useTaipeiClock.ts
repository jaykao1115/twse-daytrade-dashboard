import { useEffect, useState } from 'react';
import { getMarketSession, type MarketSessionInfo } from '@twse/shared';

export function useTaipeiClock(): MarketSessionInfo {
  const [session, setSession] = useState<MarketSessionInfo>(() => getMarketSession(Date.now()));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSession(getMarketSession(Date.now()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return session;
}
