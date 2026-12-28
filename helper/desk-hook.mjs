// TabletDock hook: Claude Code runs this on each hook event (~/.claude/settings.json) and it tells the PC
// helper (desk-helper.mjs, 127.0.0.1:8917) what the session is doing, so the tablet can show it.
// It runs on every tool call, so it stays tiny: node: built-ins only, no other files.
// It never blocks or changes Claude: it prints nothing, swallows every error and always exits 0 within 2 s.
// Only { sessionId, cwd, event, notificationType?, title?, doing?, pid? } leaves this script; the prompt, Claude's
// replies, the transcript path and tool inputs (other than the todo list's in-progress line) are dropped here.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HOOK_URL = 'http://127.0.0.1:8917/hook';
export const MAX_DOING = 120;
const FETCH_ABORT_MS = 1200;
const HARD_EXIT_MS = 1500;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const MAX_ID = 128;
const MAX_CWD = 1024;
const MAX_TITLE = 200;
const MAX_TYPE = 64;

const EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd']);

const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, max) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined);
const cap = s => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_DOING);

/** "Task N of M: <text>" from a list of { status, content | subject | ... }, or "Tasks done" with no in-progress item. */
function taskLine(list) {
  const i = list.findIndex(t => isObject(t) && t.status === 'in_progress');
  if (i < 0) return 'Tasks done';
  const t = list[i];
  const text = [t.content, t.subject, t.title, t.activeForm].find(s => typeof s === 'string' && s.trim()) ?? '';
  return cap(`Task ${i + 1} of ${list.length}: ${text}`);
}

/** The first task list (an array of items with a status) in a tool's input or response. */
function findTaskList(...sources) {
  for (const src of sources) {
    if (!isObject(src)) continue;
    for (const key of ['todos', 'newTodos', 'tasks']) {
      const list = src[key];
      if (Array.isArray(list) && list.length && list.every(t => isObject(t) && typeof t.status === 'string')) return list;
    }
  }
  return null;
}

/** The short "doing" line for an event, or undefined. */
function doingFor(input, event) {
  if (event === 'PreToolUse') {
    const tool = str(input.tool_name, 80);
    return tool ? cap(`Running ${tool}`) : undefined;
  }
  if (event === 'PostToolUse') {
    if (input.tool_name === 'TodoWrite') {
      const list = findTaskList(input.tool_input, input.tool_response);
      return list ? taskLine(list) : undefined;
    }
    if (input.tool_name === 'TaskUpdate') {
      const list = findTaskList(input.tool_input, input.tool_response);
      if (list) return taskLine(list);
      // A single-task update: starting a task shows its subject.
      const ti = input.tool_input;
      if (isObject(ti) && ti.status === 'in_progress' && typeof ti.subject === 'string' && ti.subject.trim()) return cap(ti.subject);
      return 'Working on tasks';
    }
    return undefined;
  }
  if (event === 'Notification') {
    return typeof input.message === 'string' && input.message.trim() ? cap(input.message) : undefined;
  }
  return undefined;
}

const isPid = v => Number.isSafeInteger(v) && v > 0;
/**
 * Claude Code's process id from CLAUDE_PID (set by Claude Code for the commands it starts), or undefined unless it
 * is all digits and a positive safe integer. Free to read: the hook never looks the process up.
 */
export function claudePid(env) {
  const raw = env?.CLAUDE_PID;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return undefined;
  const pid = Number(raw);
  return isPid(pid) ? pid : undefined;
}

/**
 * The event to post to the helper, or null when the input isn't a usable hook event. Builds a fresh object
 * from an allow-list, so nothing else from the hook input can leak through. pid (Claude Code's process id) is
 * added only when it is a positive integer.
 */
export function toHelperEvent(hookInput, pid) {
  if (!isObject(hookInput)) return null;
  const sessionId = str(hookInput.session_id, MAX_ID);
  const event = hookInput.hook_event_name;
  if (!sessionId || typeof event !== 'string' || !EVENTS.has(event)) return null;
  const out = { sessionId, cwd: typeof hookInput.cwd === 'string' ? hookInput.cwd.slice(0, MAX_CWD) : '', event };
  if (event === 'Notification') {
    const type = str(hookInput.notification_type, MAX_TYPE);
    if (type) out.notificationType = type;
  }
  const title = str(hookInput.session_title, MAX_TITLE);
  if (title) out.title = title;
  const doing = doingFor(hookInput, event);
  if (doing) out.doing = doing;
  if (isPid(pid)) out.pid = pid;
  return out;
}

function readStdin() {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    const done = () => resolve(Buffer.concat(chunks).toString('utf8'));
    try {
      process.stdin.on('data', c => {
        size += c.length;
        if (size > MAX_STDIN_BYTES) { chunks.length = 0; process.stdin.destroy(); resolve(''); return; }
        chunks.push(c);
      });
      process.stdin.on('end', done);
      process.stdin.on('error', () => resolve(''));
    } catch { resolve(''); }
  });
}

/**
 * Read the hook input, post it to the helper, exit 0. TABLETDOCK_HOOK_URL overrides the helper URL for tests
 * only; nothing sets it in real use.
 */
export async function main() {
  try {
    const evt = toHelperEvent(JSON.parse(await readStdin()), claudePid(process.env));
    if (!evt) return;
    const url = process.env.TABLETDOCK_HOOK_URL || HOOK_URL;
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(evt),
      signal: AbortSignal.timeout(FETCH_ABORT_MS),
    });
  } catch { /* the helper is down or the input is bad: display only, never Claude's problem */ }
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
if (invokedDirectly) {
  const quit = () => process.exit(0);
  process.on('uncaughtException', quit);
  process.on('unhandledRejection', quit);
  // Whatever happens (stdin never closes, a stuck socket), leave well inside the 2 s rule and Claude's 3 s timeout.
  setTimeout(quit, HARD_EXIT_MS).unref();
  main().then(quit, quit);
}
