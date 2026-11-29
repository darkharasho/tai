// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import '@testing-library/jest-dom';
import { render, fireEvent } from '@testing-library/react';
import { UsagePill } from '../../src/components/UsagePill';
import type { UsageSnapshot } from '../../src/utils/usageLimits';

const now = Date.parse('2026-11-29T20:00:00Z');
const snapshot: UsageSnapshot = {
  provider: 'codex',
  plan: 'plus',
  fetchedAt: now,
  limits: [
    { id: 'primary', label: '5-hour', group: 'session', usedPercent: 12, resetsAt: now + 90 * 60_000 },
    { id: 'secondary', label: 'Weekly', group: 'weekly', usedPercent: 64, resetsAt: now + 3 * 86400_000 },
  ],
};

describe('UsagePill', () => {
  it('shows the most-used window inline, toned by how close it is', () => {
    const { container } = render(<UsagePill snapshot={snapshot} now={now} />);
    const pill = container.querySelector('[data-usage-pill]')!;
    expect(pill).toHaveTextContent('64%');
    expect(pill.className).toMatch(/tone_warn/);
  });

  it('opens a card with every window and the context on hover', () => {
    const { container, getByText } = render(
      <UsagePill snapshot={snapshot} context={{ used: 41_000, total: 200_000 }} now={now} />,
    );
    expect(container.querySelector('[data-usage-card]')).toBeNull();
    fireEvent.mouseEnter(container.firstChild as Element);
    expect(getByText('Plan limits · plus')).toBeInTheDocument();
    expect(getByText('Resets in 1 hr 30 min')).toBeInTheDocument();
    expect(getByText('Weekly limits')).toBeInTheDocument();
    expect(getByText('41k / 200k tokens')).toBeInTheDocument();
  });

  it('falls back to context fill when the plan reports nothing', () => {
    const { container } = render(<UsagePill snapshot={null} context={{ used: 50_000, total: 200_000 }} />);
    expect(container.querySelector('[data-usage-pill]')).toHaveTextContent('ctx 25%');
  });

  it('renders nothing with no data at all', () => {
    const { container } = render(<UsagePill snapshot={null} />);
    expect(container.firstChild).toBeNull();
  });
});
