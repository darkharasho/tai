import { describe, it, expect } from 'vitest';
import { modelChoice, CLAUDE_MODEL_FALLBACK } from '@/utils/aiModelChoice';

const noCodex = { models: [], configModel: null };
const codex = {
  configModel: 'gpt-5.5',
  models: [
    { value: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
    { value: 'gpt-5.5-mini', label: 'GPT-5.5 Mini', efforts: ['low', 'medium'], defaultEffort: 'low' },
  ],
};

describe('modelChoice: claude', () => {
  it('labels the saved model from the account list and shows effort', () => {
    const c = modelChoice('claude', { 'claude.model': 'opus', 'claude.effort': 'high' },
      [{ value: 'opus', label: 'Opus 4.8' }, { value: 'sonnet', label: 'Sonnet 4.6' }], noCodex);
    expect(c.modelLabel).toBe('Opus 4.8');
    expect(c.effortLabel).toBe('High');
    expect(c.models.map(m => m.value)).toEqual(['opus', 'sonnet']);
    expect([c.modelKey, c.effortKey]).toEqual(['claude.model', 'claude.effort']);
  });

  it('defaults to sonnet / auto and falls back to the built-in list', () => {
    const c = modelChoice('claude', {}, [], noCodex);
    expect(c.model).toBe('sonnet');
    expect(c.modelLabel).toBe('Sonnet 4.6');
    expect(c.effort).toBe('auto');
    expect(c.effortLabel).toBe('Auto');
    expect(c.models).toBe(CLAUDE_MODEL_FALLBACK);
  });
});

describe('modelChoice: codex', () => {
  it('resolves "Default" to the config.toml model and its default effort', () => {
    const c = modelChoice('codex', {}, [], codex);
    expect(c.model).toBe('');
    expect(c.modelLabel).toBe('GPT-5.5');
    expect(c.effortLabel).toBe('Medium');
    expect(c.models[0]).toEqual({ value: '', label: 'Default (GPT-5.5)' });
    expect(c.efforts.map(e => e.label)).toEqual(['Default (Medium)', 'Low', 'Medium', 'High', 'Extra High']);
  });

  it('uses a saved model and effort the catalog still offers', () => {
    const c = modelChoice('codex', { 'codex.model': 'gpt-5.5-mini', 'codex.effort': 'medium' }, [], codex);
    expect(c.modelLabel).toBe('GPT-5.5 Mini');
    expect(c.effortLabel).toBe('Medium');
  });

  it('drops an effort the chosen model does not support back to its default', () => {
    const c = modelChoice('codex', { 'codex.model': 'gpt-5.5-mini', 'codex.effort': 'xhigh' }, [], codex);
    expect(c.effort).toBe('');
    expect(c.effortLabel).toBe('Low');
  });

  it('treats a model that left the catalog as Default', () => {
    expect(modelChoice('codex', { 'codex.model': 'gone' }, [], codex).model).toBe('');
  });
});

describe('modelChoice: gemini', () => {
  it('is unsupported (Gemini uses its CLI default)', () => {
    expect(modelChoice('gemini', {}, [], noCodex).supported).toBe(false);
  });
});
