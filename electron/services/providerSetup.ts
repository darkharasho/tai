import { ipcMain } from 'electron';
import * as fs from 'fs';
import { enrichEnv } from './platform';
import { claudeExecutable } from './claude';
import { onPath, setupCommandFor, type SetupCommand, type SetupIssue, type SetupProvider } from './providerSetupCommand';

function isProvider(v: unknown): v is SetupProvider {
  return v === 'claude' || v === 'codex' || v === 'gemini';
}

export function setupProviderSetupService(): void {
  ipcMain.handle('ai:setupCommand', (_event, provider: unknown, issue: unknown): SetupCommand | null => {
    if (!isProvider(provider) || (issue !== 'signed-out' && issue !== 'not-installed')) return null;
    let resolvedIssue: SetupIssue = issue;
    // A sign-in can't run without the CLI. Claude always has the bundled one.
    if (resolvedIssue === 'signed-out' && provider !== 'claude') {
      const env = enrichEnv();
      if (!onPath(provider, env.PATH || env.Path || '', process.platform, fs.existsSync)) resolvedIssue = 'not-installed';
    }
    return setupCommandFor(provider, resolvedIssue, { claudeExe: claudeExecutable(), platform: process.platform });
  });
}
