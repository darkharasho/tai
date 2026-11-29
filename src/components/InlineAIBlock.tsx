import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { Terminal, Copy, Square, Check, X, Circle, FileText, Pencil, FolderSearch, Search, Globe, ChevronRight, ChevronDown, CornerDownRight, Brain, KeyRound, type LucideIcon } from 'lucide-react';
import type { AIEntry, AIProvider } from '@/types';
import styles from './InlineAIBlock.module.css';
import ToolCallBody, { formatToolLabel } from './ToolCallBody';
import { QueuedChip } from './QueuedChip';
import { useSettings } from '@/hooks/useSettings';
import { setupCopy, type ProviderSetup } from '@/utils/providerSetup';

const PROVIDER_NAMES: Record<AIProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

const PROVIDER_ICONS: Record<AIProvider, string> = {
  claude: './svg/claude.svg',
  codex: './svg/openai.svg',
  gemini: './svg/Google-gemini-icon.svg',
};

/** Longest question still rendered as a plain line rather than markdown. */
const PLAIN_QUESTION_MAX = 140;

function formatDuration(ms: number): string {
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

interface InlineAIBlockProps {
  question: string;
  content: string;
  suggestedCommands?: string[];
  streaming?: boolean;
  /** Set while the turn has ended but background tasks will wake the model. */
  waitingOn?: { id: string; description: string }[];
  duration?: number;
  entries?: AIEntry[];
  onRunCommand: (cmd: string) => void;
  onCopy?: (text: string) => void;
  onStop?: () => void;
  aiProvider?: AIProvider;
  queuedPrompts?: { id: string; text: string }[];
  onEditQueued?: (id: string, text: string) => void;
  onRemoveQueued?: (id: string) => void;
  isFollowup?: boolean;
  /** True when this message was sent to AI operating on a remote host. */
  isRemote?: boolean;
  /** The provider couldn't run: signed out or CLI missing. */
  setup?: ProviderSetup;
  /** Runs the fix for `setup` in the terminal. */
  onSetup?: (setup: ProviderSetup) => void;
}

const TOOL_ICONS: Record<string, LucideIcon> = {
  Bash: Terminal,
  Read: FileText,
  Write: Pencil,
  Edit: Pencil,
  Glob: FolderSearch,
  Grep: Search,
  WebFetch: Globe,
  WebSearch: Globe,
};

function ToolIcon({ name }: { name: string }) {
  const Icon = TOOL_ICONS[name] || Circle;
  return <Icon size={10} />;
}

/** Collapsible reasoning ("thinking") section. Auto-expands while the model is
 *  actively reasoning and collapses once the answer arrives; the user can still
 *  toggle it manually in between. The summarized chain of thought is dimmed and
 *  rendered as markdown when open. */
function ThinkingBlock({ text, streaming, components }: { text: string; streaming?: boolean; components: Record<string, any> }) {
  const [open, setOpen] = useState(!!streaming);
  // Follow the active→done transition, but leave manual toggles alone between
  // transitions: only re-sync open state when `streaming` actually flips.
  const prevStreaming = useRef(!!streaming);
  useEffect(() => {
    if (streaming !== prevStreaming.current) {
      setOpen(!!streaming);
      prevStreaming.current = !!streaming;
    }
  }, [streaming]);
  return (
    <div className={styles.thinking}>
      <div className={styles.thinkingHeader} onClick={() => setOpen(v => !v)}>
        <span className={styles.toolChevron}>
          {open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
        </span>
        <span className={styles.thinkingIcon}><Brain size={11} /></span>
        <span className={`${styles.thinkingName}${streaming ? ` ${styles.shimmer}` : ''}`}>Reasoning</span>
      </div>
      {open && (
        <div className={styles.thinkingContent}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
            {text}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
}

export function InlineAIBlock({
  question,
  content,
  suggestedCommands,
  streaming,
  waitingOn,
  duration,
  entries,
  onRunCommand,
  onCopy,
  onStop,
  aiProvider = 'claude',
  queuedPrompts,
  onEditQueued,
  onRemoveQueued,
  isFollowup = false,
  isRemote = false,
  setup,
  onSetup,
}: InlineAIBlockProps) {
  const runnableCommands = new Set(suggestedCommands ?? []);
  const { config } = useSettings();
  const expandAllByDefault: boolean = config['ai.expandToolCalls'] ?? false;

  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(false);

  const hasAnswer = !!(streaming || content || (entries && entries.length > 0));
  // A short single-line question is rendered as plain text; anything longer —
  // notably the framed prompts "Ask AI about this" builds, which carry a fenced
  // command and its output — keeps its markdown.
  const plainQuestion = !!question && question.length <= PLAIN_QUESTION_MAX && !question.includes('\n');
  // A streaming turn has nothing to collapse to yet — the row would have to
  // summarise an answer that is still arriving. A question still waiting on
  // its first token has nothing to fold at all.
  const canCollapse = !streaming && hasAnswer;
  const toggleCollapsed = useCallback(() => setCollapsed(c => !c), []);

  const summary = summarizeAnswer(entries, content);

  const toggleTool = useCallback((id: string, defaultOpen: boolean) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (defaultOpen) {
        const collapseKey = `collapsed:${id}`;
        if (next.has(collapseKey)) next.delete(collapseKey);
        else next.add(collapseKey);
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, []);

  const handleCopyCode = useCallback((text: string) => {
    if (onCopy) onCopy(text);
    else navigator.clipboard.writeText(text);
  }, [onCopy]);

  const markdownComponents = {
    pre({ children }: { children?: React.ReactNode }) {
      const codeEl = children as React.ReactElement;
      const codeText = extractText(codeEl);
      const isRunnable = runnableCommands.has(codeText.trim());
      return (
        <div className="ai-code-wrap">
          <div className="ai-code-bar">
            <span className="ai-code-lang">command</span>
            <div className="ai-code-bar-actions">
              {isRunnable && (
                <span className="ai-code-bar-btn" title="Run in terminal" onClick={() => onRunCommand(codeText.trim())}>
                  <Terminal size={12} />
                  <span>Run</span>
                </span>
              )}
              <span className="ai-code-bar-btn" title="Copy" onClick={() => handleCopyCode(codeText)}>
                <Copy size={12} />
                <span>Copy</span>
              </span>
            </div>
          </div>
          <pre>{children}</pre>
        </div>
      );
    },
    td({ children, ...props }: React.HTMLAttributes<HTMLTableCellElement>) {
      const text = extractText(children).trim();
      const isNumeric = text.length > 0 && /^[\d,.\s$%+\-/x×]+$/.test(text);
      return <td className={isNumeric ? 'num' : undefined} {...props}>{children}</td>;
    },
    tr({ children, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
      const childArr = React.Children.toArray(children);
      const firstCellText = extractText(childArr[0]).trim();
      const isSummary = /^(total|totals|sum|subtotal|grand total|average|avg|mean)\b/i.test(firstCellText);
      return <tr className={isSummary ? 'summary' : undefined} {...props}>{children}</tr>;
    },
  };

  const meta = (
    <div className={styles.turnMeta}>
      {streaming && onStop && (
        <button
          className={styles.stopBtn}
          onClick={(e) => { e.stopPropagation(); onStop(); }}
          title="Stop response (Ctrl+C)"
        >
          <Square size={10} />
          <span>Stop</span>
        </button>
      )}
      {streaming && <span className={styles.streamingDot} />}
      <span
        className={styles.providerIcon}
        title={PROVIDER_NAMES[aiProvider]}
        style={{ maskImage: `url(${PROVIDER_ICONS[aiProvider]})`, WebkitMaskImage: `url(${PROVIDER_ICONS[aiProvider]})` }}
      />
      {!streaming && duration != null && (
        <span className={styles.duration}>{formatDuration(duration)}</span>
      )}
    </div>
  );

  const foldBtn = canCollapse ? (
    <button
      className={styles.foldBtn}
      onClick={toggleCollapsed}
      title={collapsed ? 'Expand answer' : 'Fold answer'}
      aria-label={collapsed ? 'Expand answer' : 'Fold answer'}
      data-ai-meta
    >
      {collapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
    </button>
  ) : (
    /* Held open so gaining the control never shifts the text sideways. */
    <span className={styles.foldSpacer} />
  );

  return (
    <div
      className={`${styles.wrapper}${isRemote ? ` ${styles.wrapperRemote}` : ''}`}
      data-ai-turn
      data-streaming={streaming ? 'true' : undefined}
      data-collapsed={collapsed ? 'true' : undefined}
    >
      {/* Your line, then the answer's. The turn carries no meta row of its own:
          an accent caret marks the question as the thing you typed, and the
          provider mark and duration sit in the right gutter. */}
      <div className={styles.turn}>
        <div className={styles.qLine}>
          {foldBtn}
          {isFollowup && (
            <span className={`${styles.promptLabel} ${styles.promptLabelFollowup}${isRemote ? ` ${styles.promptLabelRemote}` : ''}`}>
              <CornerDownRight size={11} className={styles.promptLabelIcon} />
            </span>
          )}
          {question ? (
            <>
              <span className={styles.caret} aria-hidden="true">❯</span>
              {plainQuestion ? (
                <span className={styles.qText}>{question}</span>
              ) : (
                <div className={`${styles.qText} ${styles.promptText}`}>
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
                    {question}
                  </ReactMarkdown>
                </div>
              )}
            </>
          ) : (
            /* No question leading the turn (a volunteered answer) — the
               provider name stands in so the line is never empty. */
            <span className={styles.label}>{PROVIDER_NAMES[aiProvider]}</span>
          )}
          {collapsed && summary && (
            <span className={styles.collapsedSummary}>{summary}</span>
          )}
        </div>
      {hasAnswer && !collapsed && (
        <div className={styles.answer}>
            <div className={styles.body}>
              {entries && entries.length > 0 ? (
                entries.map((entry, i) => {
                  if (entry.kind === 'thinking') {
                    if (!entry.text) return null;
                    const isLast = i === entries.length - 1;
                    return (
                      <ThinkingBlock
                        key={`thinking-${i}`}
                        text={entry.text}
                        streaming={streaming && isLast}
                        components={markdownComponents}
                      />
                    );
                  }
                  if (entry.kind === 'text') {
                    // Shimmer the answer's prose while it's the actively-
                    // streaming entry; settles to normal once done or superseded.
                    const isLast = i === entries.length - 1;
                    const live = streaming && isLast;
                    return (
                      <div key={`text-${i}`} className={`ai-content${live ? ` ${styles.answerShimmer}` : ''}`}>
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                          {entry.text}
                        </ReactMarkdown>
                      </div>
                    );
                  }
                  if (entry.kind === 'tool') {
                    const call = entry.call;
                    if (!call) return null;
                    const hasOutput = call.output != null;
                    const toolId = call.id || `tool-${i}`;
                    const defaultOpen = expandAllByDefault || call.name === 'TodoWrite';
                    const collapseKey = `collapsed:${toolId}`;
                    const isExpanded = defaultOpen
                      ? !expandedTools.has(collapseKey)
                      : expandedTools.has(toolId);
                    const hasExpandableContent = hasOutput || call.name === 'Edit' || call.name === 'TodoWrite' || expandAllByDefault;
                    const label = formatToolLabel(call.name, call.input);
                    return (
                      <div key={toolId}>
                        <div
                          className={`${styles.tool}${hasOutput ? '' : ` ${styles.toolActive}`}${hasExpandableContent ? ` ${styles.toolClickable}` : ''}`}
                          onClick={hasExpandableContent ? () => toggleTool(toolId, defaultOpen) : undefined}
                        >
                          {hasExpandableContent && (
                            <span className={styles.toolChevron}>
                              {isExpanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                            </span>
                          )}
                          <span className={styles.toolIcon}><ToolIcon name={call.name} /></span>
                          <span className={styles.toolName}>{call.name}</span>
                          <span className={styles.toolLabel}>{label}</span>
                          {!hasOutput && streaming && <span className={styles.toolSpin} />}
                          {hasOutput && (
                            <span className={call.error ? styles.toolStatusError : styles.toolStatusOk}>
                              {call.error ? <X size={10} /> : <Check size={10} />}
                            </span>
                          )}
                        </div>
                        {isExpanded && <ToolCallBody call={call} />}
                      </div>
                    );
                  }
                  return null;
                })
              ) : content ? (
                <div className="ai-content">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {content}
                  </ReactMarkdown>
                </div>
              ) : null}

              {streaming && (
                <div className={styles.thinkingBar}>
                  <span className={styles.thinkingDot} />
                  <span className={styles.thinkingDot} />
                  <span className={styles.thinkingDot} />
                  {waitingOn && (
                    <span className={styles.waitingLabel}>
                      {waitingOn.length === 0
                        ? 'Background task finished, resuming'
                        : `Waiting on ${waitingOn.length === 1 ? (waitingOn[0].description || 'background task') : `${waitingOn.length} background tasks`}`}
                    </span>
                  )}
                </div>
              )}
            </div>

            {setup && <SetupBanner setup={setup} isRemote={isRemote} onSetup={onSetup} />}

            {queuedPrompts && queuedPrompts.length > 0 && onEditQueued && onRemoveQueued && (
              <div className={styles.queueRow}>
                <span className={styles.queueLabel}>Queued</span>
                {queuedPrompts.map(q => (
                  <QueuedChip
                    key={q.id}
                    text={q.text}
                    onSave={(text) => onEditQueued(q.id, text)}
                    onRemove={() => onRemoveQueued(q.id)}
                  />
                ))}
              </div>
            )}
        </div>
      )}
        {/* Last in the flow, painted into the right gutter: reading order gets
            the exchange first, the bookkeeping after. */}
        {meta}
      </div>
    </div>
  );
}

/** Why the provider couldn't answer, with the one command that fixes it.
 *  The command runs in this tab's shell, so on a remote host it would sign in
 *  the wrong machine — there the banner only says what to run locally. */
function SetupBanner({ setup, isRemote, onSetup }: { setup: ProviderSetup; isRemote: boolean; onSetup?: (s: ProviderSetup) => void }) {
  const copy = setupCopy(setup);
  return (
    <div className={styles.setupBanner} role="alert" data-setup-issue={setup.issue}>
      <KeyRound size={13} className={styles.setupIcon} />
      <div className={styles.setupText}>
        <span className={styles.setupTitle}>{copy.title}</span>
        <span className={styles.setupDetail}>
          {isRemote ? `${copy.detail} Use a local tab: this one is on a remote host.` : copy.detail}
        </span>
      </div>
      {!isRemote && onSetup && (
        <button className={styles.setupBtn} onClick={() => onSetup(setup)} data-setup-action>
          {copy.action}
        </button>
      )}
    </div>
  );
}

/** One muted line standing in for a folded answer: the first real line of the
 *  reply, with the markdown markers that would read as noise stripped off. */
function summarizeAnswer(entries: AIEntry[] | undefined, content: string): string {
  const text = entries?.length
    ? [...entries].reverse().find(e => e.kind === 'text' && e.text)?.text ?? ''
    : content;
  const line = text.split('\n').map(l => l.trim()).find(Boolean);
  if (!line) return '';
  return line
    .replace(/^[#>\-*\s]+/, '')
    .replace(/[*`_]/g, '')
    .trim();
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (!node) return '';
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}
