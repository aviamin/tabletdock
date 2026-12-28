// TabletDock status line: Claude Code runs this as the project status line (~/.claude/settings.json). It runs
// the user's own ~/.claude/statusline-command.sh (never edits it) and passes its output through byte for byte, so the
// status line looks the same, then tells the PC helper (desk-helper.mjs, 127.0.0.1:8917/usage) the Claude
// usage windows, so the tablet can show them.
// It never hurts Claude Code: node: built-ins only, it prints nothing of its own, swallows every error and always
// exits 0 (at the latest on a 30 s backstop). Only { fiveHour?, sevenDay? }, each { pct, resetsAt }, leaves this
// script; the model, cwd, cost, session and transcript fields are dropped here.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const USAGE_URL = 'http://127.0.0.1:8917/usage';
const FETCH_ABORT_MS = 500;
// A backstop against a hung child or stdin only: the user's own script takes about 5 s, and Claude Code supersedes
// slow status line runs itself, so the normal exit is "child ended and the post settled".
export const HARD_EXIT_MS = 30_000;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;

const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);

/** One window, { pct 0-100, resetsAt epoch seconds }, from { used_percentage, resets_at }, else null. */
function usageWindow(v) {
  if (!isObject(v) || !finite(v.used_percentage) || !finite(v.resets_at)) return null;
  return { pct: Math.min(100, Math.max(0, v.used_percentage)), resetsAt: v.resets_at };
}

/**
 * The usage to post, `{ fiveHour?, sevenDay? }`, from the status line input's rate_limits, or null when neither
 * window is usable (before the first reply, rate_limits is missing). Builds a fresh object from an allow-list,
 * so nothing else from the input can leak through.
 */
export function toUsage(input) {
  if (!isObject(input) || !isObject(input.rate_limits)) return null;
  const fiveHour = usageWindow(input.rate_limits.five_hour);
  const sevenDay = usageWindow(input.rate_limits.seven_day);
  if (!fiveHour && !sevenDay) return null;
  const out = {};
  if (fiveHour) out.fiveHour = fiveHour;
  if (sevenDay) out.sevenDay = sevenDay;
  return out;
}

/**
 * A Windows path folded for comparing: backslashes, normalized, lower case, and trailing dots and spaces dropped
 * (Windows ignores them, so `bash.exe.` and `bash.exe ` open bash.exe).
 */
const fold = p => path.win32.normalize(String(p).replace(/\//g, '\\')).toLowerCase().replace(/[. ]+$/, '');

/** True for WSL's bash (C:\Windows\System32\bash.exe, or its Sysnative / SysWOW64 aliases), under any casing or slashes. */
export function isWslBash(p) {
  return /\\windows\\(system32|sysnative|syswow64)\\bash\.exe$/.test(fold(p));
}

/** True when the path's file name is bash.exe or bash (any casing, trailing dots and spaces ignored). */
export function isBashName(p) {
  const base = path.win32.basename(fold(p));
  return base === 'bash.exe' || base === 'bash';
}

/** env.PATH (any key casing, as a plain object may carry Path), else ''. */
function envPath(env) {
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() === 'PATH' && typeof v === 'string') return v;
  return '';
}

const usable = (fsys, p) => {
  try { return path.win32.isAbsolute(p) && !isWslBash(p) && fsys.existsSync(p); } catch { return false; }
};

/**
 * The bash to run the user's script with, or null. In order:
 * 1. env.SHELL, when it is absolute, exists, and isn't WSL's bash;
 * 2. Git's bash, found from git.exe on env.PATH: from <Git>\cmd, <Git>\bin or <Git>\mingw64\bin up to <Git>, then
 *    <Git>\bin\bash.exe, then <Git>\usr\bin\bash.exe.
 * Never C:\Windows\System32\bash.exe (WSL). Pure: env and fs ({ existsSync }) are passed in; it runs nothing.
 */
export function resolveBash(env, fsys) {
  try {
    if (!isObject(env)) return null;
    const shell = env.SHELL;
    // Only a bash: SHELL naming cmd.exe or powershell.exe must never get the user's script.
    if (typeof shell === 'string' && isBashName(shell) && usable(fsys, shell)) return shell;
    for (const raw of envPath(env).split(';')) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1');
      if (!dir || !path.win32.isAbsolute(dir)) continue;
      if (!usable(fsys, path.win32.join(dir, 'git.exe'))) continue;
      let root = path.win32.normalize(dir).replace(/\\+$/, '');
      const leaf = path.win32.basename(root).toLowerCase();
      if (leaf === 'cmd') root = path.win32.dirname(root);
      else if (leaf === 'bin') {
        root = path.win32.dirname(root);
        if (path.win32.basename(root).toLowerCase() === 'mingw64') root = path.win32.dirname(root);
      } else continue;
      for (const bash of [path.win32.join(root, 'bin', 'bash.exe'), path.win32.join(root, 'usr', 'bin', 'bash.exe')]) {
        if (usable(fsys, bash)) return bash;
      }
    }
  } catch { /* fall through */ }
  return null;
}

