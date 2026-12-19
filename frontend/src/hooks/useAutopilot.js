// Autopilot was a Bybit-only feature and has been removed.
// This stub keeps the legacy hook signature so the Terminal component renders
// unchanged (the Autopilot tab is not shown because the exchange is Binance).
export function useAutopilot() {
  const noop = () => {};
  const checkResume = () => Promise.resolve(false);
  return {
    running: false,
    position: null,
    triggered: { tp40: false, tp50: false, sl60: false },
    livePrice: 0,
    logs: [],
    start: noop,
    stop: noop,
    checkResume,
  };
}
