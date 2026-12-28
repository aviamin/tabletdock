// Installs the TabletDock Spicetify add-on: `tabletdock spotify`.
// It finds spicetify on PATH, copies helper/tabletdock-spotify.js into Spicetify's Extensions folder with
// the helper's token filled in, then runs `spicetify config extensions tabletdock-spotify.js` and `spicetify apply` (which
// restarts Spotify). Both run through execFile with argument arrays, never a shell. The token is never printed.
// main() runs only when this file is run directly, so tests import installSpicetify with fake deps.

import path from 'node:path';
import nodeFs from 'node:fs';
import { execFile as nodeExecFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureSpicetifyToken, resolveSpicetify } from './desk-helper.mjs';

export const EXTENSION_FILE = 'tabletdock-spotify.js';
/** The one line in the extension the token replaces. */
export const TOKEN_PLACEHOLDER = '__TABLETDOCK_TOKEN__';
const CONFIG_TIMEOUT_MS = 60_000;
const APPLY_TIMEOUT_MS = 180_000;
/** At most this much of spicetify's own output is shown when a step fails. */
const OUTPUT_TAIL = 1500;

/** An environment variable by name, any case (Windows keeps `Path`, not `PATH`). */
function envVar(env, name) {
  const key = Object.keys(env ?? {}).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
}

// resolveSpicetify lives in desk-helper.mjs (the helper resolves it too, for the Fix button); re-exported here.
export { resolveSpicetify };

/**
 * deps: { root, env, platform, fs, execFile, log }. Resolves { ok, reason? }. Nothing is written or run when
 * spicetify isn't found. Everything it prints passes through a filter that blanks the token.
 */
export async function installSpicetify(deps) {
  const { root, env, platform, fs, execFile } = deps;
  let token = null;
  const log = (line) => {
    const text = String(line);
    deps.log(token ? text.split(token).join('[token]') : text);
  };
  const refuse = (reason, line) => { log(line); log('Nothing was changed.'); return { ok: false, reason }; };

  if (platform !== 'win32') return refuse('not-windows', 'The TabletDock Spotify add-on install is for the Windows PC only.');
  const exe = resolveSpicetify(env, fs, platform);
  if (!exe) {
    return refuse('no-spicetify', 'spicetify was not found on PATH. Install Spicetify (https://spicetify.app), open a new terminal, and run this again.');
  }
  const appData = envVar(env, 'APPDATA');
  if (!appData) return refuse('no-appdata', 'APPDATA is not set, so the Spicetify Extensions folder is unknown.');
  log(`Found spicetify at ${exe}`);

  const templateFile = fileURLToPath(new URL(`./${EXTENSION_FILE}`, import.meta.url));
  let template;
  try { template = String(fs.readFileSync(templateFile, 'utf8')); } catch {
    return refuse('no-template', `Could not read ${templateFile}.`);
  }
  if (template.split(TOKEN_PLACEHOLDER).length !== 2) return refuse('bad-template', `${templateFile} must hold the token placeholder once.`);

  const tokenFile = path.join(root, 'data', 'desk-spicetify-token');
  let hadToken = false;
  try { hadToken = /^[0-9a-f]{32}$/.test(String(fs.readFileSync(tokenFile, 'utf8')).trim()); } catch { /* none yet */ }
  token = ensureSpicetifyToken(fs, tokenFile);
  if (!token) return refuse('no-token', 'Could not read or write data\\desk-spicetify-token.');
  if (!hadToken) {
    log('Made a new add-on token in data\\desk-spicetify-token. Restart TabletDock so it uses it.');
  }

  const dir = path.join(appData, 'spicetify', 'Extensions');
  const out = path.join(dir, EXTENSION_FILE);
  const tmp = `${out}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, template.replace(TOKEN_PLACEHOLDER, token));
    fs.renameSync(tmp, out);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to tidy */ }
    log(`Could not write ${out}: ${err?.message ?? err}`);
    return { ok: false, reason: 'write-failed' };
  }
  log(`Copied the add-on to ${out}, with its token filled in.`);

  const run = (args, timeout) => new Promise((resolve) => {
    try {
      execFile(exe, args, { shell: false, windowsHide: true, timeout, encoding: 'utf8' },
        (err, stdout, stderr) => resolve({ err, output: `${stdout ?? ''}\n${stderr ?? ''}`.trim() }));
    } catch (err) {
      resolve({ err, output: '' });
    }
  });
  const step = async (args, timeout) => {
    const shown = `spicetify ${args.join(' ')}`;
    const res = await run(args, timeout);
    if (!res.err) { log(`Ran ${shown}`); return true; }
    log(`${shown} failed: ${res.err?.message ?? res.err}`);
    if (res.output) log(res.output.slice(-OUTPUT_TAIL));
    return false;
  };

  if (!(await step(['config', 'extensions', EXTENSION_FILE], CONFIG_TIMEOUT_MS))) return { ok: false, reason: 'config-failed' };
  log('Running spicetify apply. Spotify restarts.');
  if (!(await step(['apply'], APPLY_TIMEOUT_MS))) {
    log('If Spotify updated itself recently, run "spicetify update", then this again.');
    return { ok: false, reason: 'apply-failed' };
  }
  log('Done. With TabletDock running, the add-on connects within a few seconds of Spotify opening.');
  return { ok: true };
}

/** `tabletdock spotify`. */
export async function main(root) {
  const res = await installSpicetify({ root, env: process.env, platform: process.platform, fs: nodeFs, execFile: nodeExecFile, log: line => console.log(line) });
  process.exitCode = res.ok ? 0 : 1;
}
