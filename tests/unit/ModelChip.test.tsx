// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import '@testing-library/jest-dom';
import { render, fireEvent } from '@testing-library/react';
import { ModelChip } from '../../src/components/ModelChip';
import { modelChoice } from '../../src/utils/aiModelChoice';

const choice = modelChoice('claude', { 'claude.model': 'sonnet', 'claude.effort': 'high' }, [], { models: [], configModel: null });

describe('ModelChip', () => {
  it('shows the model and the effort side by side', () => {
    const { container } = render(<ModelChip choice={choice} onChange={() => {}} />);
    const chip = container.querySelector('[data-model-chip]')!;
    expect(chip).toHaveTextContent('Sonnet 4.6');
    expect(chip.querySelector('[data-effort]')).toHaveTextContent('High');
  });

  it('switches model and effort from its menu', () => {
    const calls: [string, string][] = [];
    let done = 0;
    const { container, getByText } = render(
      <ModelChip choice={choice} onChange={(k, v) => calls.push([k, v])} onDone={() => done++} />,
    );
    fireEvent.click(container.querySelector('[data-model-chip]')!);
    fireEvent.click(getByText('Haiku 4.5'));
    expect(calls).toEqual([['claude.model', 'haiku']]);
    expect(container.querySelector('[role="menu"]')).toBeNull();

    fireEvent.click(container.querySelector('[data-model-chip]')!);
    const effort = container.querySelector('[data-section="effort"]')!;
    fireEvent.click([...effort.querySelectorAll('button')].find(b => b.textContent === 'Low')!);
    expect(calls[1]).toEqual(['claude.effort', 'low']);
    expect(done).toBe(2);
  });

  it('marks the current picks', () => {
    const { container } = render(<ModelChip choice={choice} onChange={() => {}} />);
    fireEvent.click(container.querySelector('[data-model-chip]')!);
    const checked = [...container.querySelectorAll('[aria-checked="true"]')].map(b => b.textContent);
    expect(checked).toEqual(['Sonnet 4.6', 'High']);
  });

  it('closes on Escape', () => {
    const { container } = render(<ModelChip choice={choice} onChange={() => {}} />);
    fireEvent.click(container.querySelector('[data-model-chip]')!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('renders nothing for a provider without a model choice', () => {
    const gem = modelChoice('gemini', {}, [], { models: [], configModel: null });
    const { container } = render(<ModelChip choice={gem} onChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});
