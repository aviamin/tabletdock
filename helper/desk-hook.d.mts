// Types for desk-hook.mjs, so the TypeScript tests can import the plain-JS hook script.
type HookEventName = 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse' | 'Notification' | 'Stop' | 'SessionEnd';

/** The only fields that ever leave the hook script. */
export interface HelperHookEvent {
  sessionId: string;
  cwd: string;
  event: HookEventName;
  notificationType?: string;
  title?: string;
  doing?: string;
  /** Claude Code's process id: a positive integer, or absent. Nothing else about the process. */
  pid?: number;
}

export const HOOK_URL: string;
export const MAX_DOING: number;
/** CLAUDE_PID as a positive safe integer (all digits, nothing else), else undefined. */
export function claudePid(env: Record<string, string | undefined> | null | undefined): number | undefined;
export function toHelperEvent(hookInput: unknown, pid?: unknown): HelperHookEvent | null;
export function main(): Promise<void>;
