import fs from 'node:fs';
import path from 'node:path';

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self' ws: wss:",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

export interface StaticFile { body: Buffer; headers: Record<string, string> }

function load(file: string): StaticFile {
  const headers: Record<string, string> = {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    // Hashed build assets never change; everything else (index.html, sw.js, manifest) must revalidate.
    'Cache-Control': path.basename(path.dirname(file)) === 'assets' ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  return { body: fs.readFileSync(file), headers };
}

/** Serves files from `root`. Returns null for anything that is not a regular file inside `root`. */
export function createStaticServer(root: string) {
  const base = path.resolve(root);
  const outside = (rel: string) => rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
  const resolveFile = (urlPath: string): string | null => {
    let decoded: string;
    try { decoded = decodeURIComponent(urlPath); } catch { return null; }
    if (decoded.includes('\0') || decoded.includes('\\')) return null;
    const file = path.resolve(base, '.' + decoded);
    const rel = path.relative(base, file);
    if (rel === '' || outside(rel)) return null;
    try {
      if (!fs.statSync(file).isFile()) return null;
      // A symlink inside the web folder must not lead outside it.
      // (Resolved per request so a missing or later-built web/dist never breaks startup.)
      const real = path.relative(fs.realpathSync(base), fs.realpathSync(file));
      return real === '' || outside(real) ? null : file;
    } catch { return null; }
  };
  return {
    file(urlPath: string): StaticFile | null {
      const f = resolveFile(urlPath);
      return f ? load(f) : null;
    },
    index(): StaticFile | null {
      try { return load(path.join(base, 'index.html')); } catch { return null; }
    },
  };
}
