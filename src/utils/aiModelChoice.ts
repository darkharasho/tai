import type { AIProvider, ClaudeModelOption } from '@/types';
import type { CodexModelCatalog } from '@/hooks/useCodexModels';

/**
 * Model and reasoning-effort choices per provider, shared by Settings and the
 * composer's model chip so both always offer — and resolve — the same thing.
 * Pure: callers pass in the config and catalogs.
 */

export interface ChoiceOption {
  value: string;
  label: string;
}

export interface ModelChoice {
  /** False for providers TAI can't pick a model for (Gemini uses its CLI default). */
  supported: boolean;
  models: ChoiceOption[];
  /** The selected option's value ('' = provider default, Codex only). */
  model: string;
  /** Short name of the model that will actually run. */
  modelLabel: string | undefined;
  efforts: ChoiceOption[];
  effort: string;
  /** Short name of the effort that will actually run. */
  effortLabel: string | undefined;
  /** Config keys the two pickers write. */
  modelKey: string;
  effortKey: string;
}

export const CLAUDE_MODEL_FALLBACK: ChoiceOption[] = [
  { value: 'default', label: 'Default' },
  { value: 'best', label: 'Best' },
  { value: 'opus', label: 'Opus 4.8' },
  { value: 'opus[1m]', label: 'Opus 4.8 (1M context)' },
  { value: 'sonnet', label: 'Sonnet 4.6' },
  { value: 'sonnet[1m]', label: 'Sonnet 4.6 (1M context)' },
  { value: 'haiku', label: 'Haiku 4.5' },
  { value: 'opusplan', label: 'Opus Plan' },
];

export const CLAUDE_EFFORT_OPTIONS: ChoiceOption[] = [
  { value: 'auto', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max (Opus only)' },
];

export function effortName(e: string): string {
  return e === 'xhigh' ? 'Extra High' : e.charAt(0).toUpperCase() + e.slice(1);
}

const UNSUPPORTED: ModelChoice = {
  supported: false, models: [], model: '', modelLabel: undefined,
  efforts: [], effort: '', effortLabel: undefined, modelKey: '', effortKey: '',
};

export function modelChoice(
  provider: AIProvider,
  config: Record<string, any>,
  claudeModels: ClaudeModelOption[],
  codex: CodexModelCatalog,
): ModelChoice {
  if (provider === 'claude') {
    const models = claudeModels.length ? claudeModels.map(m => ({ value: m.value, label: m.label })) : CLAUDE_MODEL_FALLBACK;
    const model: string = config['claude.model'] || 'sonnet';
    const effort: string = config['claude.effort'] || 'auto';
    return {
      supported: true,
      models,
      model,
      modelLabel: models.find(m => m.value === model)?.label ?? model,
      efforts: CLAUDE_EFFORT_OPTIONS,
      effort,
      // "Default" leaves the effort to Claude; on the chip "auto" says that in less room.
      effortLabel: effort === 'auto' ? 'Auto' : effortName(effort),
      modelKey: 'claude.model',
      effortKey: 'claude.effort',
    };
  }
  if (provider === 'codex') {
    // '' means "use ~/.codex/config.toml". A saved model or effort the catalog
    // no longer offers reads as that default (it's what gets sent).
    const saved: string = config['codex.model'] || '';
    const model = codex.models.some(m => m.value === saved) ? saved : '';
    const active = codex.models.find(m => m.value === (model || codex.configModel));
    const defaultLabel = codex.configModel
      ? codex.models.find(m => m.value === codex.configModel)?.label ?? codex.configModel
      : undefined;
    const effortList = active?.efforts ?? ['low', 'medium', 'high'];
    const savedEffort: string = config['codex.effort'] || '';
    const effort = effortList.includes(savedEffort) ? savedEffort : '';
    const resolvedEffort = effort || active?.defaultEffort;
    return {
      supported: true,
      models: [
        { value: '', label: defaultLabel ? `Default (${defaultLabel})` : 'Default' },
        ...codex.models.map(m => ({ value: m.value, label: m.label })),
      ],
      model,
      modelLabel: active?.label ?? (model || codex.configModel || undefined),
      efforts: [
        { value: '', label: active?.defaultEffort ? `Default (${effortName(active.defaultEffort)})` : 'Default' },
        ...effortList.map(e => ({ value: e, label: effortName(e) })),
      ],
      effort,
      effortLabel: resolvedEffort ? effortName(resolvedEffort) : undefined,
      modelKey: 'codex.model',
      effortKey: 'codex.effort',
    };
  }
  return UNSUPPORTED;
}
