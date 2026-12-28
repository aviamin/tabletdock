import { test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toHelperEvent, claudePid, HOOK_URL, MAX_DOING } from '../helper/desk-hook.mjs';
import { applyHookEvent, type HelperSession } from '../helper/desk-helper.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../helper/desk-hook.mjs');
// The shipped example; copying it to .claude/settings.json turns the hooks on (docs/setup/desk-mode.md).

interface RunResult { code: number | null; stdout: string; stderr: string; ms: number }

/** Run the real hook script with this stdin; TABLETDOCK_HOOK_URL (tests only) points it somewhere else. */
function runHook(stdin: string, url: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    // No CLAUDE_PID, so a run inside Claude Code posts the same as one outside it.
    const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, CLAUDE_PID: '', TABLETDOCK_HOOK_URL: url } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.on('error', () => { /* the script may exit before reading it all */ });
    child.stdin.end(stdin);
  });
}

/** A port nothing listens on: bind one, then close it. */
async function closedPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>(r => srv.close(() => r()));
  return port;
}

/** A stand-in helper listener that records every body it receives. */
async function recorder(): Promise<{ url: string; bodies: string[]; close(): Promise<void> }> {
  const bodies: string[] = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => { bodies.push(b); res.writeHead(204); res.end(); });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/hook`, bodies, close: () => new Promise<void>(r => srv.close(() => r())) };
}

const base = { session_id: 'abc-123', cwd: 'C:\\Users\\sam\\Garden\\.worktrees\\lane-c', transcript_path: 'C:\\t.jsonl' };

test('hook never blocks', async () => {
  const port = await closedPort();
  const input = JSON.stringify({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  const r = await runHook(input, `http://127.0.0.1:${port}/hook`);
  expect(r.code).toBe(0);
  expect(r.stdout).toBe('');
  expect(r.stderr).toBe('');
  expect(r.ms).toBeLessThan(2000);
});

test('hook never blocks when stdin never closes', async () => {
  const port = await closedPort();
  const started = Date.now();
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, TABLETDOCK_HOOK_URL: `http://127.0.0.1:${port}/hook` } });
  try {
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.stdin.write('{"session_id":');
    const code = await new Promise<number | null>(r => child.on('close', c => r(c)));
    expect(code).toBe(0);
    expect(out).toBe('');
    expect(Date.now() - started).toBeLessThan(2000);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test('hook posts the event to the helper', async () => {
  const rec = await recorder();
  try {
    const input = JSON.stringify({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'x' } });
    const r = await runHook(input, rec.url);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(rec.bodies).toHaveLength(1);
    expect(JSON.parse(rec.bodies[0])).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PreToolUse', doing: 'Running Edit' });
  } finally { await rec.close(); }
});

test('prompt text is dropped', async () => {
  const secret = 'my secret prompt about the bank';
  const input = { ...base, hook_event_name: 'UserPromptSubmit', prompt: secret, session_title: 'Desk work' };
  expect(toHelperEvent(input)).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'UserPromptSubmit', title: 'Desk work' });
  const stop = toHelperEvent({ ...base, hook_event_name: 'Stop', last_assistant_message: secret });
  expect(JSON.stringify(stop)).not.toContain(secret);
  expect(JSON.stringify(stop)).not.toContain('jsonl');

  const rec = await recorder();
  try {
    const r = await runHook(JSON.stringify(input), rec.url);
    expect(r.code).toBe(0);
    expect(rec.bodies).toHaveLength(1);
    expect(rec.bodies[0]).not.toContain(secret);
    expect(rec.bodies[0]).not.toContain('transcript');
  } finally { await rec.close(); }
});

