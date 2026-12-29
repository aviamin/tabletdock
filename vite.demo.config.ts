import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mergeConfig } from 'vite';
import app from './vite.config';

// The online demo (web/src/demo): `npm run build:demo` writes plain files to dist/demo, for any static host.
const covers = [1, 2].map(n => fs.readFileSync(`helper/demo-cover-${n}.jpg`)), dir = 'helper/demo-photos', photos = fs.readdirSync(dir);
const id = (b: Buffer | string) => createHash('sha1').update(b).digest('hex').slice(0, 12);
const out = path.resolve('dist/demo');

export default mergeConfig(app, {
  base: './',
  define: { __COVERS__: JSON.stringify(covers.map(id)), __PHOTOS__: JSON.stringify(photos.map(id)) },
  build: { outDir: out },
  plugins: [{
    name: 'demo',
    transformIndexHtml: { order: 'pre', handler: (h: string) => h.replace('/src/main.tsx', '/src/demo/main.ts') },
    closeBundle() {
      const put = (p: string, b: Buffer) => { const f = path.join(out, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); };
      covers.forEach(b => put(`api/desk/music/art/${id(b)}.jpg`, b));
      photos.forEach(n => put(`api/photos/${id(n)}.jpg`, fs.readFileSync(path.join(dir, n))));
    },
  }],
});
