// `tabletdock say` and `tabletdock run`: put a line on the tablet, or show a command's progress there.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const post = async (port, what, body) => {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/setup/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch { return false; }
};
const OFF = "TabletDock isn't running on this PC. Start it first: double-click Start TabletDock, or run npm start.";

export async function say(port, words) {
  const text = words.join(' ').trim();
  if (!text) { console.error('Say what? For example: tabletdock say "Dinner is ready"'); return 1; }
  if (await post(port, 'notice', { text })) return 0;
  console.error(OFF);
  return 1;
}

/** Runs the command as if you had typed it, and answers with its own exit code even when no tablet is listening. */
export async function run(port, words) {
  if (!words.length) { console.error('Run what? For example: tabletdock run npm test'); return 1; }
  const id = randomUUID(), label = words.join(' ');
  if (!await post(port, 'job', { id, label, state: 'running' })) console.error(`${OFF} (running your command anyway)`);
  // A shell on Windows, where npm and friends are .cmd files; the words are the person's own command line.
  const quoted = words.map(w => (/[\s"&|<>^()]/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w));
  const child = process.platform === 'win32' ? spawn(quoted.join(' '), { stdio: 'inherit', shell: true }) : spawn(words[0], words.slice(1), { stdio: 'inherit' });
  const code = await new Promise((done) => { child.on('error', (e) => { console.error(e.message); done(127); }); child.on('exit', c => done(c ?? 1)); });
  await post(port, 'job', { id, state: code === 0 ? 'ok' : 'failed' });
  return code;
}
