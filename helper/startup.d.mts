export function shortcutPath(env?: NodeJS.ProcessEnv): string | null;
export function startupOn(env?: NodeJS.ProcessEnv): boolean;
export function shortcutScript(file: string, node: string, bin: string, args: string[]): string;
export function setStartup(on: boolean, o: { bin: string; port?: number; env?: NodeJS.ProcessEnv; platform?: string }): Promise<boolean>;