test('tool inputs other than todos are dropped', () => {
  const bash = toHelperEvent({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat .env' } });
  expect(bash).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PreToolUse', doing: 'Running Bash' });
  expect(JSON.stringify(bash)).not.toContain('.env');

  const todos = [
    { content: 'Write tests', status: 'completed', activeForm: 'Writing tests' },
    { content: 'Implement the hook', status: 'in_progress', activeForm: 'Implementing' },
    { content: 'Commit', status: 'pending', activeForm: 'Committing' },
  ];
  const todo = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TodoWrite', tool_input: { todos }, tool_response: { oldTodos: [], newTodos: todos } });
  expect(todo).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PostToolUse', doing: 'Task 2 of 3: Implement the hook' });
  expect(JSON.stringify(todo)).not.toContain('Commit');

  // No in-progress item: the list is finished (or not started), so "Tasks done".
  const none = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'A', status: 'completed' }] } });
  expect(none).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PostToolUse', doing: 'Tasks done' });

  // TaskUpdate without a list gives a generic line and nothing from its input.
  const upd = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: { taskId: '4', status: 'in_progress', description: 'hidden detail' } });
  expect(upd).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PostToolUse', doing: 'Working on tasks' });
  // TaskUpdate that starts a task with a subject shows the subject, capped.
  const started = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate',
    tool_input: { taskId: '4', status: 'in_progress', subject: 'Wire the hook', description: 'hidden detail' } });
  expect(started).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'PostToolUse', doing: 'Wire the hook' });
  const longSubject = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate',
    tool_input: { taskId: '4', status: 'in_progress', subject: 's'.repeat(300) } });
  expect(longSubject?.doing).toHaveLength(120);
  // A subject without in_progress (or a non-string subject) is not shown.
  for (const ti of [{ taskId: '4', status: 'completed', subject: 'Done thing' }, { taskId: '4', status: 'in_progress', subject: 7 }]) {
    expect(toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: ti })?.doing).toBe('Working on tasks');
  }
  // TaskUpdate that carries a task list is read like TodoWrite.
  const updList = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: { taskId: '2' },
    tool_response: { tasks: [{ subject: 'One', status: 'completed' }, { subject: 'Two', status: 'in_progress' }] } });
  expect(updList?.doing).toBe('Task 2 of 2: Two');

  // Any other PostToolUse tool forwards nothing about its input.
  const other = toHelperEvent({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'secret.txt' } });
  expect(JSON.stringify(other)).not.toContain('secret');

  // doing is capped.
  const long = toHelperEvent({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'x'.repeat(500) });
  expect(long?.doing).toHaveLength(MAX_DOING);
  expect(MAX_DOING).toBe(120);
});

test('bad stdin exits 0', async () => {
  const port = await closedPort();
  const url = `http://127.0.0.1:${port}/hook`;
  for (const stdin of ['', 'not json', '[]', 'null', '42', '{}', '{"session_id": 5}']) {
    const r = await runHook(stdin, url);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  }
  for (const bad of [null, undefined, 42, 'x', [], {}, { session_id: '' }, { session_id: 'a' }, { hook_event_name: 'Stop' }]) {
    expect(toHelperEvent(bad)).toBeNull();
  }
});

test('notification types map', () => {
  const sessions = new Map<string, HelperSession>();
  const n = (type: string, message: string) =>
    toHelperEvent({ ...base, hook_event_name: 'Notification', notification_type: type, message });

  const needs = n('agent_needs_input', 'Claude needs your input');
  expect(needs).toEqual({ sessionId: 'abc-123', cwd: base.cwd, event: 'Notification', notificationType: 'agent_needs_input', doing: 'Claude needs your input' });
  applyHookEvent(sessions, needs, 1000);
  expect(sessions.get('abc-123')?.state).toBe('approve');

  applyHookEvent(sessions, n('permission_prompt', 'Claude needs permission to use Bash'), 2000);
  expect(sessions.get('abc-123')).toMatchObject({ state: 'approve', doing: 'Claude needs permission to use Bash', label: 'Lane C' });

  applyHookEvent(sessions, n('idle_prompt', 'Claude is waiting for your input'), 3000);
  expect(sessions.get('abc-123')?.state).toBe('done');
});

