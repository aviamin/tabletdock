import { useCallback, useEffect, useRef, useState } from 'react';
import { DESK_DOCK_MAX, type DeskAppDTO, type DeskAppsDTO } from '@shared';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { AppLogo } from '../desk/AppLogo';
import { useDeskSnapshot } from '../desk/useDesk';
import { Icon } from '../ui/icons';
import { Row, SAVE_ERROR, Switch } from './rows';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const isApp = (v: unknown): v is DeskAppDTO => isObject(v) && typeof v.id === 'string' && typeof v.label === 'string' && typeof v.icon === 'string';

/** A GET or PUT /api/desk/apps reply, or null when it isn't one. */
function cleanApps(r: unknown): DeskAppsDTO | null {
  if (!isObject(r)) return null;
  const catalog = r.catalog === null ? null : Array.isArray(r.catalog) ? r.catalog.filter(isApp) : undefined;
  const chosen = r.chosen === null ? null : isIdList(r.chosen) ? r.chosen : undefined;
  if (catalog === undefined || chosen === undefined || !isIdList(r.defaults)) return null;
  return { catalog, chosen, defaults: r.defaults };
}

/**
 * The dock chooser, on GET and PUT /api/desk/apps: the dock's apps first (on, with up and down), then More apps
 * (off), filtered by the search field. Each change shows at once and PUTs the whole dock; a refused save rolls back.
 * A 13th app is refused with a note. Reset PUTs null, so the dock goes back to your PC's list. With your PC
 * off (no catalog) nothing is editable. It loads again when your PC comes back, and when the dock in the
 * Desk snapshot changes (the catalog or a logo changed).
 */
export function DockChooser() {
  const { online } = useApp();
  const snap = useDeskSnapshot();
  const PCOn = snap?.laptop.online;
  // The dock in the Desk snapshot changes when the helper's catalog or the logos change: load again then, so the
  // chooser never acts on a stale partial catalog (a toggle would save a dock without the apps it lacked).
  const appsSig = (snap?.apps ?? []).map(a => `${a.id}:${a.img ?? ''}`).join(',');
  const [data, setData] = useState<DeskAppsDTO | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [query, setQuery] = useState('');
  const cur = useRef(data);
  cur.current = data;
  /** Bumped by every save: a load or reply from before the newest save is stale. */
  const seq = useRef(0);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    const at = seq.current;
    api.deskApps().then(
      r => {
        const c = cleanApps(r);
        if (!live.current || seq.current !== at || !c) return;
        cur.current = c;
        setData(c);
        setLoadFailed(false);
      },
      () => { if (live.current && !cur.current) setLoadFailed(true); },
    );
  }, [online, PCOn, appsSig]);

  const save = useCallback((chosen: string[] | null) => {
    const before = cur.current;
    if (!before) return;
    const mine = ++seq.current;
    const next = { ...before, chosen };
    cur.current = next;
    setData(next);
    setError(null);
    api.putDeskApps(chosen).then(
      r => {
        const c = cleanApps(r);
        if (!live.current || seq.current !== mine || !c) return;
        cur.current = c;
        setData(c);
      },
      () => {
        if (!live.current || seq.current !== mine) return;
        cur.current = before;
        setData(before);
        setError(SAVE_ERROR);
      },
    );
  }, []);

  const catalog = data?.catalog ?? null;
  const off = catalog === null;
  const byId = new Map((catalog ?? []).map(a => [a.id, a]));
  // Only apps your PC has: an id it no longer lists drops out with the next change.
  const dockIds = [...new Set(data ? data.chosen ?? data.defaults : [])].filter(id => byId.has(id)).slice(0, DESK_DOCK_MAX);
  const dock = dockIds.map(id => byId.get(id)!);
  const q = query.trim().toLowerCase();
  const more = (catalog ?? []).filter(a => !dockIds.includes(a.id) && (!q || a.label.toLowerCase().includes(q)));

  const turnOn = (id: string) => {
    if (dockIds.length >= DESK_DOCK_MAX) { setFull(true); return; }
    setFull(false);
    save([...dockIds, id]);
  };
  const turnOff = (id: string) => { setFull(false); save(dockIds.filter(x => x !== id)); };
  const move = (i: number, by: -1 | 1) => {
    const next = [...dockIds];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    save(next);
  };
  const reset = () => { setFull(false); save(null); };

  const line = (a: DeskAppDTO, on: boolean, i: number) => (
    <li key={a.id} className="opt dk-app">
      <span className="dk-logo"><AppLogo app={a} size={24} /></span>
      <span className="dk-name">{a.label}</span>
      <span className="ctl">
        {on && (
          <>
            <button type="button" className="ghost dk-mv" aria-label={`Move ${a.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><Icon name="up" size={16} /></button>
            <button type="button" className="ghost dk-mv" aria-label={`Move ${a.label} down`} disabled={i === dock.length - 1} onClick={() => move(i, 1)}><Icon name="down" size={16} /></button>
          </>
        )}
        <Switch label={a.label} on={on} onToggle={() => (on ? turnOff(a.id) : turnOn(a.id))} />
      </span>
    </li>
  );

  return (
    <Row title="Apps on the dock" sub={`The apps TabletDock can open on your PC, in dock order. At most ${DESK_DOCK_MAX}.`} align="start">
      <div className="dk" role="group" aria-label="Apps on the dock">
        {off ? (
          (loadFailed || data) && <p className="qn">{loadFailed ? "Couldn't load the apps." : 'Turn on your PC to change apps'}</p>
        ) : (
          <>
            <ul className="dk-list" aria-label="On the dock">{dock.map((a, i) => line(a, true, i))}</ul>
            <p className="lbl dk-more">More apps</p>
          </>
        )}
        <input
          className="fld" type="search" aria-label="Search apps" placeholder="Search apps" value={query} disabled={off}
          onChange={e => setQuery(e.target.value)}
        />
        {!off && <ul className="dk-list" aria-label="More apps">{more.map((a, i) => line(a, false, i))}</ul>}
        {!off && q && more.length === 0 && <p className="qn">No apps match.</p>}
        {full && <p className="qn warn" role="status">{`The dock holds ${DESK_DOCK_MAX} apps`}</p>}
        {error && <p className="qn warn" role="alert">{error}</p>}
        <div className="ctl dk-reset">
          <button type="button" className="ghost" disabled={off} onClick={reset}>Reset</button>
        </div>
      </div>
    </Row>
  );
}
