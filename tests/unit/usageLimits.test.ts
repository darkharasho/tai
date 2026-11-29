import { describe, it, expect } from 'vitest';
import {
  parseClaudeLimits, parseCodexLimits, highestLimit, usageTone,
  formatResetIn, formatTokens,
} from '@/utils/usageLimits';

describe('parseClaudeLimits', () => {
  // Shape captured from /api/oauth/usage on 2026-11-29 (promo keys trimmed).
  const raw = {
    five_hour: null,
    seven_day: { utilization: 35.0, resets_at: '2026-12-05T00:00:00.282584+00:00', limit_dollars: null },
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 12, resets_at: '2026-12-05T00:00:00Z' },
    iguana_necktie: null,
  };

  it('keeps reported windows, labelled and grouped, and skips nulls', () => {
    const l = parseClaudeLimits(raw);
    expect(l.map(x => [x.id, x.label, x.group, x.usedPercent])).toEqual([
      ['seven_day', 'All models', 'weekly', 35],
      ['seven_day_sonnet', 'Sonnet only', 'weekly', 12],
    ]);
    expect(l[0].resetsAt).toBe(Date.parse('2026-12-05T00:00:00.282584+00:00'));
  });

  it('reads the five-hour window as the session', () => {
    const l = parseClaudeLimits({ five_hour: { utilization: 80, resets_at: null } });
    expect(l).toEqual([{ id: 'five_hour', label: 'Current session', group: 'session', usedPercent: 80, resetsAt: null }]);
  });

  it('tolerates junk', () => {
    expect(parseClaudeLimits(null)).toEqual([]);
    expect(parseClaudeLimits({ seven_day: { utilization: 'x' } })).toEqual([]);
  });
});

describe('parseCodexLimits', () => {
  // `account/rateLimits/read` from codex-cli 0.172.0 on 2026-11-29 (trimmed).
  const result = {
    rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1 } },
    rateLimitsByLimitId: {
      codex: {
        primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: 1796009554 },
        secondary: { usedPercent: 22, windowDurationMins: 10080, resetsAt: 1796002435 },
        planType: 'plus',
      },
    },
  };

  it('prefers the codex limit and names windows from their length', () => {
    const { limits, plan } = parseCodexLimits(result);
    expect(plan).toBe('plus');
    expect(limits).toEqual([
      { id: 'primary', label: '5-hour', group: 'session', usedPercent: 4, resetsAt: 1796009554000 },
      { id: 'secondary', label: 'Weekly', group: 'weekly', usedPercent: 22, resetsAt: 1796002435000 },
    ]);
  });

  it('falls back to rateLimits and survives junk', () => {
    expect(parseCodexLimits({ rateLimits: result.rateLimits }).limits[0].usedPercent).toBe(1);
    expect(parseCodexLimits(undefined)).toEqual({ limits: [], plan: null });
  });
});

describe('view helpers', () => {
  it('picks the most-used window', () => {
    const { limits } = parseCodexLimits({ rateLimits: {
      primary: { usedPercent: 4, windowDurationMins: 300 }, secondary: { usedPercent: 22, windowDurationMins: 10080 },
    } });
    expect(highestLimit(limits)?.id).toBe('secondary');
    expect(highestLimit([])).toBeNull();
  });

  it('colours only past the thresholds', () => {
    expect([usageTone(50), usageTone(51), usageTone(81)]).toEqual(['ok', 'warn', 'high']);
  });

  it('counts down to a reset', () => {
    const now = 1_000_000_000_000;
    expect(formatResetIn(now + (2 * 60 + 13) * 60_000, now)).toBe('Resets in 2 hr 13 min');
    expect(formatResetIn(now + 9 * 60_000, now)).toBe('Resets in 9 min');
    expect(formatResetIn(now + 50 * 3600_000, now)).toBe('Resets in 2 days 2 hr');
    expect(formatResetIn(now - 1, now)).toBe('Resets now');
    expect(formatResetIn(null, now)).toBeNull();
  });

  it('shortens token counts', () => {
    expect([formatTokens(950), formatTokens(41_200), formatTokens(200_000), formatTokens(1_000_000)])
      .toEqual(['950', '41k', '200k', '1M']);
  });
});