test('hook imports only node built-ins', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const specs = [
    ...src.matchAll(/^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/gm),
    ...src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
    ...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g),
    ...src.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g),
  ].map(m => m[1]);
  expect(specs.length).toBeGreaterThan(0);
  for (const s of specs) expect(s.startsWith('node:'), s).toBe(true);
  // Every import statement was counted above (none hide on a later line).
  expect(src.match(/^\s*import\b/gm)?.length).toBe(specs.length);
});

test('run-directly check uses real paths', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  expect(src).toMatch(/realpathSync\(path\.resolve\(process\.argv\[1\]\)\)/);
  expect(src).toMatch(/realpathSync\(fileURLToPath\(import\.meta\.url\)\)/);
});

test('timing leaves headroom', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  expect(src).toMatch(/const HARD_EXIT_MS = 1500;/);
  expect(src).toMatch(/const FETCH_ABORT_MS = 1200;/);
});

test('the real helper URL is the loopback listener', () => {
  expect(HOOK_URL).toBe('http://127.0.0.1:8917/hook');
});

// ------------------------------------------------------------ Claude Code's pid

test("the hook's pid is a positive integer or absent", () => {
  const input = { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash' };
  expect(toHelperEvent(input, 26276)?.pid).toBe(26276);
  for (const bad of [undefined, null, 0, -4, 1.5, '26276', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, { pid: 1 }]) {
    expect('pid' in toHelperEvent(input, bad)!).toBe(false);
  }
  // A pid never makes a bad event usable.
  expect(toHelperEvent({ hook_event_name: 'PreToolUse' }, 26276)).toBeNull();
});

test("the hook's pid comes from CLAUDE_PID, and only a positive safe integer is sent", () => {
  expect(claudePid({ CLAUDE_PID: '26276' })).toBe(26276);
  expect(claudePid({ CLAUDE_PID: String(Number.MAX_SAFE_INTEGER) })).toBe(Number.MAX_SAFE_INTEGER);
  // Missing.
  expect(claudePid({})).toBeUndefined();
  expect(claudePid(undefined)).toBeUndefined();
  expect(claudePid(null)).toBeUndefined();
  // Garbage, and too large.
  for (const bad of ['', 'abc', '0', '00', '-5', '1e3', '12.5', '0x1F', ' 26276', '26276 ', '262 76', '26276abc',
    '9007199254740992', '99999999999999999999']) {
    expect(claudePid({ CLAUDE_PID: bad })).toBeUndefined();
  }
  // Wired through: an event carries it, and garbage leaves no pid field at all.
  const input = { ...base, hook_event_name: 'Stop' };
  expect(toHelperEvent(input, claudePid({ CLAUDE_PID: '26276' }))?.pid).toBe(26276);
  expect('pid' in toHelperEvent(input, claudePid({ CLAUDE_PID: 'abc' }))!).toBe(false);
});

test('the hook posts CLAUDE_PID as pid, and nothing when it is not set', async () => {
  const rec = await recorder();
  try {
    const stdin = JSON.stringify({ ...base, hook_event_name: 'Stop' });
    const run = (extra: Record<string, string | undefined>) => new Promise<number | null>((resolve, reject) => {
      const env: Record<string, string | undefined> = { ...process.env, TABLETDOCK_HOOK_URL: rec.url, ...extra };
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
      const child = spawn(process.execPath, [SCRIPT], { env });
      child.on('error', reject);
      child.on('close', resolve);
      child.stdin.end(stdin);
    });
    expect(await run({ CLAUDE_PID: '26276' })).toBe(0);
    expect(await run({ CLAUDE_PID: undefined })).toBe(0);
    expect(await run({ CLAUDE_PID: '1e3' })).toBe(0);
    const bodies = rec.bodies.map(b => JSON.parse(b));
    expect(bodies.map(b => b.pid)).toEqual([26276, undefined, undefined]);
    expect(bodies.every((b, i) => i === 0 || !('pid' in b))).toBe(true);
  } finally {
    await rec.close();
  }
});

