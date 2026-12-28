import { useEffect, useRef, type RefObject } from 'react';

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);

/** Pop-ups inside a layer that take Esc before it, newest last. */
const inner: { current: () => void }[] = [];

export function useInnerEscape(enabled: boolean, onEscape: () => void) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!enabled) return undefined;
    const h = { current: () => latest.current() };
    inner.push(h);
    return () => { const i = inner.indexOf(h); if (i >= 0) inner.splice(i, 1); };
  }, [enabled]);
}

/** Esc for a full-screen layer: a pop-up inside closes first, then a focused text field lets go, then the layer. */
export function useLayerEscape(enabled: boolean, own: RefObject<Element | null>, onEscape: () => void) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!enabled) return undefined;
    const down = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      const top = inner[inner.length - 1];
      if (top) { top.current(); return; }
      const a = document.activeElement;
      if (a instanceof HTMLElement && isTyping(a) && own.current?.contains(a)) { a.blur(); return; }
      latest.current();
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [enabled, own]);
}
