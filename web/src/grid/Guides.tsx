/**
 * The Board's snap guides. Imperative on purpose: a drag changes the guides on every pointer move, and the Board
 * must not re-render per move (the Galaxy Tab A is slow), so the Board calls `show` and `fade` on a handle and the
 * guide elements are written straight into this layer. Ported from the design's gdLine, gdLbl and gdClear.
 */
import { useImperativeHandle, useRef, type Ref } from 'react';
import type { Guide } from './snap';

export interface GuidesHandle {
  /** Replaces the live guides (fading ones finish fading). */
  show(guides: Guide[]): void;
  /** Fades every live guide out over 320ms, then removes it. */
  fade(): void;
}

export const GUIDE_FADE_MS = 320;

export function Guides({ ref }: { ref: Ref<GuidesHandle> }) {
  const layer = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => {
    const live = () => [...(layer.current?.children ?? [])].filter(e => !e.classList.contains('off')) as HTMLElement[];
    return {
      show(guides) {
        const el = layer.current;
        if (!el) return;
        for (const g of live()) g.remove();
        for (const g of guides) {
          const i = document.createElement('i');
          if (g.kind === 'label') {
            i.className = 'gd lb';
            i.textContent = g.text;
            i.style.left = `${g.x}px`;
            i.style.top = `${g.y}px`;
          } else if (g.kind === 'v') {
            i.className = 'gd v';
            i.style.left = `${g.pos}px`;
            i.style.top = `${g.from}px`;
            i.style.height = `${g.to - g.from}px`;
          } else {
            i.className = 'gd h';
            i.style.top = `${g.pos}px`;
            i.style.left = `${g.from}px`;
            i.style.width = `${g.to - g.from}px`;
          }
          el.append(i);
        }
      },
      fade() {
        for (const g of live()) {
          g.classList.add('off');
          setTimeout(() => g.remove(), GUIDE_FADE_MS);
        }
      },
    };
  }, []);

  return <div ref={layer} className="gds" aria-hidden="true" />;
}
