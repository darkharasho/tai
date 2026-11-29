import { useState } from 'react';
import { Gauge } from 'lucide-react';
import {
  formatResetAt, formatResetIn, formatTokens, highestLimit, usageTone,
  type ContextUsage, type UsageLimit, type UsageSnapshot,
} from '@/utils/usageLimits';
import styles from './UsagePill.module.css';

interface UsagePillProps {
  snapshot: UsageSnapshot | null;
  context?: ContextUsage | null;
  /** For tests: the clock the reset countdowns read. */
  now?: number;
}

/**
 * The composer's usage readout, after SAI's: the most-used plan window inline
 * ("35%"), and on hover or focus a card with every window's bar, when it
 * resets, and how full this tab's context is.
 */
export function UsagePill({ snapshot, context, now }: UsagePillProps) {
  const [open, setOpen] = useState(false);
  const limits = snapshot?.limits ?? [];
  const ctxPct = context && context.total > 0 ? Math.min(100, (context.used / context.total) * 100) : null;
  if (!limits.length && ctxPct === null) return null;

  const top = highestLimit(limits);
  const inlinePct = top?.usedPercent ?? ctxPct ?? 0;
  const inline = top ? `${Math.round(inlinePct)}%` : `ctx ${Math.round(inlinePct)}%`;
  const tone = usageTone(inlinePct);
  const session = limits.filter(l => l.group === 'session');
  const weekly = limits.filter(l => l.group === 'weekly');
  const t = now ?? Date.now();

  return (
    <div
      className={styles.wrap}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <button
        type="button"
        className={`${styles.pill} ${styles[`tone_${tone}`]}`}
        aria-label={top ? `${top.label}: ${Math.round(inlinePct)}% used` : `Context ${Math.round(inlinePct)}% full`}
        data-usage-pill
      >
        <Gauge size={11} />
        <span>{inline}</span>
      </button>
      {open && (
        <div className={styles.card} role="tooltip" data-usage-card>
          {session.length > 0 && (
            <Section title={snapshot?.plan ? `Plan limits · ${snapshot.plan}` : 'Plan limits'}>
              {session.map(l => <LimitBar key={l.id} limit={l} sub={formatResetIn(l.resetsAt, t)} />)}
            </Section>
          )}
          {weekly.length > 0 && (
            <Section title="Weekly limits">
              {weekly.map(l => <LimitBar key={l.id} limit={l} sub={formatResetAt(l.resetsAt)} />)}
            </Section>
          )}
          {ctxPct !== null && context && (
            <Section title="Context">
              <Bar label="This tab" sub={`${formatTokens(context.used)} / ${formatTokens(context.total)} tokens`} pct={ctxPct} />
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={styles.section}>
      <div className={styles.heading}>{title}</div>
      {children}
    </div>
  );
}

function LimitBar({ limit, sub }: { limit: UsageLimit; sub: string | null }) {
  return <Bar label={limit.label} sub={sub} pct={limit.usedPercent} />;
}

function Bar({ label, sub, pct }: { label: string; sub: string | null; pct: number | null }) {
  const tone = pct === null ? 'ok' : usageTone(pct);
  return (
    <div className={styles.barRow}>
      <div className={styles.barLabel}>
        <span>{label}</span>
        {sub && <span className={styles.barSub}>{sub}</span>}
      </div>
      <div className={styles.track}>
        {pct !== null && <div className={`${styles.fill} ${styles[`fill_${tone}`]}`} style={{ width: `${pct}%` }} />}
      </div>
      <span className={styles.barPct}>{pct === null ? '—' : `${Math.round(pct)}%`}</span>
    </div>
  );
}
