// `tabletdock claude`: adds TabletDock's hooks to Claude Code's user settings (~/.claude/settings.json), so its
// sessions and usage show on the tablet. `tabletdock claude --remove` takes them out. The old file is backed up first,
// and only TabletDock's own entries are ever added or removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVENTS = {
  SessionStart: '*', UserPromptSubmit: null, PreToolUse: '*', PostToolUse: 'TodoWrite|TaskUpdate',
  Notification: 'permission_prompt|agent_needs_input|idle_prompt', Stop: null, SessionEnd: '*',
};
const HOOK_FILE = 'tabletdock-hook.mjs';
const STATUS_FILE = 'tabletdock-status.mjs';
const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const ours = (cmd, file) => typeof cmd === 'string' && cmd.includes(file);

/** The settings with TabletDock's entries taken out. Pure. */
export function withoutHooks(settings) {
  const out = structuredClone(settings);
  if (isObject(out.hooks)) {
    for (const [event, groups] of Object.entries(out.hooks)) {
      if (!Array.isArray(groups)) continue;
      const kept = groups
        .map(g => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter(h => !ours(h?.command, HOOK_FILE)) } : g))
        .filter((g, i) => !Array.isArray(g?.hooks) || g.hooks.length > 0 || groups[i].hooks.length === 0);
      if (kept.length) out.hooks[event] = kept; else delete out.hooks[event];
    }
    if (!Object.keys(out.hooks).length) delete out.hooks;
  }
  if (ours(out.statusLine?.command, STATUS_FILE)) delete out.statusLine;
  return out;
}

/** The settings with TabletDock's hooks added once. A status line someone already has is left alone. Pure. */
export function withHooks(settings, dir) {
  const out = withoutHooks(settings);
  const cmd = file => `node "${path.join(dir, file).replace(/\\/g, '/')}"`;
  out.hooks = isObject(out.hooks) ? out.hooks : {};
  for (const [event, matcher] of Object.entries(EVENTS)) {
    const group = { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd(HOOK_FILE), timeout: 3 }] };
    out.hooks[event] = [...(Array.isArray(out.hooks[event]) ? out.hooks[event] : []), group];
  }
  const usage = !out.statusLine;
  if (usage) out.statusLine = { type: 'command', command: cmd(STATUS_FILE) };
  return { settings: out, usage };
}

export function main(root, { remove = false, home = os.homedir(), log = console.log } = {}) {
  const file = path.join(home, '.claude', 'settings.json');
  let text = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let settings = {};
  if (text !== null && text.trim()) {
    try { settings = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { settings = null; }
    if (!isObject(settings)) { log(`${file} isn't valid JSON, so nothing was changed.`); return false; }
  }
  if (remove && text === null) { log('Nothing to remove.'); return true; }

  // The scripts are copied to a folder that stays put, so an npx cache clean-up can't break Claude Code's hooks.
  const dir = path.join(root, 'claude');
  let next, usage = false;
  if (remove) next = withoutHooks(settings);
  else {
    fs.mkdirSync(dir, { recursive: true });
    const here = path.dirname(fileURLToPath(import.meta.url));
    fs.copyFileSync(path.join(here, 'desk-hook.mjs'), path.join(dir, HOOK_FILE));
    fs.copyFileSync(path.join(here, 'desk-status.mjs'), path.join(dir, STATUS_FILE));
    ({ settings: next, usage } = withHooks(settings, dir));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text !== null) {
    const backup = `${file}.tabletdock-backup`;
    fs.writeFileSync(backup, text);
    log(`Backed up your Claude Code settings to ${backup}`);
  }
  const tmp = `${file}.tabletdock-tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(tmp, file);
  if (remove) { log('Removed. Restart any open Claude Code windows.'); return true; }
  log('Claude Code is connected. Restart any open Claude Code windows, then turn on the Claude panels in Settings.');
  if (!usage) log('You already have a Claude Code status line, so it was left alone. Sessions will show, but usage will not.');
  return true;
}
