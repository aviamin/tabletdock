import type { ReactNode } from 'react';

/** The one line beside a row whose save failed. */
export const SAVE_ERROR = "Couldn't save. Try again.";

/**
 * A live Settings row: the title and its line on the left, the controls on the right.
 * `align: 'start'` tops the controls for tall rows. `error` is that row's failed-save line.
 */
export function Row({ title, sub, children, align, error }: { title: ReactNode; sub: ReactNode; children: ReactNode; align?: 'start'; error?: string | null }) {
  return (
    <div className={align === 'start' ? 'row top' : 'row'}>
      <div>
        <h3>{title}</h3>
        <p>{sub}</p>
      </div>
      <div>
        {children}
        {error && <p className="qn warn" role="alert">{error}</p>}
      </div>
    </div>
  );
}

export interface SegOption<T> { value: T; label: string; aria?: string; disabled?: boolean }

/** A segmented control: one pressed button per group. `size: 'sm'` is the compact `.seg.sm`. */
export function Seg<T extends string | number>({ label, value, options, onPick, size, disabled }: {
  label: string; value: T; options: readonly SegOption<T>[]; onPick: (v: T) => void; size?: 'sm'; disabled?: boolean;
}) {
  return (
    <div className={size === 'sm' ? 'seg sm' : 'seg'} role="group" aria-label={label}>
      {options.map(o => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value === o.value}
          aria-label={o.aria}
          disabled={disabled || o.disabled}
          onClick={() => { if (value !== o.value) onPick(o.value); }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** An on and off switch. */
export function Switch({ label, on, onToggle, disabled }: { label: string; on: boolean; onToggle: () => void; disabled?: boolean }) {
  return <button type="button" className="sw" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle} />;
}
