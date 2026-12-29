/**
 * The Fix button after a Spotify update. Spotify sometimes updates itself and drops the TabletDock
 * add-on; your PC then reports musicAddon 'missing', and Fix asks it to re-apply Spicetify. Shown only while
 * the add-on is missing: 'off' is also what your PC says while Spotify starts or reconnects, so it is never
 * worded here. The music panel, the Music screen and Settings place it.
 */
import { useEffect, useState } from 'react';
import type { MusicAddon, MusicFixState } from '@shared';
import { api } from '../../lib/api';

export const ADDON_LIMITED = 'Spotify updated. Music controls are limited.';
export const ADDON_FIX_FAILED =
  "Fix didn't work. On your PC, run spicetify backup apply, then npm run spotify in the TabletDock folder.";

export function AddonNotice({ musicAddon, musicFix }: { musicAddon: MusicAddon; musicFix: MusicFixState }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new state from your PC replaces what the last tap said.
  useEffect(() => { setError(null); }, [musicFix, musicAddon]);

  if (musicAddon !== 'missing') return null;

  const fix = async () => {
    setAsking(true);
    setError(null);
    try {
      await api.fixMusicAddon();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't ask your PC");
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="desk-addon-notice">
      <p>{ADDON_LIMITED}</p>
      {(musicFix === 'failed' || musicFix === 'stillMissing') && <p className="desk-addon-failed">{ADDON_FIX_FAILED}</p>}
      <button type="button" onClick={() => { void fix(); }} disabled={asking || musicFix === 'running'}>Fix</button>
      {error && <p className="desk-addon-error" role="status">{error}</p>}
    </div>
  );
}
