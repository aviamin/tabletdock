/**
 * The Board's pointer gesture machine: pure, no DOM, no clock, no timers.
 * The caller feeds it pointer events with their timestamps, and calls `tick` from its own timer so the
 * long-press can fire while the finger is still.
 *
 * Touch: a normal swipe always scrolls, even from a panel's header. Moving a panel needs a
 * long-press of `longPressMs` and then a drag. Movement past `slop` from the down point before the
 * long-press completes is a scroll, final until the pointer lifts. Mouse and pen drag after `mouseStart`
 * px of movement. `onHandle` means the down landed on the `.rz` resize handle;
 * a drag from anywhere else on the panel is a move. A tap is reported by the caller: the state was
 * `pending` when `up` arrived.
 */

export type GState = 'idle' | 'pending' | 'scroll' | 'lifted' | 'dragging' | 'pinching';

export interface GestureDown {
  id: number;
  type: 'mouse' | 'pen' | 'touch';
  x: number;
  y: number;
  t: number;
  onHandle: boolean;
  onControl: boolean;
}

export interface GestureMove { id: number; x: number; y: number; t: number }

export interface Gesture {
  down(e: GestureDown): GState;
  move(e: GestureMove): GState;
  tick(t: number): GState;
  up(id: number): GState;
  state(): GState;
  pinchScale(): number | null;
  resizing(): boolean;
}

interface Pt { id: number; x: number; y: number }

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export function createGesture(o: { longPressMs?: number; slop?: number; mouseStart?: number } = {}): Gesture {
  const longPressMs = o.longPressMs ?? 450;
  const slop = o.slop ?? 10;
  const mouseStart = o.mouseStart ?? 6;

  let st: GState = 'idle';
  let touch = false;
  let handle = false;
  let t0 = 0;
  let start: Pt | null = null; // the first pointer's down point
  let a: Pt | null = null; // the first pointer, where it is now
  let b: Pt | null = null; // the second pointer while pinching
  let d0 = 0; // the pinch's start distance

  const reset = (): GState => {
    st = 'idle'; touch = false; handle = false; start = a = b = null; d0 = 0;
    return st;
  };

  const lift = (t: number) => {
    if (st === 'pending' && touch && t - t0 >= longPressMs) st = 'lifted';
  };

  return {
    down(e) {
      if (e.onControl) return st;
      if (st === 'idle') {
        st = 'pending'; touch = e.type === 'touch'; handle = e.onHandle; t0 = e.t;
        start = { id: e.id, x: e.x, y: e.y };
        a = { ...start };
        return st;
      }
      // a second finger on the same panel, before it moves or scrolls, pinches
      if (touch && e.type === 'touch' && (st === 'pending' || st === 'lifted') && a && e.id !== a.id) {
        b = { id: e.id, x: e.x, y: e.y };
        d0 = dist(a, b);
        st = 'pinching';
      }
      return st;
    },

    move(e) {
      if (st === 'idle' || !a || !start) return st;
      if (st === 'pinching') {
        if (e.id === a.id) a = { id: a.id, x: e.x, y: e.y };
        else if (b && e.id === b.id) b = { id: b.id, x: e.x, y: e.y };
        return st;
      }
      if (e.id !== a.id) return st;
      a = { id: a.id, x: e.x, y: e.y };
      const moved = dist(a, start);
      if (st === 'pending') {
        if (!touch) {
          if (moved >= mouseStart) st = 'dragging';
          return st;
        }
        lift(e.t); // the timer may be late; every earlier move stayed within slop
        if (st === 'pending') {
          if (moved > slop) st = 'scroll';
          return st;
        }
      }
      if (st === 'lifted') st = 'dragging';
      return st;
    },

    tick(t) {
      lift(t);
      return st;
    },

    up(id) {
      if (st === 'idle') return st;
      if (id === a?.id || (st === 'pinching' && id === b?.id)) return reset();
      return st;
    },

    state: () => st,

    pinchScale() {
      if (st !== 'pinching' || !a || !b) return null;
      return d0 > 0 ? dist(a, b) / d0 : 1;
    },

    // only once the gesture really moves the panel: never while pending, scrolling or pinching
    resizing: () => handle && (st === 'lifted' || st === 'dragging'),
  };
}
