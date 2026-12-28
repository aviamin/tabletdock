import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

export function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState(() => !!window.matchMedia?.(QUERY)?.matches);
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq?.addEventListener) return undefined;
    const on = () => setReduce(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduce;
}

/** The time now, updated at the start of every minute. */
export function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const wait = () => { const d = new Date(); return 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()); };
    const tick = () => { setNow(new Date()); t = setTimeout(tick, wait()); };
    t = setTimeout(tick, wait());
    return () => clearTimeout(t);
  }, []);
  return now;
}
