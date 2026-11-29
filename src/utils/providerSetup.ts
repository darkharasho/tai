import type { AIProvider } from '@/types';

/**
 * Why an AI turn could not run: the provider's CLI is signed out, or (for the
 * CLIs TAI runs from PATH) not installed at all. TAI has no login of its own —
 * each mode reuses the credentials its vendor's CLI saved — so these are the
 * two setup gaps a new user hits.
 */
export type SetupIssue = 'signed-out' | 'not-installed';

export interface ProviderSetup {
  provider: AIProvider;
  issue: SetupIssue;
}

// Phrases the CLIs print when they have no usable credentials. Error-channel
// text only: an answer that merely *mentions* a 401 must not raise the banner.
const SIGNED_OUT_ERROR = new RegExp([
  String.raw`not logged in`,
  String.raw`please run /login`,
  String.raw`\b401\b`,
  String.raw`unauthori[sz]ed`,
  String.raw`authentication_failed`,
  String.raw`missing bearer`,
  String.raw`invalid (x-)?api[ -]key`,
  String.raw`set an auth method`,
  String.raw`oauth token has expired`,
  String.raw`please (re-?)?authenticate`,
].join('|'), 'i');

// Claude reports a missing login as an ordinary (synthetic) answer — "Not
// logged in · Please run /login" — so answer text gets this narrower check.
// "/login" names a Claude Code command TAI doesn't have, which is exactly the
// dead end the banner replaces.
const SIGNED_OUT_ANSWER = /^\s*(not logged in|invalid api key)\b[^\n]*please run \/login/i;

// spawn() failing to find the binary: "spawn codex ENOENT".
const NOT_INSTALLED = /\bspawn\s+\S*?(codex|gemini|claude)\S*\s+ENOENT\b|command not found|no such file or directory.*\b(codex|gemini)\b/i;

/** Classify text from a provider's error channel. */
export function setupIssueFromError(text: string | undefined | null): SetupIssue | null {
  if (!text) return null;
  if (NOT_INSTALLED.test(text)) return 'not-installed';
  if (SIGNED_OUT_ERROR.test(text)) return 'signed-out';
  return null;
}

/** Classify a provider's answer text (narrow: only a whole login refusal). */
export function setupIssueFromAnswer(text: string | undefined | null): SetupIssue | null {
  if (!text) return null;
  return SIGNED_OUT_ANSWER.test(text) ? 'signed-out' : null;
}

const NAMES: Record<AIProvider, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };

/** The banner's wording for an issue. */
export function setupCopy(setup: ProviderSetup): { title: string; detail: string; action: string } {
  const name = NAMES[setup.provider];
  if (setup.issue === 'not-installed') {
    return {
      title: `The ${name} CLI isn't installed`,
      detail: `TAI's ${name} mode runs the ${setup.provider} command-line tool. Install it, sign in, then ask again.`,
      action: `Install ${name} CLI`,
    };
  }
  return {
    title: `${name} isn't signed in`,
    detail: `TAI uses the sign-in saved by the ${setup.provider} CLI (it has no /login of its own). Sign in once in this terminal, then ask again.`,
    action: `Sign in to ${name}`,
  };
}
