// Starts TabletDock when you sign in to Windows: one shortcut in your own Startup folder, nothing else. Removing it undoes it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const shortcutPath = (env = process.env) => (env.APPDATA ? path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'TabletDock.lnk') : null);
export const startupOn = (env = process.env) => { const f = shortcutPath(env); return !!f && fs.existsSync(f); };

const quote = s => `'${String(s).replace(/'/g, "''")}'`;
/** Opens minimised, so there is still a window to close. */
export const shortcutScript = (file, node, bin, args) =>
  `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${quote(file)}); $s.TargetPath = ${quote(node)}; $s.Arguments = ${quote([`"${bin}"`, ...args].join(' '))}; $s.WorkingDirectory = ${quote(path.dirname(bin))}; $s.WindowStyle = 7; $s.Description = 'TabletDock'; $s.Save()`;

export async function setStartup(on, { bin, port = 8916, env = process.env, platform = process.platform }) {
  const file = shortcutPath(env);
  if (platform !== 'win32' || !file) return false;
  if (!on) { fs.rmSync(file, { force: true }); return true; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const script = shortcutScript(file, process.execPath, bin, ['--no-open', ...(port === 8916 ? [] : ['--port', String(port)])]);
  return new Promise((done) => { execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000 }, err => done(!err && fs.existsSync(file))); });
}