/** The owner's status line script, ~/.claude/statusline-command.sh. */
export function statusScriptPath(home = os.homedir()) {
  return path.join(home, '.claude', 'statusline-command.sh');
}

function readStdin() {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    const done = () => resolve(Buffer.concat(chunks));
    try {
      process.stdin.on('data', c => {
        size += c.length;
        if (size > MAX_STDIN_BYTES) { chunks.length = 0; process.stdin.destroy(); resolve(Buffer.alloc(0)); return; }
        chunks.push(c);
      });
      process.stdin.on('end', done);
      process.stdin.on('error', () => resolve(Buffer.alloc(0)));
    } catch { resolve(Buffer.alloc(0)); }
  });
}

let child = null;

/** Run the user's script on this stdin and stream its stdout to ours as it arrives. Resolves when it ends. */
function runStatusScript(bash, script, stdin) {
  return new Promise(resolve => {
    try {
      child = spawn(bash, [script], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      child.on('error', () => resolve());
      child.stdout.on('data', c => { try { process.stdout.write(c); } catch { /* ignore */ } });
      child.on('close', () => resolve());
      child.stdin.on('error', () => { /* the script may not read it all */ });
      child.stdin.end(stdin);
    } catch { resolve(); }
  });
}

/** Post the usage; settles within the 500 ms abort, and never throws. */
async function postUsage(url, usage) {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(usage),
      signal: AbortSignal.timeout(FETCH_ABORT_MS),
    });
  } catch { /* the helper is down: display only, never Claude's problem */ }
}

/**
 * Read the status line input, print the user's status line, post the usage, and resolve once both have settled.
 * Printing never waits on the post. TABLETDOCK_USAGE_URL overrides the helper URL for tests only.
 */
export async function main() {
  try {
    const stdin = await readStdin();
    let input = null;
    try { input = JSON.parse(stdin.toString('utf8')); } catch { /* garbage: still run the user's script */ }
    const usage = toUsage(input);
    const posting = usage ? postUsage(process.env.TABLETDOCK_USAGE_URL || USAGE_URL, usage) : Promise.resolve();
    const bash = resolveBash(process.env, fs);
    const script = statusScriptPath();
    const printing = bash && fs.existsSync(script) ? runStatusScript(bash, script, stdin) : Promise.resolve();
    await Promise.all([printing, posting]);
  } catch { /* never Claude's problem */ }
}

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false;
    // Real paths, so a symlinked or junctioned folder (or a different drive-letter case) still matches.
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch { return false; }
})();
/**
 * Run as the status line command: main(), then exit 0, or exit 0 at the hard cap. hardExitMs is for tests only
 * (a runner passes a short cap); real use always gets HARD_EXIT_MS.
 */
export function runCli({ hardExitMs = HARD_EXIT_MS } = {}) {
  const quit = () => {
    // If the cap fires, kill the bash child so no orphaned bash keeps running. Its own children (git, python) are
    // left to finish on their own: a known, accepted limit.
    try { if (child && child.exitCode === null && child.signalCode === null) child.kill(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('uncaughtException', quit);
  process.on('unhandledRejection', quit);
  // Whatever happens (stdin never closes, the user's script hangs, a stuck socket), leave within 30 s.
  setTimeout(quit, hardExitMs).unref();
  // The empty write's callback runs after every earlier write has flushed, so no output is cut off.
  const finish = () => { try { process.stdout.write('', quit); } catch { quit(); } };
  main().then(finish, finish);
}
if (invokedDirectly) runCli();
