export const EXTENSION_FILE: string;
export const TOKEN_PLACEHOLDER: string;
/** spicetify(.exe) on PATH, then %LOCALAPPDATA%\spicetify on Windows; null when absent. */
export function resolveSpicetify(env: Record<string, string | undefined>, fs: { statSync(p: string): { isFile(): boolean } }, platform: string): string | null;
export interface InstallDeps {
  root: string;
  env: Record<string, string | undefined>;
  platform: string;
  fs: Pick<typeof import('node:fs'), 'statSync' | 'readFileSync' | 'writeFileSync' | 'renameSync' | 'mkdirSync' | 'rmSync'>;
  execFile: (...args: any[]) => unknown;
  log: (line: string) => void;
}
export function installSpicetify(deps: InstallDeps): Promise<{ ok: boolean; reason?: string }>;
export function main(root: string): Promise<void>;
