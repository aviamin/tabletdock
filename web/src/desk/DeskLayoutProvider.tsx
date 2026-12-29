/**
 * One layout controller per app, for the page on show: Settings and the desk share one copy, one debounce and one
 * version. Two copies would each keep their own version, and a switch in Settings after an edit on the desk would meet a
 * 409 and be lost. Changing the page swaps the controller before the next paint; the old one flushes its save.
 */
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { useDeskLayout, type DeskLayoutCtl } from './useDeskLayout';

const DeskLayoutContext = createContext<DeskLayoutCtl | null>(null);

function Controller({ page, onCtl }: { page: number; onCtl(c: DeskLayoutCtl): void }) {
  const ctl = useDeskLayout(page);
  useLayoutEffect(() => onCtl(ctl), [ctl, onCtl]);
  return null;
}

export function DeskLayoutProvider({ page = 0, children }: { page?: number; children: ReactNode }) {
  const [ctl, setCtl] = useState<DeskLayoutCtl | null>(null);
  return (
    <>
      <Controller key={page} page={page} onCtl={setCtl} />
      {ctl && <DeskLayoutContext.Provider value={ctl}>{children}</DeskLayoutContext.Provider>}
    </>
  );
}

/** The shared layout, or null outside a DeskLayoutProvider (a part rendered on its own, as in tests). */
export function useDeskLayoutShared(): DeskLayoutCtl | null {
  return useContext(DeskLayoutContext);
}
