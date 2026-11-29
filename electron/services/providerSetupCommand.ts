// Pure command logic for the provider setup banner — no electron, no SDK, so
// it stays unit testable. The IPC wrapper lives in providerSetup.ts.
import * as path from 'path';

export type SetupProvider = 'claude' | 'codex' | 'gemini';
export type SetupIssue = 'signed-out' | 'not-installed';

export interface SetupCommand {
  /** What is written to the shell. */
  command: string;
  /** What the command block shows (hides the bundled binary's long path). */
  display: string;
}

export interface SetupDeps {
  /** The Claude CLI bundled with the Agent SDK, or null when not found. */
  claudeExe: string | null;
  platform: string;
}

const INSTALL: Record<SetupProvider, string> = {
  claude: 'npm install -g @anthropic-ai/claude-code',
  codex: 'npm install -g @openai/codex',
  gemini: 'npm install -g @google/gemini-cli',
};

// Each CLI's own sign-in. Gemini has no login subcommand; launching it
// signed-out opens its auth picker.
const SIGN_IN: Record<SetupProvider, string> = {
  claude: 'claude auth login',
  codex: 'codex login',
  gemini: 'gemini',
};

function quoteExe(exe: string, platform: string): string {
  // Windows terminals run cmd.exe; everything else is a POSIX-ish shell
  // (bash/zsh/fish all accept single quotes with no embedded quote).
  if (platform === 'win32') return `"${exe}"`;
  return `'${exe.replace(/'/g, `'\\''`)}'`;
}

/**
 * The shell command that fixes a provider setup issue. Claude prefers the
 * binary bundled with TAI — it signs in the same `~/.claude` account the SDK
 * reads, and works when Claude Code itself was never installed.
 */
export function setupCommandFor(provider: SetupProvider, issue: SetupIssue, deps: SetupDeps): SetupCommand {
  const signIn = SIGN_IN[provider];
  if (provider === 'claude' && deps.claudeExe) {
    // The bundled binary is always there, so "not installed" never applies.
    return { command: `${quoteExe(deps.claudeExe, deps.platform)} auth login`, display: signIn };
  }
  if (issue === 'not-installed') {
    // Install, then sign straight in: one click leaves the mode usable.
    const both = `${INSTALL[provider]} && ${signIn}`;
    return { command: both, display: both };
  }
  return { command: signIn, display: signIn };
}

/** Whether `name` resolves on the PATH TAI spawns provider CLIs with. */
export function onPath(name: string, pathVar: string, platform: string, exists: (p: string) => boolean): boolean {
  const exts = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  const delim = platform === 'win32' ? ';' : ':';
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  for (const dir of pathVar.split(delim)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (exists(join(dir, name + ext))) return true;
    }
  }
  return false;
}
