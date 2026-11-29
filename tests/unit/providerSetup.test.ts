import { describe, it, expect } from 'vitest';
import { setupIssueFromAnswer, setupIssueFromError, setupCopy } from '@/utils/providerSetup';
import { setupCommandFor, onPath } from '../../electron/services/providerSetupCommand';

describe('setupIssueFromError', () => {
  // Real text the CLIs printed when signed out (captured 2026-11-29).
  it('reads a signed-out Codex 401', () => {
    expect(setupIssueFromError(
      'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses',
    )).toBe('signed-out');
  });

  it('reads Claude\'s login refusal', () => {
    expect(setupIssueFromError('Not logged in · Please run /login')).toBe('signed-out');
    expect(setupIssueFromError('Invalid API key · Please run /login')).toBe('signed-out');
  });

  it('reads Gemini with no auth method', () => {
    expect(setupIssueFromError(
      'Gemini: Please set an Auth method in your ~/.gemini/settings.json or specify one of the following environment variables before running: GEMINI_API_KEY',
    )).toBe('signed-out');
  });

  it('reads a missing CLI', () => {
    expect(setupIssueFromError('Codex process error: spawn codex ENOENT')).toBe('not-installed');
    expect(setupIssueFromError('Gemini unavailable: spawn gemini ENOENT')).toBe('not-installed');
  });

  it('ignores unrelated errors', () => {
    expect(setupIssueFromError('rate limit exceeded')).toBeNull();
    expect(setupIssueFromError('ECONNREFUSED')).toBeNull();
    expect(setupIssueFromError('')).toBeNull();
    expect(setupIssueFromError(undefined)).toBeNull();
  });
});

describe('setupIssueFromAnswer', () => {
  it('catches Claude\'s synthetic not-logged-in answer', () => {
    expect(setupIssueFromAnswer('Not logged in · Please run /login')).toBe('signed-out');
  });

  it('leaves answers that only talk about auth alone', () => {
    expect(setupIssueFromAnswer('The server returned 401 Unauthorized, so your token is wrong.')).toBeNull();
    expect(setupIssueFromAnswer('If you are not logged in, run `gh auth login`.')).toBeNull();
    expect(setupIssueFromAnswer('Here is how it works:\nNot logged in · Please run /login')).toBeNull();
  });
});

describe('setupCopy', () => {
  it('names the provider and the action', () => {
    const c = setupCopy({ provider: 'codex', issue: 'signed-out' });
    expect(c.title).toBe("Codex isn't signed in");
    expect(c.action).toBe('Sign in to Codex');
    expect(setupCopy({ provider: 'gemini', issue: 'not-installed' }).action).toBe('Install Gemini CLI');
  });
});

describe('setupCommandFor', () => {
  const linux = { claudeExe: null, platform: 'linux' };

  it('signs in each CLI with its own command', () => {
    expect(setupCommandFor('codex', 'signed-out', linux)).toEqual({ command: 'codex login', display: 'codex login' });
    expect(setupCommandFor('gemini', 'signed-out', linux)).toEqual({ command: 'gemini', display: 'gemini' });
    expect(setupCommandFor('claude', 'signed-out', linux)).toEqual({ command: 'claude auth login', display: 'claude auth login' });
  });

  it('uses the bundled Claude binary when there is one, showing the short form', () => {
    const r = setupCommandFor('claude', 'signed-out', { claudeExe: "/opt/TAI/it's/claude", platform: 'linux' });
    expect(r.command).toBe(`'/opt/TAI/it'\\''s/claude' auth login`);
    expect(r.display).toBe('claude auth login');
    // Bundled means never "not installed".
    expect(setupCommandFor('claude', 'not-installed', { claudeExe: '/x/claude', platform: 'linux' }).command)
      .toBe(`'/x/claude' auth login`);
  });

  it('double-quotes the bundled binary for cmd.exe', () => {
    const r = setupCommandFor('claude', 'signed-out', { claudeExe: 'C:\\Program Files\\TAI\\claude.exe', platform: 'win32' });
    expect(r.command).toBe('"C:\\Program Files\\TAI\\claude.exe" auth login');
  });

  it('installs then signs in when the CLI is missing', () => {
    expect(setupCommandFor('codex', 'not-installed', linux).command).toBe('npm install -g @openai/codex && codex login');
    expect(setupCommandFor('gemini', 'not-installed', linux).command).toBe('npm install -g @google/gemini-cli && gemini');
  });
});

describe('onPath', () => {
  it('finds a binary in a PATH directory', () => {
    const files = new Set(['/usr/bin/codex']);
    expect(onPath('codex', '/bin:/usr/bin', 'linux', p => files.has(p))).toBe(true);
    expect(onPath('gemini', '/bin:/usr/bin', 'linux', p => files.has(p))).toBe(false);
  });

  it('tries Windows extensions', () => {
    const files = new Set(['C:\\npm\\codex.cmd']);
    expect(onPath('codex', 'C:\\Windows;C:\\npm', 'win32', p => files.has(p))).toBe(true);
  });
});
