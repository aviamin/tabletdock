/** The Music screen's solid glyphs: filled shapes, like a music app's transport, on a 24 px grid. */

const PATHS = {
  prev: 'M6 5h2.2v14H6zM19 5.6v12.8a.7.7 0 0 1-1.1.6L9.6 12.6a.7.7 0 0 1 0-1.2l8.3-6.4a.7.7 0 0 1 1.1.6z',
  next: 'M15.8 5H18v14h-2.2zM5 5.6v12.8a.7.7 0 0 0 1.1.6l8.3-6.4a.7.7 0 0 0 0-1.2L6.1 5A.7.7 0 0 0 5 5.6z',
  play: 'M8 5.3v13.4a.8.8 0 0 0 1.2.7l10.6-6.7a.8.8 0 0 0 0-1.4L9.2 4.6A.8.8 0 0 0 8 5.3z',
  pause: 'M6.5 4.5h3.6a.6.6 0 0 1 .6.6v13.8a.6.6 0 0 1-.6.6H6.5a.6.6 0 0 1-.6-.6V5.1a.6.6 0 0 1 .6-.6zM13.9 4.5h3.6a.6.6 0 0 1 .6.6v13.8a.6.6 0 0 1-.6.6h-3.6a.6.6 0 0 1-.6-.6V5.1a.6.6 0 0 1 .6-.6z',
  shuffle: 'M17.2 4.4l3.3 3.1-3.3 3.1V8.6h-1.7c-1.2 0-1.9.5-2.6 1.5l-4.4 6.3c-1 1.5-2.3 2.2-4 2.2H3v-2h1.5c1.1 0 1.8-.4 2.4-1.3l4.4-6.3C12.4 7.4 13.6 6.6 15.5 6.6h1.7zM3 6.6h1.5c1.7 0 3 .7 4 2.2l.5.7-1.2 1.7-.9-1.3C6.3 9 5.6 8.6 4.5 8.6H3zm14.2 6.8l3.3 3.1-3.3 3.1v-2h-1.7c-1.9 0-3.1-.8-4.2-2.4l-.4-.6 1.2-1.7.9 1.2c.7 1 1.4 1.5 2.6 1.5h1.7z',
  repeat: 'M7 7h10.2V4.8l3.3 3.2-3.3 3.2V9H7a2 2 0 0 0-2 2v1.5H3V11a4 4 0 0 1 4-4zm14 4.5V13a4 4 0 0 1-4 4H6.8v2.2L3.5 16l3.3-3.2V15H17a2 2 0 0 0 2-2v-1.5z',
  back: 'M14.6 5.4L8 12l6.6 6.6 1.4-1.4L10.8 12 16 6.8z',
  note: 'M10 16.5V7.6c0-.5.3-.9.8-1l7-1.8c.6-.2 1.2.3 1.2 1v8.7a2.6 2.6 0 1 1-1.8-2.5V8.4l-5.4 1.4v6.9a2.6 2.6 0 1 1-1.8-2.5z',
} as const;

export type GlyphName = keyof typeof PATHS;

export function Glyph({ name }: { name: GlyphName }) {
  return (
    <svg className="mu-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
