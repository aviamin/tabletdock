/**
 * The Board's brief toast: on a touch screen with no keyboard, `Moved Weather · Undo` after each edit;
 * on any screen, the note that a save met a newer layout from another screen. It stays about 5s, holds while it is
 * pressed (the remaining time resumes on release), then fades out and calls `onDone`. The Board keys it per
 * edit, so a new edit restarts it.
 */
import { useEffect, useRef, useState } from 'react';

export const TOAST_MS = 5000;
/** The fade-out before it unmounts. */
export const TOAST_FADE_MS = 300;

/** `raised`: a .bfloat hint is showing, so the toast sits above it. */
export function UndoToast({ label, onUndo, onDone, raised = false }: { label: string; onUndo?: () => void; onDone: () => void; raised?: boolean }) {
  const [leaving, setLeaving] = useState(false);
  const left = useRef(TOAST_MS);
  const since = useRef(0);
  const held = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(onDone);
  done.current = onDone;

  const run = () => {
    clearTimeout(timer.current);
    since.current = Date.now();
    timer.current = setTimeout(() => {
      setLeaving(true);
      timer.current = setTimeout(() => done.current(), TOAST_FADE_MS);
    }, left.current);
  };
  const hold = () => {
    if (leaving || held.current) return;
    held.current = true;
    clearTimeout(timer.current);
    left.current = Math.max(0, left.current - (Date.now() - since.current));
  };
  const resume = () => {
    if (!held.current) return;
    held.current = false;
    run();
  };

  useEffect(() => {
    run();
    return () => clearTimeout(timer.current);
  }, []); // once per toast: the Board remounts it per edit

  return (
    <div className="btoast" role="status" data-out={leaving ? '' : undefined} data-up={raised ? '' : undefined}>
      <span
        onPointerDown={hold}
        onPointerUp={resume}
        onPointerCancel={resume}
        onPointerLeave={resume}
      >
        {label}
        {onUndo && (
          <>
            <span aria-hidden="true"> · </span>
            <button type="button" onClick={() => { clearTimeout(timer.current); onUndo(); done.current(); }}>Undo</button>
          </>
        )}
      </span>
    </div>
  );
}
