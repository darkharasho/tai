import { useState, useRef, useEffect, useImperativeHandle, forwardRef, useMemo } from 'react';
import { predictCommandIndexed } from '@/hooks/useGhostText';
import type { CommandIndex } from '@/utils/commandIndex';
import { predictNextCommand, type NextCommandCtx } from '@/utils/nextCommand';
import { classifyInput, FLIP_THRESHOLD, type ClassificationResult, type InputType } from '@/utils/commandDetector';
import { loadLearnedVerdicts, recordCorrection } from '@/utils/classifierMemory';
import { stripForceShellPrefix, shouldShowAutoBadge } from '@/utils/inputModeUx';
import { describeProvenance, formatBranchChip, describeBranch, type PredictionSource } from '@/utils/composerStatus';
import { buildNextCommandPrompt, extractCommand } from '@/utils/aiNextCommand';
import { ModelChip } from './ModelChip';
import { UsagePill } from './UsagePill';
import type { ContextUsage, UsageSnapshot } from '@/utils/usageLimits';
import type { ModelChoice } from '@/utils/aiModelChoice';
import styles from './TerminalInput.module.css';
import { ShieldCheck, ShieldOff, Folder, Sparkles, TerminalSquare, GitBranch } from 'lucide-react';
import type { AIProvider, TrustLevel } from '@/types';
import type { PillView, RemoteAiMode } from '@/utils/remoteAiSession';
import { tokenize, resolveCompletion, type CompletionItem } from '@/completions/resolveCompletion';
import { getSpec } from '@/completions/registry';

export function getSpecCompletions(line: string): CompletionItem[] | null {
  const { tokens, lastToken } = tokenize(line);
  if (tokens.length === 0) return null;
  const spec = getSpec(tokens[0]);
  if (!spec) return null;
  const items = resolveCompletion(spec, tokens, lastToken).items;
  return items.length > 0 ? items : null;
}

const PERM_LABELS: Record<AIProvider, Record<TrustLevel, string>> = {
  claude: { 'ask': 'Default', 'approve-edits': 'Auto Edits', 'bypass': 'Bypass' },
  codex: { 'ask': 'Auto', 'approve-edits': 'Read-only', 'bypass': 'Full Access' },
  gemini: { 'ask': 'Default', 'approve-edits': 'Auto Edit', 'bypass': 'Yolo' },
};

const GHOST_MIN_PREFIX = 2;

