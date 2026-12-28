// Types for desk-status.mjs, so the TypeScript tests can import the plain-JS status line script.

/** One usage window: pct 0-100, resetsAt epoch seconds. */
export interface UsageWindow { pct: number; resetsAt: number }

/** The only fields that ever leave the status line script. */
export interface DeskUsage { fiveHour?: UsageWindow; sevenDay?: UsageWindow }

export const USAGE_URL: string;
export function toUsage(input: unknown): DeskUsage | null;
export function isWslBash(p: string): boolean;
export function resolveBash(env: Record<string, string | undefined> | null | undefined, fs: { existsSync(p: string): boolean }): string | null;
export function statusScriptPath(home?: string): string;
export function main(): Promise<void>;
export const HARD_EXIT_MS: number;
export function isBashName(p: string): boolean;
/** The status line command: main(), then exit 0, or exit 0 at the cap. hardExitMs is for tests only. */
export function runCli(opts?: { hardExitMs?: number }): void;
