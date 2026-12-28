import type { ServerEvent } from '@shared';

const BACKOFF_MS = [1000, 2000, 5000, 10000];
const UNAUTHORIZED = 4401;

/** The disposer connectEvents returns, which can also skip the backoff wait. */
export type EventsConnection = (() => void) & {
  /** Reconnect now instead of waiting out the backoff. Does nothing while connected or connecting. */
  retryNow: () => void;
};

/**
 * Live updates from the PC. Reconnects with 1, 2, 5, then 10 s waits; a 4401 close means this screen was removed, so it
 * stops and calls onUnauthorized. Returns a disposer.
 */
export function connectEvents(
  onEvent: (e: ServerEvent) => void,
  onStatus: (s: 'online' | 'offline') => void,
  onUnauthorized?: () => void,
  onRetry?: (r: { delayMs: number; failures: number } | null) => void,
): EventsConnection {
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;

  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sock = new WebSocket(`${proto}//${location.host}/ws`);
    ws = sock;
    sock.onopen = () => {
      if (stopped || ws !== sock) return;
      attempt = 0;
      onStatus('online');
    };
    sock.onmessage = (m) => {
      if (stopped || ws !== sock) return;
      try { onEvent(JSON.parse(String(m.data)) as ServerEvent); } catch { /* ignore malformed frames */ }
    };
    sock.onclose = (e) => {
      if (stopped || ws !== sock) return;
      ws = null;
      onStatus('offline');
      if (e.code === UNAUTHORIZED) {
        stopped = true;
        onUnauthorized?.();
        return;
      }
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
      const failures = attempt; // the drop itself is not a failed reconnect
      attempt++;
      timer = setTimeout(() => { timer = undefined; onRetry?.(null); open(); }, delay);
      onRetry?.({ delayMs: delay, failures });
    };
    sock.onerror = () => { /* a close event always follows */ };
  };

  open();
  const dispose = () => {
    stopped = true;
    clearTimeout(timer);
    const s = ws;
    ws = null;
    s?.close();
  };
  const retryNow = () => {
    if (stopped || timer === undefined) return; // connected, connecting, or stopped
    clearTimeout(timer);
    timer = undefined;
    onRetry?.(null);
    open();
  };
  return Object.assign(dispose, { retryNow });
}
