import { useCallback, useEffect, useRef, useState } from 'react';
import type { PairDTO, PairedDTO } from '@shared';
import { api } from './lib/api';
import { useLayerEscape } from './lib/keys';

/** A name the PC can show for this screen. */
function screenName(): string {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return /Windows/.test(ua) ? 'Windows PC' : 'Browser';
}

/** On a new screen: a scanned code connects by itself; without one, it is typed. */
export function Pair({ code, onDone, onFail }: { code: string | null; onDone(): void; onFail(): void }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tried = useRef(false);
  const go = useCallback((c: string) => {
    setBusy(true);
    setError(null);
    api.pair(c, screenName()).then(onDone, (e: unknown) => { setBusy(false); setError(e instanceof Error ? e.message : "Couldn't reach your PC."); onFail(); });
  }, [onDone, onFail]);
  useEffect(() => { if (code && !tried.current) { tried.current = true; go(code); } }, [code, go]);

  if (code && busy) return <main className="center"><h1>Connecting</h1></main>;
  return (
    <main className="center">
      <h1>Connect to your PC</h1>
      <p>Open TabletDock on your PC and scan its QR code, or type the 8-letter code here.</p>
      <form onSubmit={e => { e.preventDefault(); if (typed.trim()) go(typed); }}>
        <input className="fld codefld" aria-label="Code" value={typed} maxLength={12} autoCapitalize="characters" autoComplete="off" spellCheck={false} autoFocus onChange={e => setTyped(e.target.value.toUpperCase())} />
        <button type="submit" className="solid" disabled={busy || !typed.trim()}>Connect</button>
      </form>
      {error && <p className="warn" role="alert">{error}</p>}
    </main>
  );
}

/** On the PC: the QR code, the typed way, and the screens already connected. */
export function Connect({ onClose }: { onClose(): void }) {
  const root = useRef<HTMLElement>(null);
  const [pair, setPair] = useState<PairDTO | null>(null);
  const [screens, setScreens] = useState<PairedDTO[]>([]);
  useLayerEscape(true, root, onClose);
  useEffect(() => {
    let live = true;
    const load = () => {
      api.pairCode().then(p => { if (live) setPair(p); }, () => {});
      api.screens().then(s => { if (live) setScreens(s); }, () => {});
    };
    load();
    const t = setInterval(load, 3000); // the code changes once used, and a new screen shows up here
    return () => { live = false; clearInterval(t); };
  }, []);
  return (
    <main className="connect" ref={root}>
      <div className="cqr">{pair?.qr ? <img src={pair.qr} alt="QR code that connects a tablet" /> : <p>{pair ? 'No Wi-Fi or network found on this PC.' : ''}</p>}</div>
      <div>
        <h1>Connect your tablet</h1>
        <ol>
          <li>Put the tablet on the same Wi-Fi as this PC.</li>
          <li>Scan the code with its camera.</li>
          <li>In the browser menu, choose <b>Add to Home screen</b> so it opens like an app.</li>
          <li>In the tablet's display settings, set the screen to stay on (or to its longest timeout), and leave it plugged in.</li>
        </ol>
        {pair?.url && <p className="sub">No camera? Open <b>{pair.url}</b> and type <b className="code">{pair.code}</b></p>}
        {pair && pair.others.length > 0 && <p className="sub">Doesn't load? Try {pair.others.join(' or ')}</p>}
        <p className="sub">If it still doesn't load, set this Wi-Fi to Private in Windows network settings, and allow Node.js through Windows Firewall.</p>
        {screens.length > 0 && (
          <>
            <h2>Connected screens</h2>
            <ul className="screens">
              {screens.map(s => (
                <li key={s.id}>
                  <span>{s.name}<small>{`Added ${new Date(s.pairedAt).toLocaleDateString()}`}</small></span>
                  <button type="button" className="ghost" onClick={() => { api.removeScreen(s.id).then(setScreens, () => {}); }}>Remove</button>
                </li>
              ))}
            </ul>
          </>
        )}
        <button type="button" className="solid" onClick={onClose}>Open the desk here</button>
      </div>
    </main>
  );
}