export function zeroStateSuggestion(value: string, mode: string, ctx: NextCommandCtx): string | null {
  if (value.length > 0 || mode !== 'shell' || !ctx.lastCommand) return null;
  return predictNextCommand(ctx);
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

export interface TerminalInputHandle {
  paste: (text: string) => void;
  focus: () => void;
  blur: () => void;
  /** Imperatively set the composer value and focus it.
   *  Bypasses the initialValue→useEffect path, so repeated identical
   *  picks always update the composer regardless of React batching. */
  insertValue: (v: string) => void;
}

function stripPromptGlyphs(text: string): string {
  return text
    .replace(/[\uE0A0-\uE0D4\uE200-\uE2A9\uE5FA-\uE6B5\uE700-\uE7C5\uF000-\uFD46\uDB80-\uDBFF][\uDC00-\uDFFF]?/g, '')
    .replace(/[^\x20-\x7E\u00A0-\u00FF\u0100-\u024F\u2000-\u206F\u276F]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function extractPromptParts(promptText: string): { user: string; path: string } {
  const cleaned = stripPromptGlyphs(promptText);
  const userHostMatch = cleaned.match(/(\w[\w.-]*)@(\w[\w.-]*)/);
  if (userHostMatch) {
    const userHost = `${userHostMatch[1]}@${userHostMatch[2]}`;
    const afterHost = cleaned.slice(cleaned.indexOf(userHostMatch[0]) + userHostMatch[0].length);
    const pathMatch = afterHost.match(/\s*(~[^\s$#%]*|\/[^\s$#%]*)/);
    return { user: userHost, path: pathMatch ? pathMatch[1] : '' };
  }
  const match = cleaned.match(/(~[^\s$#%]*|\/[^\s$#%]*)/);
  if (match) {
    const before = cleaned.slice(0, cleaned.indexOf(match[0])).replace(/[\$#%>@:\s]+$/, '').trim();
    return { user: before, path: match[1] };
  }
  const clean = cleaned.replace(/[\$#%>\s]+$/, '').trim();
  return { user: clean, path: '' };
}

type InputMode = 'shell' | 'ai';

interface TerminalInputProps {
  onSubmit: (value: string) => void;
  mode: InputMode;
  onModeChange: (mode: InputMode) => void;
  disabled?: boolean;
  cwd: string;
  /** Lets completion resolve the shell's live cwd instead of trusting `cwd`,
   *  which is empty until the session's first command finalizes. */
  ptyId?: number;
  commandIndex: CommandIndex;
  promptInfo?: { text: string; isRemote: boolean; sshTarget?: string } | null;
  shellIntegrated?: boolean;
  history?: string[];
  onClear?: () => void;
  initialValue?: string;
  remoteAiView?: PillView;
  onEnableRemoteAi?: () => void;
  onSetRemoteAiMode?: (mode: RemoteAiMode) => void;
  onDismissRemoteAi?: () => void;
  aiProvider?: AIProvider;
  trustLevel?: TrustLevel;
  onTrustLevelChange?: (level: TrustLevel) => void;
  lastCommand?: string;
  lastExitCode?: number;
  aiNextCommandRefine?: boolean;
  /** Model + effort for the chip at the right of the chip row. AI mode only. */
  modelChoice?: ModelChoice;
  /** Writes a model/effort setting picked from the chip. */
  onModelChoiceChange?: (key: string, value: string) => void;
  /** Plan usage for the usage pill. AI mode only. */
  usage?: UsageSnapshot | null;
  /** This tab's context-window fill. */
  contextUsage?: ContextUsage | null;
  /** Called with a prompt string and abort signal when AI next-command refine is enabled and a zero-state
   *  suggestion is showing. The caller should resolve with the raw AI text response (or reject/throw to
   *  cancel silently). The signal fires when the effect is torn down or conditions no longer hold. */
  onRequestAiSuggestion?: (prompt: string, signal: AbortSignal) => Promise<string>;
}

interface RemoteAiPillProps {
  view: PillView;
  onEnable: () => void;
  onSetMode: (mode: RemoteAiMode) => void;
  onDismiss: () => void;
}

export function RemoteAiPill({ view, onEnable, onSetMode, onDismiss }: RemoteAiPillProps) {
  if (view.kind === 'hidden') return null;
  if (view.kind === 'offer') {
    return (
      <span className={styles.raiOffer}>
        <span className={styles.raiSpark} aria-hidden="true">✦</span> AI · {view.target}
        <button className={styles.raiAction} onClick={(e) => { e.stopPropagation(); onEnable(); }}>enable</button>
        <button className={styles.raiX} title="Dismiss" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); onDismiss(); }}><span aria-hidden="true">✕</span></button>
      </span>
    );
  }
  if (view.kind === 'installing') {
    return <span role="status" className={styles.raiActive}><span aria-hidden="true">⟳</span> installing on {view.target}…</span>;
  }
  return (
    <span className={styles.raiActive} title={view.error ?? undefined}>
      <span className={styles.raiSeg}>
        <button
          className={`${styles.raiSegBtn} ${view.mode === 'watch' ? styles.raiWatchOn : ''}`}
          onClick={(e) => { e.stopPropagation(); onSetMode('watch'); }}
        ><span aria-hidden="true">👁</span> watch</button>
        <button
          className={`${styles.raiSegBtn} ${view.mode === 'run' ? styles.raiRunOn : ''}`}
          onClick={(e) => { e.stopPropagation(); onSetMode('run'); }}
        ><span aria-hidden="true">▸</span> run</button>
      </span>
      {view.error && <span className={styles.raiErr} title={view.error}>!</span>}
    </span>
  );
}

export const TerminalInput = forwardRef<TerminalInputHandle, TerminalInputProps>(function TerminalInput({ onSubmit, mode, onModeChange, disabled, cwd, ptyId, commandIndex, promptInfo, shellIntegrated, history = [], onClear, initialValue, remoteAiView, onEnableRemoteAi, onSetRemoteAiMode, onDismissRemoteAi, aiProvider, trustLevel, onTrustLevelChange, lastCommand, lastExitCode, aiNextCommandRefine, onRequestAiSuggestion, modelChoice, onModelChoiceChange, usage, contextUsage }, ref) {
  const [value, setValue] = useState(initialValue || '');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const historyIndexRef = useRef(-1);
  const savedInputRef = useRef('');
  const [manualOverride, setManualOverride] = useState(false);
  // What the user has taught the classifier. Loaded once per mount via lazy
  // ref init (a bare `useRef(loadLearnedVerdicts(...))` would re-evaluate the
  // initializer, and its synchronous getItem + JSON.parse + Map build, on
  // EVERY render — this is a controlled textarea that re-renders per
  // keystroke). A correction made in this composer is applied on the next
  // keystroke via the ref below rather than by re-reading storage.
  const learnedRef = useRef<ReadonlyMap<string, InputType> | null>(null);
  if (learnedRef.current === null) learnedRef.current = loadLearnedVerdicts(localStorage);
  // Local PATH binaries. Left null on a remote prompt — over ssh these names
  // describe the wrong machine — which disables the rung by omission.
  const [pathBinaries, setPathBinaries] = useState<ReadonlySet<string> | null>(null);
  const [gitStatus, setGitStatus] = useState<{ branch: string | null; dirty: number } | null>(null);
  // The decision the last keystroke produced, so a Shift-Tab knows which rung
  // it is correcting. `recordCorrection` discards corrections against rungs
  // that sit above `learned` in the cascade.
  const lastDecisionRef = useRef<{ input: string; result: ClassificationResult } | null>(null);
  const [tabCompletions, setTabCompletions] = useState<CompletionItem[]>([]);
  const [tabIndex, setTabIndex] = useState(-1);
  const tabPrefixRef = useRef('');
  const [aiRefinedSuggestion, setAiRefinedSuggestion] = useState<string | null>(null);
  const aiRefineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiRefineAbortRef = useRef<AbortController | null>(null);

  // The suggestion carries where it came from, so the hint row can attribute it.
  // An unattributed guess is indistinguishable from the app inventing a command.
  const predicted = useMemo<{ text: string; source: PredictionSource } | null>(
    () => {
      if (mode !== 'shell') return null;
      if (value.length === 0) {
        // Zero-state: prefer AI refined suggestion when available, else heuristic.
        if (!lastCommand) return null;
        if (aiRefinedSuggestion) return { text: aiRefinedSuggestion, source: 'ai' };
        const next = zeroStateSuggestion(value, mode, { lastCommand, lastExitCode, index: commandIndex });
        return next ? { text: next, source: 'next' } : null;
      }
      // Prefix ghost text (P1): require at least GHOST_MIN_PREFIX chars and no newlines.
      if (value.length >= GHOST_MIN_PREFIX && !value.includes('\n')) {
        const hit = predictCommandIndexed(value, commandIndex, Date.now(), cwd);
        return hit ? { text: hit, source: 'history' } : null;
      }
      return null;
    },
    [mode, value, commandIndex, cwd, lastCommand, lastExitCode, aiRefinedSuggestion],
  );
  const prediction = predicted?.text ?? null;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useImperativeHandle(ref, () => ({
    paste: (text: string) => {
      setValue(prev => prev + text);
      inputRef.current?.focus();
    },
    focus: () => {
      inputRef.current?.focus();
    },
    blur: () => {
      inputRef.current?.blur();
    },
    insertValue: (v: string) => {
      setValue(v);
      inputRef.current?.focus();
    },
  }));

  useEffect(() => {
    if (initialValue !== undefined) setValue(initialValue);
  }, [initialValue]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    void window.tai?.shell.pathBinaries().then(names => {
      if (!cancelled) setPathBinaries(new Set(names));
    }).catch(() => { /* the rung simply stays disabled */ });
    return () => { cancelled = true; };
  }, []);

  // Branch + dirty count. Re-read after every command, because a command is
  // the thing most likely to have changed the tree. `lastCommand`/`lastExitCode`
  // both move on completion; main dedupes the resulting burst behind a short
  // TTL. A commit made in some other window shows up on the next command,
  // which is the first moment it could matter here anyway.
  useEffect(() => {
    if (promptInfo?.isRemote) {
      // The cwd belongs to the remote host; a local git call would describe
      // the wrong repository.
      setGitStatus(null);
      return;
    }
    let cancelled = false;
    void window.tai?.git?.status(cwd).then(st => {
      if (!cancelled) setGitStatus(st);
    }).catch(() => { /* chip stays hidden */ });
    return () => { cancelled = true; };
  }, [cwd, lastCommand, lastExitCode, promptInfo?.isRemote]);

  // Debounced AI refine: only fires when the flag is on, composer is empty (zero-state),
  // a heuristic suggestion exists, and a callback is provided. Cancels on any keystroke /
  // non-empty value. Flag off → never calls AI.
  useEffect(() => {
    // Clear any pending refined suggestion whenever value changes.
    if (value.length > 0) {
      setAiRefinedSuggestion(null);
    }

    if (
      !aiNextCommandRefine ||
      !onRequestAiSuggestion ||
      value.length > 0 ||
      mode !== 'shell' ||
      !lastCommand
    ) {
      // Cancel any in-flight debounce / request when conditions no longer hold.
      if (aiRefineTimerRef.current !== null) {
        clearTimeout(aiRefineTimerRef.current);
        aiRefineTimerRef.current = null;
      }
      if (aiRefineAbortRef.current) {
        aiRefineAbortRef.current.abort();
        aiRefineAbortRef.current = null;
      }
      return;
    }

    // Conditions met: debounce the AI call by 400 ms.
    if (aiRefineTimerRef.current !== null) clearTimeout(aiRefineTimerRef.current);
    aiRefineTimerRef.current = setTimeout(() => {
      aiRefineTimerRef.current = null;
      const abortController = new AbortController();
      aiRefineAbortRef.current = abortController;

      const prompt = buildNextCommandPrompt({
        lastCommand,
        recentCommands: history,
        cwd,
      });

      onRequestAiSuggestion(prompt, abortController.signal)
        .then((aiText) => {
          if (abortController.signal.aborted) return;
          const cmd = extractCommand(aiText);
          // Only replace if the composer is still empty.
          if (cmd) setAiRefinedSuggestion(cmd);
        })
        .catch(() => {
          // Silently discard errors (cancelled or provider error).
        })
        .finally(() => {
          if (aiRefineAbortRef.current === abortController) aiRefineAbortRef.current = null;
        });
    }, 400);

    return () => {
      if (aiRefineTimerRef.current !== null) {
        clearTimeout(aiRefineTimerRef.current);
        aiRefineTimerRef.current = null;
      }
      aiRefineAbortRef.current?.abort();
      aiRefineAbortRef.current = null;
    };
  }, [aiNextCommandRefine, onRequestAiSuggestion, value, mode, lastCommand, history, cwd]);

  /** Switch modes and teach the classifier from it. Shared by Shift+Tab and
   *  the segmented control — clicking the toggle is the same correction as
   *  pressing the key, so it must learn the same way. */
  const switchMode = (corrected: InputMode) => {
    if (corrected === mode) return;
    const last = lastDecisionRef.current;
    // Three clauses, each load-bearing:
    //   !manualOverride  — teach only on the FIRST toggle for this input.
    //                      After it is set the classifier stops running, so
    //                      the retained decision is stale and repeated
    //                      presses would pump the counts on one input.
    //   last.input === … — the retained decision must describe what is in
    //                      the field right now, not an earlier keystroke.
    //   type !== corrected — only record when the classifier actually held
    //                      the opposing opinion; agreeing is not a correction.
    if (!manualOverride && last && last.input === value.trim() && last.result.type !== corrected) {
      recordCorrection(last.input, corrected, last.result.source, localStorage);
      learnedRef.current = loadLearnedVerdicts(localStorage);
    }
    setManualOverride(true);
    onModeChange(corrected);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      switchMode(mode === 'shell' ? 'ai' : 'shell');
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && mode === 'shell') {
      e.preventDefault();
      // Tab means completion, the way it does in a shell — never ghost text.
      // Ghost text is a whole remembered line, so accepting it on Tab wrote
      // paths from wherever that line was first run into a directory that has
      // no such entry. It is accepted with → (and Ctrl+E) instead.
      const text = value;
      if (!text) {
        // Zero-state: nothing to complete, so the suggestion is all there is.
        if (prediction) {
          setValue(prediction);
          setTabCompletions([]);
          setTabIndex(-1);
          tabPrefixRef.current = '';
        }
        return;
      }

      if (tabCompletions.length > 1 && tabPrefixRef.current) {
        const next = (tabIndex + 1) % tabCompletions.length;
        setTabIndex(next);
        setValue(tabPrefixRef.current + tabCompletions[next].value);
        return;
      }

      // Resolver-first: try spec completions before calling compgen.
      const specItems = getSpecCompletions(text);
      if (specItems !== null) {
        const { lastToken } = tokenize(text);
        const prefix = text.slice(0, text.length - lastToken.length);
        if (specItems.length === 1) {
          setValue(prefix + specItems[0].value + ' ');
          setTabCompletions([]);
          setTabIndex(-1);
          tabPrefixRef.current = '';
        } else {
          setTabCompletions(specItems);
          setTabIndex(0);
          tabPrefixRef.current = prefix;
          setValue(prefix + specItems[0].value);
        }
        return;
      }

      window.tai?.pty?.tabComplete(text, cwd, ptyId).then((completions: string[]) => {
        // Nothing to complete: leave the line exactly as typed.
        if (completions.length === 0) return;
        const lastWord = text.split(/\s+/).pop() || '';
        const prefix = text.slice(0, text.length - lastWord.length);
        if (completions.length === 1) {
          const c = completions[0];
          setValue(prefix + c + (c.endsWith('/') ? '' : ' '));
          setTabCompletions([]);
          setTabIndex(-1);
          tabPrefixRef.current = '';
        } else {
          let common = completions[0];
          for (let i = 1; i < completions.length; i++) {
            let j = 0;
            while (j < common.length && j < completions[i].length && common[j] === completions[i][j]) j++;
            common = common.slice(0, j);
          }
          if (common.length > lastWord.length) {
            setValue(prefix + common);
            setTabCompletions([]);
            setTabIndex(-1);
            tabPrefixRef.current = '';
          } else {
            setTabCompletions(completions.map((c) => ({ value: c })));
            setTabIndex(0);
            tabPrefixRef.current = prefix;
            setValue(prefix + completions[0]);
          }
        }
      });
      return;
    }
    if (e.key === 'l' && e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      onClear?.();
      return;
    }
    if (e.key === 'u' && e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      const pos = inputRef.current?.selectionStart ?? value.length;
      setValue(value.slice(pos));
      requestAnimationFrame(() => inputRef.current?.setSelectionRange(0, 0));
      return;
    }
    if (e.key === 'w' && e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      const pos = inputRef.current?.selectionStart ?? value.length;
      const before = value.slice(0, pos);
      const trimmed = before.replace(/\s+$/, '');
      const lastSpace = trimmed.lastIndexOf(' ');
      const newBefore = lastSpace === -1 ? '' : value.slice(0, lastSpace + 1);
      const after = value.slice(pos);
      setValue(newBefore + after);
      const newPos = newBefore.length;
      requestAnimationFrame(() => inputRef.current?.setSelectionRange(newPos, newPos));
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setValue('');
      setManualOverride(false);
      return;
    }
    if (e.key === 'ArrowRight' && prediction && inputRef.current?.selectionStart === value.length) {
      e.preventDefault();
      setValue(prediction);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      if (historyIndexRef.current === -1) savedInputRef.current = value;
      const nextIdx = Math.min(historyIndexRef.current + 1, history.length - 1);
      historyIndexRef.current = nextIdx;
      setValue(history[history.length - 1 - nextIdx]);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndexRef.current <= -1) return;
      const nextIdx = historyIndexRef.current - 1;
      historyIndexRef.current = nextIdx;
      if (nextIdx === -1) {
        setValue(savedInputRef.current);
      } else {
        setValue(history[history.length - 1 - nextIdx]);
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && value.trim()) {
      e.preventDefault();
      onSubmit(value);
      setValue('');
      setManualOverride(false);
      historyIndexRef.current = -1;
      savedInputRef.current = '';
      setTabCompletions([]);
      setTabIndex(-1);
      tabPrefixRef.current = '';
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    // In AI mode, a leading '!' forces a one-off shell command: strip it,
    // lock to shell, and skip autodetect for this change.
    const forced = stripForceShellPrefix(mode, e.target.value);
    if (forced.forceShell) {
      setValue(forced.value);
      setTabCompletions([]);
      setTabIndex(-1);
      tabPrefixRef.current = '';
      setManualOverride(true);
      onModeChange('shell');
      return;
    }

    const newVal = forced.value;
    setValue(newVal);
    setTabCompletions([]);
    setTabIndex(-1);
    tabPrefixRef.current = '';

    const trimmed = newVal.trim();
    if (trimmed.length === 0) {
      // Clearing the field resumes autodetect for the next input.
      setManualOverride(false);
      if (mode !== 'shell') onModeChange('shell');
      return;
    }
    if (!manualOverride) {
      const result = classifyInput(trimmed, {
        currentMode: mode,
        learned: learnedRef.current ?? undefined,
        // Omitted on a remote prompt: PATH was scanned locally, so over ssh
        // these names belong to the wrong computer.
        pathBinaries: promptInfo?.isRemote ? undefined : (pathBinaries ?? undefined),
      });
      lastDecisionRef.current = { input: trimmed, result };
      if (result.confidence >= FLIP_THRESHOLD && result.type !== mode) {
        onModeChange(result.type);
      }
    }
  };

  const isAI = mode === 'ai';
  const showAutoBadge = shouldShowAutoBadge(value, manualOverride);
  const branchLabel = formatBranchChip(gitStatus?.branch ?? null, gitStatus?.dirty ?? 0);
  const branchTitle = describeBranch(gitStatus?.branch ?? null, gitStatus?.dirty ?? 0);
  const provenance = describeProvenance(prediction, predicted?.source ?? null, commandIndex, cwd);
  const shortCwd = cwd.replace(/^\/var\/home\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
  const modKey = isMac ? '\u2318' : 'Ctrl+';

  let promptIsRemote = false;
  let userName = '';
  let promptPath = shortCwd;
  if (promptInfo?.text) {
    const cleaned = stripPromptGlyphs(promptInfo.text);
    const parts = extractPromptParts(cleaned);
    if (parts.user) userName = parts.user;
    if (parts.path) promptPath = parts.path;
  }
  if (promptInfo?.isRemote && promptInfo.sshTarget) {
    promptIsRemote = true;
    userName = promptInfo.sshTarget;
  }

  return (
    <div className={styles.wrapper}>
      {tabCompletions.length > 1 && (
        <div className={styles.tabPopup}>
          {tabCompletions.map((c, i) => (
            <div key={c.value} className={`${styles.tabItem} ${i === tabIndex ? styles.tabItemActive : ''}`}>
              <span className={styles.tabItemValue}>{c.value}</span>
              {c.description && <span className={styles.tabItemDesc}>{c.description}</span>}
            </div>
          ))}
        </div>
      )}
      {/* Warp's composer stack: a row of context chips, the input flush
          beneath with no frame around it, then a muted key-hint line. */}
      <div className={`${styles.box} ${isAI ? styles.boxAi : ''}`}>
        <div className={styles.chipRow}>
          <span
            className={`${styles.integrationDot} ${shellIntegrated ? styles.integrationDotActive : ''}`}
            title={shellIntegrated
              ? 'Shell integration active \u2014 block boundaries are deterministic.'
              : 'Shell integration not detected \u2014 falling back to prompt-text heuristics. Block boundaries may be flaky.'}
            aria-label={shellIntegrated ? 'Shell integration active' : 'Shell integration not detected'}
          />
          {/* Both destinations visible at once: the old single chip named the
              current mode but gave no hint the other one existed, let alone
              that it was one click away. */}
          <span className={styles.modeSeg} role="group" aria-label="Input mode">
            <button
              type="button"
              className={`${styles.modeSegBtn} ${!isAI ? styles.modeSegOnShell : ''}`}
              onClick={() => switchMode('shell')}
              aria-pressed={!isAI}
              title="Run input as a shell command (Shift+Tab)"
            >
              <TerminalSquare size={11} />Shell
            </button>
            <button
              type="button"
              className={`${styles.modeSegBtn} ${isAI ? styles.modeSegOnAi : ''}`}
              onClick={() => switchMode('ai')}
              aria-pressed={isAI}
              title="Send input to AI (Shift+Tab)"
            >
              <Sparkles size={11} />AI
            </button>
          </span>
          {userName && (
            <span
              className={styles.chip}
              style={promptIsRemote ? { color: 'var(--color-agent)' } : undefined}
            >
              {userName}
            </span>
          )}
          <span className={styles.chip} title={promptPath}>
            <Folder size={11} />
            {promptPath}
          </span>
          {branchLabel && (
            <span
              className={`${styles.chip} ${(gitStatus?.dirty ?? 0) > 0 ? styles.chipDirty : ''}`}
              title={branchTitle}
            >
              <GitBranch size={11} />
              {branchLabel}
            </span>
          )}
          {remoteAiView && onEnableRemoteAi && onSetRemoteAiMode && onDismissRemoteAi && (
            <RemoteAiPill
              view={remoteAiView}
              onEnable={onEnableRemoteAi}
              onSetMode={onSetRemoteAiMode}
              onDismiss={onDismissRemoteAi}
            />
          )}
          {isAI && aiProvider && trustLevel && onTrustLevelChange && (
            <button
              className={`${styles.permBadge} ${trustLevel === 'bypass' ? styles.permDanger : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                const levels: TrustLevel[] = ['ask', 'approve-edits', 'bypass'];
                const idx = levels.indexOf(trustLevel);
                onTrustLevelChange(levels[(idx + 1) % levels.length]);
              }}
              title={`Permissions: ${PERM_LABELS[aiProvider][trustLevel]}`}
              data-perm-badge={trustLevel}
            >
              {trustLevel === 'bypass'
                ? <ShieldOff size={12} />
                : <ShieldCheck size={12} />
              }
              <span className={styles.permLabel}>{PERM_LABELS[aiProvider][trustLevel]}</span>
            </button>
          )}
          {isAI && (
            /* Pushed to the far end of the row: usage and model answer "who am
               I talking to, and how much is left" — not the context chips' question. */
            <div className={styles.chipEnd}>
              <UsagePill snapshot={usage ?? null} context={contextUsage} />
              {modelChoice && onModelChoiceChange && (
                <ModelChip
                  choice={modelChoice}
                  onChange={onModelChoiceChange}
                  onDone={() => inputRef.current?.focus()}
                />
              )}
            </div>
          )}
        </div>
        <div className={styles.row}>
          {/* A real caret, so ghost text reads as continuing a prompt line
              rather than floating in an empty box. It takes the mode's colour,
              which makes the Shell/AI state legible without reading the chip. */}
          <span className={`${styles.caret} ${isAI ? styles.caretAi : ''}`} aria-hidden="true">
            {isAI ? '\u2726' : '\u276F'}
          </span>
          <div className={styles.fieldWrap}>
            {prediction && (
              <span className={styles.ghost} aria-hidden="true">
                <span style={{ visibility: 'hidden' }}>{value}</span>{prediction.slice(value.length)}
              </span>
            )}
            <textarea
              ref={inputRef}
              className={styles.field}
              data-composer
              value={value}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              // The zero-state ghost sits exactly where the placeholder draws.
              placeholder={prediction ? '' : disabled
                ? 'Command running… (input queues)'
                : isAI
                  ? 'Ask AI anything, e.g. why did the last build fail and how do I fix it?'
                  : 'Run a command'}
              spellCheck={false}
              autoComplete="off"
              rows={1}
            />
          </div>
        </div>
        <div className={styles.hint}>
          {showAutoBadge && (
            <span className={styles.autoBadge} title="Mode auto-detected — Shift+Tab to lock, ! to force shell">
              auto
            </span>
          )}
          {/* The hint follows what the composer is actually offering: while a
              suggestion is up, the key worth knowing is the one that accepts
              it, not the one that changes mode. */}
          {prediction ? (
            <>
              <span className={`${styles.kbd} ${styles.kbdGlyph}`}>{'\u2192'}</span>
              <span className={styles.hintLabel}>accept</span>
            </>
          ) : (
            <>
              <span className={styles.kbd}>Shift+Tab</span>
              <span className={styles.hintLabel}>switch to {isAI ? 'Shell' : 'AI'}</span>
            </>
          )}
          {provenance && <span className={styles.provenance}>{provenance}</span>}
        </div>
      </div>
    </div>
  );
});
