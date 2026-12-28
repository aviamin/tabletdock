/**
 * The Board's undo history: pure, holds snapshots only.
 * `push(prev, label)` records the state before an edit. `undo(cur)` hands back the state to restore and
 * keeps `cur` for redo; `redo` mirrors it. A push clears the redo stack, and only the newest `limit`
 * undo steps are kept.
 */

export interface Entry<T> { state: T; label: string }

export interface History<T> {
  push(prev: T, label: string): void;
  undo(cur: T): Entry<T> | null;
  redo(cur: T): Entry<T> | null;
  clear(): void;
  size(): number;
}

export function createHistory<T>(limit = 30): History<T> {
  let back: Entry<T>[] = [];
  let fwd: Entry<T>[] = [];

  const keep = (e: Entry<T>) => {
    back.push(e);
    if (back.length > limit) back.splice(0, back.length - limit);
  };

  return {
    push(prev, label) {
      keep({ state: prev, label });
      fwd = [];
    },
    undo(cur) {
      const e = back.pop();
      if (!e) return null;
      fwd.push({ state: cur, label: e.label });
      return e;
    },
    redo(cur) {
      const e = fwd.pop();
      if (!e) return null;
      keep({ state: cur, label: e.label });
      return e;
    },
    clear() {
      back = [];
      fwd = [];
    },
    size: () => back.length,
  };
}
