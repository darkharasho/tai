// Plan usage limits, normalised across providers. Pure and shared: the main
// process parses provider payloads with it, the composer's usage pill renders
// from it. Mirrors SAI's composerTelemetry so both apps read the same.

export type UsageProvider = 'claude' | 'codex';

export interface UsageLimit {
  id: string;
  label: string;
  /** Session-length windows (e.g. 5 hours) vs weekly ones. */
  group: 'session' | 'weekly';
  /** 0–100, or null when the provider reports the window without a figure. */
  usedPercent: number | null;
  /** Epoch ms. */
  resetsAt: number | null;
}

export interface UsageSnapshot {
  provider: UsageProvider;
  limits: UsageLimit[];
  /** Plan name when the provider reports one ('plus', 'max', …). */
  plan?: string | null;
  /** Epoch ms of the fetch. */
  fetchedAt: number;
}

export interface ContextUsage {
  used: number;
  total: number;
}

// Claude's usage endpoint and the SDK's rate_limits share one shape: one
// object per window key. Unknown keys (and the many promo placeholders the
// endpoint returns as null) are ignored.
const CLAUDE_WINDOWS: { key: string; label: string; group: UsageLimit['group'] }[] = [
  { key: 'five_hour', label: 'Current session', group: 'session' },
  { key: 'seven_day', label: 'All models', group: 'weekly' },
  { key: 'seven_day_opus', label: 'Opus only', group: 'weekly' },
  { key: 'seven_day_sonnet', label: 'Sonnet only', group: 'weekly' },
];

function pct(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
}

function isoMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

export function parseClaudeLimits(raw: unknown): UsageLimit[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: UsageLimit[] = [];
  for (const w of CLAUDE_WINDOWS) {
    const entry = (raw as Record<string, any>)[w.key];
    if (!entry || typeof entry !== 'object') continue;
    const usedPercent = pct(entry.utilization);
    if (usedPercent === null) continue;
    out.push({ id: w.key, label: w.label, group: w.group, usedPercent, resetsAt: isoMs(entry.resets_at) });
  }
  return out;
}

function windowLabel(mins: unknown, fallback: string): string {
  if (typeof mins !== 'number' || mins <= 0) return fallback;
  if (mins % 10080 === 0) return mins === 10080 ? 'Weekly' : `${mins / 10080}-week`;
  if (mins % 1440 === 0) return `${mins / 1440}-day`;
  if (mins % 60 === 0) return `${mins / 60}-hour`;
  return `${mins}-minute`;
}

/** `account/rateLimits/read` result from `codex app-server`. */
export function parseCodexLimits(result: unknown): { limits: UsageLimit[]; plan: string | null } {
  if (!result || typeof result !== 'object') return { limits: [], plan: null };
  const r = result as Record<string, any>;
  const rl = r.rateLimitsByLimitId?.codex ?? r.rateLimits;
  if (!rl || typeof rl !== 'object') return { limits: [], plan: null };
  const limits: UsageLimit[] = [];
  const add = (w: any, id: string, fallback: string) => {
    if (!w || typeof w !== 'object') return;
    const usedPercent = pct(w.usedPercent);
    if (usedPercent === null) return;
    const mins = w.windowDurationMins;
    limits.push({
      id,
      label: windowLabel(mins, fallback),
      group: typeof mins === 'number' && mins >= 1440 ? 'weekly' : 'session',
      usedPercent,
      resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null,
    });
  };
  add(rl.primary, 'primary', 'Current session');
  add(rl.secondary, 'secondary', 'Weekly');
  return { limits, plan: typeof rl.planType === 'string' ? rl.planType : null };
}

/** The most-used window: what the pill shows inline. */
export function highestLimit(limits: UsageLimit[]): UsageLimit | null {
  let best: UsageLimit | null = null;
  for (const l of limits) {
    if (l.usedPercent === null) continue;
    if (!best || l.usedPercent > (best.usedPercent ?? -1)) best = l;
  }
  return best;
}

export type UsageTone = 'ok' | 'warn' | 'high';

export function usageTone(percent: number): UsageTone {
  return percent > 80 ? 'high' : percent > 50 ? 'warn' : 'ok';
}

/** "Resets in 2 hr 13 min" — for session windows. */
export function formatResetIn(resetsAt: number | null, now: number): string | null {
  if (resetsAt === null) return null;
  const mins = Math.max(0, Math.round((resetsAt - now) / 60000));
  if (mins < 1) return 'Resets now';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `Resets in ${d} day${d === 1 ? '' : 's'} ${h % 24} hr`;
  }
  return h > 0 ? `Resets in ${h} hr ${m} min` : `Resets in ${m} min`;
}

/** "Resets Fri 4:00 PM" — for weekly windows. */
export function formatResetAt(resetsAt: number | null, locale?: string): string | null {
  if (resetsAt === null) return null;
  const d = new Date(resetsAt);
  const day = d.toLocaleDateString(locale, { weekday: 'short' });
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  return `Resets ${day} ${time}`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}
