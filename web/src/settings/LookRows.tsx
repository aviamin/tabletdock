import { useEffect, useRef, useState } from 'react';
import { useDeskLayoutShared } from '../desk/DeskLayoutProvider';
import { Backdrop } from '../desk/Backdrop';
import { DESIGN_GROUPS, DESIGN_INFO, DESK_DESIGN_LABELS, DESK_DESIGNS, loadDesign, type DeskDesign, type DesignGroup } from '../desk/designs';
import { applyLook, currentLook, lookCode, readLook } from '../desk/look';
import { AddPhotos } from '../desk/panels';
import { ClockFace } from '../desk/ClockFace';
import { useExtras } from '../lib/live';
import { getPref, setPref, usePref, type BackdropChoice } from '../lib/devicePrefs';
import { shortTime } from '../lib/time';
import { Row, Seg, Switch } from './rows';
import '../desk/designs/shared.css';

/** A theme, drawn with its own fonts, colours, meters and clock. It loads once it is on screen. */
function ThemeCard({ d, on, now }: { d: DeskDesign; on: boolean; now: Date }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(d === 'studio');
  useEffect(() => {
    const el = ref.current;
    if (!el || ready) return undefined;
    const load = () => { loadDesign(d).then(() => setReady(true), () => {}); };
    if (typeof IntersectionObserver === 'undefined') { load(); return undefined; }
    const io = new IntersectionObserver((e) => { if (e.some(x => x.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [d, ready]);
  const i = DESIGN_INFO[d], bw = `${i.line ?? 1}px`;
  return (
    <button ref={ref} type="button" className="tcard" aria-pressed={on} onClick={() => setPref('deskDesign', d)}>
      <span className="desk tprev" data-design={ready ? d : undefined} data-cards={i.pad ? '' : undefined} data-meters={i.meters ?? 'bar'} data-still="" aria-hidden="true" style={{ ['--pad-x' as string]: '12px', ['--pad-y' as string]: '8px', ['--card-bw' as string]: bw }}>
        {ready && <Backdrop name={i.back ?? 'none'} />}
        <span className="desk-panel" data-p="clock"><span className="desk-clock" style={{ ['--dk-clock' as string]: `${Math.min(58, 158 / (i.em ?? 2.9))}px` }}>{i.face && i.face !== 'digits' ? <ClockFace face={i.face} now={now} size={78} h24={false} /> : shortTime(now)}</span></span>
        <span className="desk-panel desk-stats" data-p="stats"><span className="desk-meter" style={{ ['--pct' as string]: 42 }}><span className="desk-k">CPU</span><span className="desk-v">42<small>%</small></span><span className="desk-bar"><i style={{ width: '42%' }} /></span></span></span>
      </span>
      <span className="tname">{DESK_DESIGN_LABELS[d]}</span>
    </button>
  );
}

const BACKS: Record<BackdropChoice, string> = { theme: "Theme's own", none: 'None', weather: 'Real weather', photos: 'My photos', glow: 'Glow', stars: 'Stars', synth: 'Neon road', rain: 'Code rain', radar: 'Radar', orbit: 'Orbits' };
const ACCENTS = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#b197fc', '#f783ac'];

export function ThemeSection({ now }: { now: Date }) {
  const design = usePref('deskDesign'), night = usePref('nightDesign'), album = usePref('albumColors'), back = usePref('backdrop'), face = usePref('clockFace'), remix = usePref('remix'), motion = usePref('motion'), after = usePref('photosAfter');
  const photos = useExtras()?.photos.length ?? 0, ctl = useDeskLayoutShared();
  const [group, setGroup] = useState<DesignGroup | 'All'>(DESIGN_INFO[design].group);
  const [code, setCode] = useState(''), [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const shown = DESK_DESIGNS.filter(d => group === 'All' || DESIGN_INFO[d].group === group);
  const mine = lookCode(currentLook(ctl?.layout ?? null));
  const copy = () => {
    // Clipboard access needs https on most tablets, so the code is also there to select.
    (navigator.clipboard?.writeText(mine) ?? Promise.reject(new Error())).then(() => setSaid({ ok: true, text: 'Copied.' }), () => setSaid({ ok: true, text: 'Select the code and copy it.' }));
  };
  const use = () => {
    const l = readLook(code);
    if (!l) { setSaid({ ok: false, text: "That code didn't work." }); return; }
    applyLook(l);
    if (l.layout) ctl?.edit(l.layout, 'Shared look');
    setGroup(DESIGN_INFO[l.design].group); setCode(''); setSaid({ ok: true, text: `Now using ${DESK_DESIGN_LABELS[l.design]}.` });
  };
  return (
    <section id="set-Theme">
      <h2>Theme</h2>
      <div className="tgroups" role="group" aria-label="Kinds of theme">{(['All', ...DESIGN_GROUPS] as const).map(g => <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)}>{g}</button>)}</div>
      <div className="tcards">{shown.map(d => <ThemeCard key={d} d={d} on={design === d} now={now} />)}</div>
      <p className="qn">{DESK_DESIGNS.length} themes. <button type="button" className="lnk" onClick={() => { const rest = DESK_DESIGNS.filter(d => d !== getPref('deskDesign')), d = rest[Math.floor(Math.random() * rest.length)]!; setPref('deskDesign', d); setGroup(DESIGN_INFO[d].group); }}>Surprise me</button></p>
      <Row title="At night" sub="Another theme from sunset to sunrise.">
        <select className="fld" aria-label="Theme at night" value={night ?? ''} onChange={e => setPref('nightDesign', (e.target.value || null) as DeskDesign | null)}><option value="">Same all day</option>{DESK_DESIGNS.map(d => <option key={d} value={d}>{DESK_DESIGN_LABELS[d]}</option>)}</select>
      </Row>
      <Row title="Colors from the album" sub="Bars, graphs and glows take the cover's colors while music plays."><Switch label="Colors from the album" on={album} onToggle={() => setPref('albumColors', !album)} /></Row>
      <Row title="Your accent" sub="One color of your own on top of any theme.">
        <div className="ctl acc">
          <button type="button" aria-label="Theme's own color" aria-pressed={!remix.accent} data-none="" onClick={() => setPref('remix', { ...remix, accent: null })} />
          {ACCENTS.map(a => <button key={a} type="button" aria-label={`Color ${a}`} aria-pressed={remix.accent === a} style={{ background: a }} onClick={() => setPref('remix', { ...remix, accent: a })} />)}
          <input type="color" aria-label="Any color" value={remix.accent ?? '#ffffff'} onChange={e => setPref('remix', { ...remix, accent: e.target.value })} />
        </div>
      </Row>
      <Row title="Corners" sub="For themes with cards."><Seg label="Corners" value={remix.radius ?? -1} onPick={v => setPref('remix', { ...remix, radius: v < 0 ? null : v })} options={[{ value: -1, label: "Theme's own" }, { value: 0, label: 'Square' }, { value: 12, label: 'Soft' }, { value: 28, label: 'Round' }]} /></Row>
      <Row title="Backdrop" sub="What moves behind the panels. Real weather rains when it rains outside.">
        <select className="fld" aria-label="Backdrop" value={back} onChange={e => setPref('backdrop', e.target.value as BackdropChoice)}>{Object.entries(BACKS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </Row>
      <Row title="Clock style" sub="Words says it like a person. Binary is for showing off.">
        <Seg label="Clock style" value={face} onPick={v => setPref('clockFace', v)} options={[{ value: 'theme', label: "Theme's own" }, { value: 'digits', label: 'Digits' }, { value: 'analog', label: 'Hands' }, { value: 'flip', label: 'Flip' }, { value: 'ring', label: 'Day ring' }, { value: 'words', label: 'Words' }, { value: 'binary', label: 'Binary' }]} />
      </Row>
      <Row title="Movement" sub="Turn it off on a slow tablet."><Switch label="Movement" on={motion} onToggle={() => setPref('motion', !motion)} /></Row>
      <Row title="Photo frame" sub={photos ? `${photos} photos, kept on your PC. Shows them after this long without a touch.` : 'Add photos first. They stay on your PC.'}>
        <div className="ctl"><AddPhotos />{photos > 0 && <Seg label="Photo frame" value={after} onPick={v => setPref('photosAfter', v)} options={[{ value: 0, label: 'Off' }, { value: 2, label: '2 min' }, { value: 10, label: '10 min' }, { value: 30, label: '30 min' }]} />}</div>
      </Row>
      <Row title="Share this look" sub="A code for this theme, colors, clock and page layout. No photos, names or links are in it." align="start">
        <div className="ctl"><input className="fld grow" readOnly value={mine} aria-label="Your look's code" onFocus={e => e.target.select()} /><button type="button" className="ghost" onClick={copy}>Copy</button></div>
        <form className="ctl" onSubmit={(e) => { e.preventDefault(); use(); }}><input className="fld grow" value={code} placeholder="Paste someone's code" aria-label="Someone's code" autoComplete="off" spellCheck={false} onChange={e => setCode(e.target.value)} /><button type="submit" className="solid" disabled={!code.trim()}>Use it</button></form>
        {said && <p className={said.ok ? 'qn' : 'qn warn'} role="status">{said.text}</p>}
      </Row>
    </section>
  );
}
