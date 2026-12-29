import { useEffect, useState } from 'react';
import { BUTTON_ICONS, BUTTON_MAX, parseButtons, type ButtonAction, type ButtonDef } from '@shared';
import { api, type SetupDTO } from '../lib/api';
import { Icon } from '../ui/icons';
import { Row, SAVE_ERROR, Switch } from './rows';

const KINDS: { value: string; label: string; hint: string }[] = [
  { value: 'url', label: 'Open a website', hint: 'youtube.com' }, { value: 'keys', label: 'Press keys', hint: 'Ctrl+Shift+M' }, { value: 'text', label: 'Type text', hint: 'Best regards,' },
  { value: 'sys:lock', label: 'Lock the PC', hint: '' }, { value: 'sys:displayOff', label: 'Turn screens off', hint: '' }, { value: 'sys:mic', label: 'Mute the mic', hint: '' }, { value: 'sys:mute', label: 'Mute the sound', hint: '' },
];
const kindOf = (a: ButtonAction) => (a.kind === 'sys' ? `sys:${a.value}` : a.kind);

function ButtonEditor({ buttons, save }: { buttons: ButtonDef[]; save(b: ButtonDef[] | null): Promise<void> }) {
  const [draft, setDraft] = useState<{ b: ButtonDef; add: boolean } | null>(null), [bad, setBad] = useState<string | null>(null);
  const move = (i: number, d: number) => { const n = [...buttons]; [n[i], n[i + d]] = [n[i + d]!, n[i]!]; void save(n); };
  const put = () => {
    const b = draft!.b;
    if (!b.label.trim()) { setBad('Give it a name.'); return; }
    if (!parseButtons([b])) { setBad(b.action.kind === 'keys' ? 'Write the keys like Ctrl+Shift+M or Win+D.' : b.action.kind === 'url' ? "That isn't a web address." : 'Write what it should type.'); return; }
    save(draft!.add ? [...buttons, b] : buttons.map(x => (x.id === b.id ? b : x))).then(() => { setDraft(null); setBad(null); }, () => {});
  };
  const edit = (p: Partial<ButtonDef>) => { setBad(null); setDraft(d => d && { ...d, b: { ...d.b, ...p } }); };
  if (draft) {
    const { b, add } = draft, k = KINDS.find(x => x.value === kindOf(b.action))!;
    return (
      <div className="bed">
        <input className="fld" value={b.label} maxLength={24} placeholder="Name" aria-label="Name" autoFocus onChange={e => edit({ label: e.target.value })} />
        <select className="fld" aria-label="What it does" value={k.value} onChange={(e) => { const [kind, v] = e.target.value.split(':'); edit({ action: { kind, value: v ?? '' } as ButtonAction }); }}>{KINDS.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
        {k.hint && <input className="fld" value={b.action.value} placeholder={k.hint} aria-label={k.label} spellCheck={false} autoComplete="off" onChange={e => edit({ action: { ...b.action, value: e.target.value } as ButtonAction })} />}
        <div className="bicons" role="group" aria-label="Icon">{BUTTON_ICONS.map(n => <button key={n} type="button" aria-label={n} aria-pressed={b.icon === n} onClick={() => edit({ icon: n })}><Icon name={n} size={20} /></button>)}</div>
        {bad && <p className="qn warn" role="alert">{bad}</p>}
        <div className="ctl"><button type="button" className="solid" onClick={put}>{add ? 'Add button' : 'Save'}</button><button type="button" className="ghost" onClick={() => { setDraft(null); setBad(null); }}>Cancel</button></div>
      </div>
    );
  }
  return (
    <>
      <ul className="dk-list">
        {buttons.map((b, i) => (
          <li key={b.id} className="opt"><span className="blab"><Icon name={b.icon} size={20} />{b.label}<small>{b.action.kind === 'sys' ? KINDS.find(k => k.value === kindOf(b.action))!.label : b.action.value.slice(0, 40)}</small></span>
            <span className="ctl">
              <button type="button" className="dk-mv" aria-label={`Move ${b.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><Icon name="up" size={18} /></button>
              <button type="button" className="dk-mv" aria-label={`Move ${b.label} down`} disabled={i === buttons.length - 1} onClick={() => move(i, 1)}><Icon name="down" size={18} /></button>
              <button type="button" className="ghost" onClick={() => setDraft({ b, add: false })}>Edit</button>
              <button type="button" className="dk-mv" aria-label={`Remove ${b.label}`} onClick={() => { void save(buttons.filter(x => x !== b)); }}><Icon name="close" size={18} /></button>
            </span>
          </li>
        ))}
      </ul>
      <div className="ctl">
        <button type="button" className="solid" disabled={buttons.length >= BUTTON_MAX} onClick={() => setDraft({ add: true, b: { id: `b${Date.now().toString(36)}`, label: '', icon: 'star', action: { kind: 'url', value: '' } } })}>New button</button>
        <button type="button" className="ghost" onClick={() => { void save(null); }}>Start over</button>
      </div>
    </>
  );
}

/** What only the PC may change. On a tablet it says where to go. */
export function PcSection({ local, demo }: { local: boolean; demo: boolean }) {
  const [s, setS] = useState<SetupDTO | null>(null), [error, setError] = useState<{ at: string; text: string } | null>(null), [ics, setIcs] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { if (local) api.setup().then(setS, () => {}); }, [local]);
  if (!local) return <section id="set-PC"><h2>On your PC</h2><p className="sub">Buttons, your calendar, screen time and starting with Windows are set up on the PC, so a tablet can't change what it's allowed to do. Open TabletDock there.</p></section>;
  if (!s) return <section id="set-PC"><h2>On your PC</h2></section>;
  const put = (at: string, p: Promise<SetupDTO>) => { setError(null); setBusy(true); return p.then((n) => { setS(n); }, (e: unknown) => { setError({ at, text: e instanceof Error ? e.message : SAVE_ERROR }); throw e; }).finally(() => setBusy(false)); };
  const err = (at: string) => (error?.at === at ? error.text : null);
  return (
    <section id="set-PC">
      <h2>On your PC</h2>
      {s.startup !== null && <Row title="Start with Windows" sub="Opens minimized when you sign in." error={err('startup')}><Switch label="Start with Windows" on={s.startup} disabled={busy} onToggle={() => { put('startup', api.putStartup(!s.startup)).catch(() => {}); }} /></Row>}
      <Row title="Calendar" sub="Paste your calendar's private link (it ends in .ics). In Google Calendar: Settings, your calendar, Secret address in iCal format. It stays on this PC." error={err('ics')} align="start">
        {s.ics && !ics ? <div className="ctl"><p className="sub">Connected.</p><button type="button" className="ghost" disabled={demo} onClick={() => { put('ics', api.putCalendar('')).catch(() => {}); }}>Disconnect</button></div>
          : <form className="ctl" onSubmit={(e) => { e.preventDefault(); put('ics', api.putCalendar(ics.trim())).then(() => setIcs(''), () => {}); }}><input className="fld grow" value={ics} placeholder="https://" aria-label="Calendar link" autoComplete="off" spellCheck={false} onChange={e => setIcs(e.target.value)} /><button type="submit" className="solid" disabled={busy || !ics.trim()}>{busy ? 'Checking' : 'Connect'}</button></form>}
      </Row>
      <Row title="Screen time" sub="Counts minutes per app for the Screen time panel. Only app names, only on this PC. Turning it off deletes what was counted."><Switch label="Screen time" on={s.screenTime} disabled={busy || demo} onToggle={() => { put('time', api.putScreenTime(!s.screenTime)).catch(() => {}); }} /></Row>
      {s.photos && <Row title="Photos" sub="Drop pictures in this folder, or add them from a tablet or phone."><button type="button" className="ghost" onClick={() => { api.openPhotos().catch(() => {}); }}>Open the folder</button></Row>}
      <Row title="Buttons" sub="For the Buttons panel. A tablet can press them but can't change them." align="start" error={err('buttons')}><ButtonEditor buttons={s.buttons} save={b => put('buttons', api.putButtons(b))} /></Row>
    </section>
  );
}
