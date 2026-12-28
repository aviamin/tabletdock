/**
 * An app's logo: the PNG the server holds, as-is, from /api/desk/icons/<id>?v=<hash>; with no
 * logo, or one that fails to load, the icon token. Decorative: the caller carries the app's name.
 */
import { useState } from 'react';
import type { DeskAppDTO } from '@shared';
import { Icon } from '../ui/icons';

export const deskIconUrl = (a: Pick<DeskAppDTO, 'id' | 'img'>): string | null =>
  a.img ? `/api/desk/icons/${encodeURIComponent(a.id)}?v=${encodeURIComponent(a.img)}` : null;

/** `tokenSize`: the token's size when it differs from the logo's (a Desk square holds a smaller token). */
export function AppLogo({ app, size, tokenSize = size }: { app: DeskAppDTO; size: number; tokenSize?: number }) {
  const src = deskIconUrl(app);
  // A failed load falls back for that URL only: a new hash tries again.
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <Icon name={app.icon} size={tokenSize} />;
  return <img src={src} alt="" width={size} height={size} draggable={false} onError={() => setFailed(src)} />;
}
