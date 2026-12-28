import type { Box } from './snap';

const SIDES = ['left', 'top', 'width', 'height'] as const;

/** Writes a box straight to a panel (or clears it), so a drag never waits for a render. */
export function writeBox(el: HTMLElement, box: Box | null): void {
  if (!box) { for (const k of SIDES) el.style.removeProperty(k); return; }
  el.style.left = `${box.l}px`;
  el.style.top = `${box.t}px`;
  el.style.width = `${box.w}px`;
  el.style.height = `${box.h}px`;
}
