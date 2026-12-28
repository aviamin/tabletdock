/**
 * One Desk layout per app: the Shell holds a single useDeskLayout, so Settings > Desk (under Desk, inert) and
 * the Desk grid share one copy, one debounce and one version. Two copies would each keep their own version, and a
 * switch in Settings after an edit on Desk would meet a 409 and be lost.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useDeskLayout, type DeskLayoutCtl } from './useDeskLayout';

const DeskLayoutContext = createContext<DeskLayoutCtl | null>(null);

export function DeskLayoutProvider({ children }: { children: ReactNode }) {
  const ctl = useDeskLayout();
  return <DeskLayoutContext.Provider value={ctl}>{children}</DeskLayoutContext.Provider>;
}

/** The shared layout, or null outside a DeskLayoutProvider (a part rendered on its own, as in tests). */
export function useDeskLayoutShared(): DeskLayoutCtl | null {
  return useContext(DeskLayoutContext);
}
