import { ipcMain, BrowserWindow } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { enrichEnv, resolveBinary } from './platform';
import {
  parseClaudeLimits,
  parseCodexLimits,
  type UsageProvider,
  type UsageSnapshot,
} from '../../src/utils/usageLimits';

// Plan usage limits for the composer's usage pill. The renderer asks (on
// mount, on a slow interval, after each turn); this side caches so those asks
// never hammer the providers, and pushes `usage:update` when a turn brings
// fresher data. Failures return the last good snapshot or null — never throw.

const CLAUDE_TTL_MS = 60_000;
const CODEX_TTL_MS = 30_000;
/** Even a forced refresh (after a turn) waits this long since the last fetch. */
const FORCE_FLOOR_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_AFTER_MS = 5 * 60_000;

let getWin: () => BrowserWindow | null = () => null;

interface Cached {
  snapshot: UsageSnapshot | null;
  at: number;
  inflight: Promise<UsageSnapshot | null> | null;
  /** Epoch ms before which no request is made (429 back-off). */
  blockedUntil: number;
}

const cache: Record<UsageProvider, Cached> = {
  claude: { snapshot: null, at: 0, inflight: null, blockedUntil: 0 },
  codex: { snapshot: null, at: 0, inflight: null, blockedUntil: 0 },
};

function publish(snapshot: UsageSnapshot) {
  const win = getWin();
  if (win && !win.isDestroyed()) win.webContents.send('usage:update', snapshot);
}

// ── Claude ───────────────────────────────────────────────────────────────

function claudeToken(): string | null {
  // macOS keeps this in the Keychain instead; there the SDK's post-turn usage
  // (noteClaudeRateLimits) is the source.
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8'));
    const tok = creds?.claudeAiOauth?.accessToken;
    return typeof tok === 'string' && tok ? tok : null;
  } catch {
    return null;
  }
}

function fetchClaude(): Promise<UsageSnapshot | null> {
  const token = claudeToken();
  if (!token) return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = https.request('https://api.anthropic.com/api/oauth/usage', {
      method: 'GET',
      // The OAuth token is a bearer credential; sent as x-api-key the endpoint
      // answers 429 regardless of actual use.
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 256_000) body += c; });
      res.on('end', () => {
        if (res.statusCode === 429) {
          const ra = Number(res.headers['retry-after']);
          cache.claude.blockedUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? ra * 1000 : DEFAULT_RETRY_AFTER_MS);
          return resolve(null);
        }
        if (res.statusCode !== 200) return resolve(null);
        try {
          resolve({ provider: 'claude', limits: parseClaudeLimits(JSON.parse(body)), fetchedAt: Date.now() });
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Rate limits the SDK reported after a turn (same shape as the endpoint). */
export function noteClaudeRateLimits(raw: unknown) {
  const limits = parseClaudeLimits(raw);
  if (!limits.length) return;
  const snapshot: UsageSnapshot = { provider: 'claude', limits, fetchedAt: Date.now() };
  cache.claude.snapshot = snapshot;
  cache.claude.at = snapshot.fetchedAt;
  publish(snapshot);
}

// ── Codex ────────────────────────────────────────────────────────────────

function fetchCodex(): Promise<UsageSnapshot | null> {
  return new Promise((resolve) => {
    const env = enrichEnv();
    let done = false;
    let buf = '';
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(resolveBinary('codex', env), ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve(null);
    }
    const finish = (v: UsageSnapshot | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { proc.kill(); } catch { /* already gone */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), REQUEST_TIMEOUT_MS);
    proc.on('error', () => finish(null));
    proc.on('exit', () => finish(null));
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg?.id === 0) {
          proc.stdin?.write(JSON.stringify({ method: 'initialized' }) + '\n');
          proc.stdin?.write(JSON.stringify({ method: 'account/rateLimits/read', id: 1 }) + '\n');
        } else if (msg?.id === 1) {
          if (!msg.result) return finish(null);
          const { limits, plan } = parseCodexLimits(msg.result);
          return finish({ provider: 'codex', limits, plan, fetchedAt: Date.now() });
        }
      }
    });
    proc.stdin?.on('error', () => finish(null));
    proc.stdin?.write(JSON.stringify({
      method: 'initialize', id: 0, params: { clientInfo: { name: 'tai', version: '1.0' } },
    }) + '\n');
  });
}

// ── Shared ───────────────────────────────────────────────────────────────

export function getUsage(provider: UsageProvider, force = false): Promise<UsageSnapshot | null> {
  const c = cache[provider];
  const ttl = provider === 'claude' ? CLAUDE_TTL_MS : CODEX_TTL_MS;
  const now = Date.now();
  if (c.snapshot && now - c.at < (force ? FORCE_FLOOR_MS : ttl)) return Promise.resolve(c.snapshot);
  if (now < c.blockedUntil) return Promise.resolve(c.snapshot);
  if (c.inflight) return c.inflight;
  c.inflight = (provider === 'claude' ? fetchClaude() : fetchCodex())
    .then((s) => {
      // A failure keeps the last good snapshot; it is still the best answer.
      if (s && s.limits.length) { c.snapshot = s; c.at = s.fetchedAt; }
      return c.snapshot;
    })
    .catch(() => c.snapshot)
    .finally(() => { c.inflight = null; });
  return c.inflight;
}

export function setupUsageService(win: () => BrowserWindow | null): void {
  getWin = win;
  ipcMain.handle('usage:get', (_e, provider: unknown, force: unknown) => {
    if (provider !== 'claude' && provider !== 'codex') return null;
    return getUsage(provider, force === true);
  });
}
