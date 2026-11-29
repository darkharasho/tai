import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { HiddenXterm } from './HiddenXterm';
import type { HiddenXtermHandle } from './HiddenXterm';
import { BlockList } from './BlockList';
import type { DisplayItem } from './BlockList';
import { TerminalInput, RemoteAiPill } from './TerminalInput';
import type { TerminalInputHandle } from './TerminalInput';
import { CommandBlock } from './CommandBlock';
import {
  deriveInputSurface, composerVisible, pinnedActiveBlock, shouldShowXterm,
} from '@/utils/inputSurface';
import {
  shouldOfferRemoteIntegration,
  isRemoteRawSession,
  isKnownUnintegrated,
  rememberRemoteProbe,
} from '@/utils/remoteIntegration';
import { TakeoverBar } from './TakeoverBar';
import { DaemonInstallCard } from './DaemonInstallCard';
import { ShellIntegrationInstallCard } from './ShellIntegrationInstallCard';
import { DAEMON_VERSION } from '../daemonVersion';
import { BlockSegmenter } from './BlockSegmenter';
import { createClaudeProvider } from '@/providers/claude';
import { createCodexProvider } from '@/providers/codex';
import { createGeminiProvider } from '@/providers/gemini';
import { useSettings } from '@/hooks/useSettings';
import { useCodexModels } from '@/hooks/useCodexModels';
import { useClaudeModels } from '@/hooks/useClaudeModels';
import { modelChoice } from '@/utils/aiModelChoice';
import { useProviderUsage } from '@/hooks/useProviderUsage';
import type { ContextUsage } from '@/utils/usageLimits';
import type { AIProvider, ContextMode, TrustLevel, AIEntry } from '@/types';
import { setupIssueFromAnswer, setupIssueFromError, type ProviderSetup, type SetupIssue } from '@/utils/providerSetup';
import { hasActiveAi } from '@/utils/hasActiveAi';
import { hasPendingSudo, applySudoResolved, cancelPendingSudo } from '@/utils/sudoDisplay';
import { patchBlock } from '@/utils/blockMeta';
import { BlockFinder } from './BlockFinder';
import { SessionSideChat } from './SessionSideChat';
import { SudoCacheBadge, useSudoCacheState } from './SudoCacheBadge';
import { buildSessionAiPrompt } from '@/utils/sessionAiPrompt';
import { assembleInputHistory } from '@/utils/inputHistory';
import { persistBlocks, loadSession } from '@/utils/sessionRestore';
import { buildOutline } from '@/utils/sessionOutline';
import { publishOutline, clearOutline } from '@/stores/outlineStore';
import { classifySessionCommand, shouldRootSession, detectPort, LONG_RUN_PROMOTE_MS, type SessionKind } from '@/utils/sessionKind';
import { summarizeSession } from '@/utils/sessionSummary';
import { preserveStreamedOutput } from '@/utils/finalizeOutput';
import { classifyKeyTarget } from '@/utils/keyRouting';
import { isMultilineCommand } from '@/utils/isMultilineCommand';
import { createIndex, ingestBlock, shouldIndexBlock } from '@/utils/commandIndex';
import type { CommandIndex } from '@/utils/commandIndex';
import { buildRecentContext } from '@/utils/aiContext';
import { redactHistoryEntries, redactSecrets } from '@/utils/redactSecrets';
import { detectSshError } from '@/utils/sshDetect';
import { capDisplayItems } from '@/utils/blockCap';
import { withAnswers } from '@/utils/askUserQuestion';
import { clampStoredOutput } from '@/utils/clampStoredOutput';
import { useTerminalMode } from '@/hooks/useTerminalMode';
import type { ModeState } from '@/utils/terminalMode';
import { inputSignalsFromMode } from '@/utils/modeFlags';
import { PtyRecorder } from '@/utils/ptyRecording';
import {
  initialRemoteAi, pillView, onSshChange, enableWatch, setMode,
  setInstalling, setHelperInstalled, dismissOffer, setError,
  type RemoteAiMode, type RememberedHost, type RemoteAiState,
} from '@/utils/remoteAiSession';
import {
  type QueuedPrompt,
  addQueuedPrompt,
  editQueuedPrompt,
  removeQueuedPrompt,
  joinQueuedPrompts,
} from '@/utils/queuedPrompts';
import { useAiCleanupOnUnmount } from '@/hooks/useAiCleanupOnUnmount';
import { useSudoCancelOnUnmount, cancelPendingSudoRequests } from '@/hooks/useSudoCancelOnUnmount';
import { useSessionFocus, focusPendingSudoField } from '@/hooks/useSessionFocus';
import { useSingleShotAi } from '@/hooks/useSingleShotAi';
import { CommandPalette } from './CommandPalette';
import { WorkflowRunDialog } from './WorkflowRunDialog';
import type { PaletteItem } from '@/utils/palette';
import type { Workflow } from '@/utils/workflows';
import { parseParams } from '@/utils/workflows';
import { frecency } from '@/utils/commandIndex';
import { getCommandNames } from '@/completions/registry';

interface TerminalSessionProps {
  tabId: string;
  tabLabel?: string;
  ptyId: number | null;
  cwd: string;
  visible: boolean;
  trustLevel: TrustLevel;
  aiProvider: AIProvider;
  onContextModeChange: (mode: ContextMode) => void;
  onRemoteChange: (isRemote: boolean, sshTarget: string | null) => void;
  remoteExecMode: 'auto' | 'local';
  onRemoteExecModeChange: (mode: 'auto' | 'local') => void;
  onTrustLevelChange: (level: TrustLevel) => void;
  onAiWorkingChange?: (working: boolean) => void;
  onAiNeedsInputChange?: (needsInput: boolean) => void;
}

function createProvider(provider: AIProvider, tabId: string) {
  switch (provider) {
    case 'codex': return createCodexProvider(tabId);
    case 'gemini': return createGeminiProvider(tabId);
    default: return createClaudeProvider(tabId);
  }
}

function nextBlockId(): string {
  return `tm-${crypto.randomUUID()}`;
}

export function TerminalSession({ tabId, tabLabel, ptyId, cwd: initialCwd, visible, trustLevel, aiProvider, onContextModeChange, onRemoteChange, remoteExecMode, onRemoteExecModeChange, onTrustLevelChange, onAiWorkingChange, onAiNeedsInputChange }: TerminalSessionProps) {
  const { config, setSetting } = useSettings();
  const claudeModel = config['claude.model'] || 'sonnet';
  const claudeEffort = config['claude.effort'] || 'auto';
  const claudeShowReasoning = config['claude.showReasoning'] !== false;
  const aiNextCommandRefine = !!config['aiNextCommandRefine'];
  // Codex: '' means "use ~/.codex/config.toml". A saved model or effort the
  // catalog no longer offers falls back to that default rather than failing.
  const codexCatalog = useCodexModels(aiProvider === 'codex');
  const codexSaved = config['codex.model'] || '';
  const codexModelOpt = codexCatalog.models.find((m) => m.value === codexSaved);
  const codexModel = codexModelOpt ? codexSaved : '';
  const codexEffortSaved = config['codex.effort'] || '';
  const codexEffort = codexEffortSaved && (!codexModelOpt?.efforts || codexModelOpt.efforts.includes(codexEffortSaved))
    ? codexEffortSaved : '';
  const claudeModels = useClaudeModels();
  // What the composer's model chip shows and lets you switch.
  const modelChoiceView = modelChoice(aiProvider, config, claudeModels, codexCatalog);
  const { snapshot: usageSnapshot, refresh: refreshUsage } = useProviderUsage(aiProvider, visible);
  const refreshUsageRef = useRef(refreshUsage);
  refreshUsageRef.current = refreshUsage;
  // This tab's context fill, as the provider last reported it.
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  useEffect(() => { setContextUsage(null); }, [aiProvider]);
  // Seed with the previous session's finished blocks (rendered collapsed
  // under the resume rail); best-effort, so a corrupt payload just yields an
  // empty session. Read once — persisting during this session must not
  // re-date the rail's header.
  const restoredRef = useRef<ReturnType<typeof loadSession> | null>(null);
  if (restoredRef.current === null) restoredRef.current = loadSession(tabId);
  const [displayItems, setDisplayItems] = useState<DisplayItem[]>(() =>
    restoredRef.current!.blocks.map(block => ({ type: 'command' as const, block, restored: true })));
  const [findOpen, setFindOpen] = useState(false);
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const displayItemsRef = useRef<DisplayItem[]>([]);
  useEffect(() => { displayItemsRef.current = displayItems; }, [displayItems]);
  // Every mode decision lives in this hook — the component only forwards
  // events into it and reads one ModeState back. See useTerminalMode for what
  // that state means and for the surfaces this migration deliberately changes.
  // The segmenter needs the resolved mode on the same tick as the bytes that
  // produced it, so it is fed from the hook's sink rather than from React
  // state. Retention is the consumer: it decides whether bytes may be dropped.
  const mode = useTerminalMode(useCallback((state: ModeState) => {
    segmenterRef.current.setModeState(state);
  }, []));
  const { modeState } = mode;
  // Stable across renders (useCallback in the hook), unlike `mode` itself —
  // which is why effects below depend on this rather than on the object.
  const applyModeSignal = mode.onModeSignal;
  // Long-running session state: drives the rooted surface and the morphed
  // card header. Mirrored into a ref for the segmenter callbacks (registered
  // once on mount, so they can't see fresh state).
  const [activeSession, setActiveSession] = useState<{ kind: SessionKind; command: string; rooted: boolean; port: number | null } | null>(null);
  const activeSessionRef = useRef(activeSession);
  useEffect(() => { activeSessionRef.current = activeSession; }, [activeSession]);
  const sessionPromoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRestartRef = useRef<string | null>(null);
  const rerunRef = useRef<((command: string, displayCommand?: string) => void) | null>(null);
  useEffect(() => () => {
    // Clear ALL timer refs on unmount so they cannot fire setState on a dead component.
    // daemonToastTimerRef is declared further below in the same component;
    // refs are stable objects so the closure captures them correctly.
    for (const r of [sessionPromoteTimerRef, daemonToastTimerRef, findFlashTimerRef] as Array<React.MutableRefObject<ReturnType<typeof setTimeout> | number | null>>) {
      if (r.current != null) { clearTimeout(r.current as ReturnType<typeof setTimeout>); r.current = null; }
    }
  }, []);

  const beginSession = useCallback((command: string) => {
    const kind = classifySessionCommand(command);
    if (sessionPromoteTimerRef.current) clearTimeout(sessionPromoteTimerRef.current);
    sessionPromoteTimerRef.current = null;
    setActiveSession({ kind, command, rooted: shouldRootSession(kind, 0), port: null });
    // Shell/connection terminators can stall waiting on remote teardown —
    // never promote them into a rooted session card with STOP/stdin chrome.
    if (/^(exit|logout)\b/.test(command.trim())) return;
    if (kind === 'oneshot') {
      // Unknown commands morph once they've clearly become long-running.
      sessionPromoteTimerRef.current = setTimeout(() => {
        sessionPromoteTimerRef.current = null;
        setActiveSession(s => s && !s.rooted && s.kind === 'oneshot' ? { ...s, rooted: true } : s);
      }, LONG_RUN_PROMOTE_MS);
    }
  }, []);
  const [interactivePortalTarget, setInteractivePortalTarget] = useState<HTMLDivElement | null>(null);
  const [xtermFallbackEl, setXtermFallbackEl] = useState<HTMLDivElement | null>(null);
  const [inputMode, setInputMode] = useState<'shell' | 'ai'>('shell');
  const handleInputModeChange = useCallback((mode: 'shell' | 'ai') => {
    setInputMode(mode);
    onContextModeChange(mode);
  }, [onContextModeChange]);
  const [cwd, setCwd] = useState(initialCwd);
  // Bumped on submit so the block list re-pins to the bottom (see BlockList).
  const [submitToken, setSubmitToken] = useState(0);
  const [promptInfo, setPromptInfo] = useState<{ text: string; isRemote: boolean; sshTarget?: string } | null>(null);
  const [remoteAi, setRemoteAi] = useState(initialRemoteAi());
  // Per-host memory so re-entering a known host restores its mode without re-asking.
  // Persisted to settings.json so it survives app restarts.
  const remoteAiMemory = useRef<Map<string, RememberedHost>>(new Map());
  const remoteAiMemoryLoaded = useRef(false);
  useEffect(() => {
    if (remoteAiMemoryLoaded.current) return;
    remoteAiMemoryLoaded.current = true;
    window.tai?.config?.get().then((cfg: Record<string, any>) => {
      const saved = cfg['remote.rememberedHosts'];
      if (saved && typeof saved === 'object') {
        for (const [host, mem] of Object.entries(saved)) {
          remoteAiMemory.current.set(host, mem as RememberedHost);
        }
      }
    });
  }, []);
  const [shellIntegrated, setShellIntegrated] = useState(false);
  const [sshSessionActive, setSshSessionActive] = useState(false);
  const [sshSessionTarget, setSshSessionTarget] = useState<string | null>(null);
  const [shellIntegrationCard, setShellIntegrationCard] = useState<{ target: string } | null>(null);
  const [remoteSystemInfo, setRemoteSystemInfo] = useState<string>('');
  const remoteSystemInfoRef = useRef('');
  const [daemonToast, setDaemonToast] = useState<{ message: string; ok: boolean } | null>(null);
  const daemonToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [shellHistory, setShellHistory] = useState<string[]>([]);
  const [remoteHistory, setRemoteHistory] = useState<string[]>([]);
  const [commandIndex, setCommandIndex] = useState<CommandIndex>(() => createIndex());
  const lastFinalizedCommandRef = useRef<string | undefined>(undefined);
  const [lastFinalizedCmd, setLastFinalizedCmd] = useState<string | undefined>(undefined);
  const [lastFinalizedExit, setLastFinalizedExit] = useState<number | undefined>(undefined);
  const [awaitingInput, setAwaitingInput] = useState(false);
  const [passwordPrompt, setPasswordPrompt] = useState(false);
  const sudoCache = useSudoCacheState(ptyId);
  const [editValue, setEditValue] = useState<string | undefined>(undefined);
  const editValueRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    editValueRef.current = editValue;
  }, [editValue]);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]);
  const queuedPromptsRef = useRef<QueuedPrompt[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteItems, setPaletteItems] = useState<PaletteItem[]>([]);
  const [wfDialog, setWfDialog] = useState<Workflow | null>(null);

  useEffect(() => {
    queuedPromptsRef.current = queuedPrompts;
  }, [queuedPrompts]);

  const handleEditQueued = useCallback((id: string, text: string) => {
    setQueuedPrompts(prev => editQueuedPrompt(prev, id, text));
  }, []);

  const handleRemoveQueued = useCallback((id: string) => {
    setQueuedPrompts(prev => removeQueuedPrompt(prev, id));
  }, []);
  const [daemonCardState, setDaemonCardState] = useState<{
    show: boolean;
    mode: 'install' | 'update';
    currentVersion?: string;
    newVersion?: string;
  } | null>(null);

  const tabLabelRef = useRef(tabLabel);
  tabLabelRef.current = tabLabel;

  const segmenterRef = useRef(new BlockSegmenter());
  // Always-on, memory-only PTY recording. Capture is worthless if you have to
  // turn it on before the bug happens, so it runs unconditionally and the user
  // saves it after the fact. Nothing reaches disk without an explicit save.
  const recorderRef = useRef<PtyRecorder>(new PtyRecorder());
  const hiddenXtermRef = useRef<HiddenXtermHandle>(null);
  const inputRef = useRef<TerminalInputHandle>(null);
  const sessionRootRef = useRef<HTMLDivElement>(null);
  const providerRef = useRef(createProvider(aiProvider, tabId));
  const aiCleanupRef = useRef<(() => void) | null>(null);
  // Declared before useAiCleanupOnUnmount so pending sudo requests are
  // cancelled before the provider is stopped on tab close.
  useSudoCancelOnUnmount(displayItemsRef);
  useAiCleanupOnUnmount(tabId, aiCleanupRef);
  // Single-shot AI for predictive next-command refine. Uses a dedicated key
  // (${tabId}::predict) so it never collides with the tab's real AI session.
  const singleShotAi = useSingleShotAi(tabId, {
    cwd,
    model: claudeModel,
    effort: claudeEffort,
    permMode: trustLevel,
  });
  const isAiActive = () => aiCleanupRef.current !== null;
  const aiBlockIdRef = useRef<string | null>(null);
  const aiSuggestedCommands = useRef<Set<string>>(new Set());
  // fromShell: the card was opened when the shell started one command of a
  // multi-line submit, so the finalized block's own command text is the truth.
  const pendingCommandRef = useRef<{ command: string; startTime: number; fromShell?: boolean } | null>(null);
  // The text of the last multi-line submit, while its commands may still run.
  const multilineSubmitRef = useRef<string | null>(null);
  const preambleSentRef = useRef(false);
  const lastContextBlockIdRef = useRef<string | null>(null);
  const gitBranchRef = useRef<string | null>(null);
  const capturedOutputRef = useRef<string | null>(null);

  const showDaemonToast = (message: string, ok: boolean) => {
    if (daemonToastTimerRef.current) clearTimeout(daemonToastTimerRef.current);
    setDaemonToast({ message, ok });
    daemonToastTimerRef.current = setTimeout(() => setDaemonToast(null), 4000);
  };

  useEffect(() => {
    providerRef.current.stop();
    providerRef.current = createProvider(aiProvider, tabId);
    preambleSentRef.current = false;
    lastContextBlockIdRef.current = null;
  }, [aiProvider, tabId]);

  // Sync completed command blocks to the main process so the MCP history
  // server can serve them to Claude on demand.
  useEffect(() => {
    const entries = displayItems
      .filter((item): item is DisplayItem & { type: 'command' } => item.type === 'command' && !item.active)
      .slice(-50)
      .map(item => ({
        command: item.block.command,
        output: item.block.output,
        exitCode: item.block.exitCode,
        cwd: item.block.cwd ?? cwd,
        gitBranch: gitBranchRef.current,
        durationMs: item.block.duration,
        timestamp: item.block.startTime,
      }));
    // Strip credentials before history leaves the renderer for the MCP tool.
    window.tai?.ai?.updateHistory(tabId, redactHistoryEntries(entries));
  }, [displayItems, tabId, cwd]);

  useEffect(() => {
    if (initialCwd) setCwd(initialCwd);
  }, [initialCwd]);

  useEffect(() => {
    if (!cwd) { gitBranchRef.current = null; return; }
    let cancelled = false;
    window.tai?.git?.branch(cwd).then(b => { if (!cancelled) gitBranchRef.current = b; });
    return () => { cancelled = true; };
  }, [cwd]);

  useEffect(() => {
    window.tai?.pty?.getShellHistory(500).then((lines: string[]) => setShellHistory(lines));
    window.tai?.commandIndex?.get().then((idx) => idx && setCommandIndex(idx));
  }, []);

  useEffect(() => {
    window.tai?.system?.getHostname().then((name: string) => {
      if (name) segmenterRef.current.setLocalHostname(name);
    });
  }, []);

  // Effective remote target for AI: driven by the remote-AI pill.
  const eff = useMemo(() => ({
    isRemote: remoteAi.mode === 'watch' || remoteAi.mode === 'run',
    sshTarget: remoteAi.target,
    // Only "run" routes tool execution to the host; "watch" keeps exec local.
    exec: remoteAi.mode === 'run' ? ('auto' as const) : ('local' as const),
  }), [remoteAi]);

  // Stamp WHEN the session went remote so only blocks born after that moment
  // wear the agent-orange accent — flipping the pill must not retro-color
  // local history. Ref mutation during render is safe here (idempotent).
  const remoteSinceRef = useRef<number | null>(null);
  if (eff.isRemote && remoteSinceRef.current == null) {
    remoteSinceRef.current = Date.now();
  } else if (!eff.isRemote && remoteSinceRef.current != null) {
    remoteSinceRef.current = null;
  }

  useEffect(() => {
    if (eff.isRemote && eff.sshTarget) {
      window.tai?.pty?.getRemoteShellHistory(eff.sshTarget, 500)
        .then((lines: string[]) => setRemoteHistory(lines))
        .catch(() => setRemoteHistory([]));
    } else {
      setRemoteHistory([]);
    }
  }, [eff.isRemote, eff.sshTarget]);

  // Persistent listener for daemon lifecycle messages that arrive outside of a conversation
  useEffect(() => {
    const cleanup = window.tai?.ai?.onMessage(tabId, (msg: any) => {
      if (msg.type === 'remote:daemon_connected') {
        if (msg.systemInfo) { setRemoteSystemInfo(msg.systemInfo); remoteSystemInfoRef.current = msg.systemInfo; }
        const infoLine = msg.systemInfo ? ` · ${msg.systemInfo.split('\n')[0]}` : '';
        showDaemonToast(`Connected to remote${infoLine}`, true);
      }
      if (msg.type === 'remote:daemon_connect_failed') {
        showDaemonToast(`Daemon connection failed: ${msg.error}`, false);
      }
      if (msg.type === 'remote:daemon_disconnected') {
        setRemoteSystemInfo(''); remoteSystemInfoRef.current = '';
        showDaemonToast('Daemon disconnected', false);
      }
      // Context fill is reported after the turn's done, once the per-turn
      // listener is gone — so it lands here.
      if (msg.type === 'context_usage' && typeof msg.used === 'number' && typeof msg.total === 'number' && msg.total > 0) {
        setContextUsage({ used: msg.used, total: msg.total });
      }
      // AI sudo (askpass broker). Handled here, not in the per-turn listener,
      // so a resolution that arrives after Stop or outside a turn still lands.
      if (msg.type === 'sudo_prompt') {
        setDisplayItems(prev => [...prev, {
          type: 'sudo' as const,
          id: nextBlockId(),
          requestId: String(msg.requestId),
          prompt: typeof msg.prompt === 'string' ? msg.prompt : '',
          status: 'pending' as const,
        }]);
      }
      if (msg.type === 'sudo_resolved') {
        const requestId = String(msg.requestId);
        setDisplayItems(prev => applySudoResolved(prev, requestId, msg.outcome, nextBlockId));
      }
      if (msg.type === 'sudo_auth') {
        setDisplayItems(prev => [...prev, {
          type: 'sudo' as const, id: nextBlockId(), requestId: '', prompt: '', status: 'auto' as const,
        }]);
      }
    });
    return cleanup;
  }, [tabId]);

  useEffect(() => {
    const target = eff.isRemote ? eff.sshTarget : null;
    window.tai?.ai?.setRemoteTarget(tabId, target, eff.exec);
  }, [tabId, eff.isRemote, eff.sshTarget, eff.exec]);

  const remoteTarget = eff.isRemote ? eff.sshTarget : null;

  useEffect(() => {
    if (!remoteTarget) {
      setDaemonCardState(null);
      return;
    }
    // Guard against the daemon.check promise resolving after the user has
    // already left the remote session — without this, a stale `installed: false`
    // result re-shows the install card while remoteTarget is null, rendering
    // "Install TAI Daemon on null?".
    let cancelled = false;
    const target = remoteTarget;
    window.tai.daemon.check(target).then((result: { installed: boolean; version?: string }) => {
      if (cancelled) return;
      const currentVersion = DAEMON_VERSION;
      if (!result.installed) {
        setDaemonCardState({ show: true, mode: 'install', newVersion: currentVersion });
      } else if (result.version !== currentVersion) {
        setDaemonCardState({ show: true, mode: 'update', currentVersion: result.version, newVersion: currentVersion });
      } else {
        setDaemonCardState(null);
        window.tai.ai.setDaemonEnabled(tabId, true);
      }
    });
    return () => { cancelled = true; };
  }, [remoteTarget, tabId]);

  const handleDaemonInstall = () => {
    window.tai.ai.setDaemonEnabled(tabId, true);
  };

  const handleDaemonDismiss = () => {
    setDaemonCardState(null);
  };

  const aiNeedsInput = hasPendingSudo(displayItems);
  useEffect(() => {
    onAiNeedsInputChange?.(aiNeedsInput);
  }, [aiNeedsInput, onAiNeedsInputChange]);

  const refreshCwd = useCallback(async (id: number) => {
    try {
      const dir = await window.tai?.pty?.getCwd(id);
      if (dir) setCwd(dir);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const hasPending = displayItems.some(item => item.type === 'command' && item.active);
    if (!hasPending) {
      if (awaitingInput) setAwaitingInput(false);
      return;
    }

    let cancelled = false;
    const poll = async () => {
      if (cancelled || ptyId === null) return;
      try {
        const awaiting = await window.tai?.pty?.isAwaitingInput(ptyId);
        if (!cancelled) setAwaitingInput(!!awaiting);
      } catch { /* ignore */ }
    };
    poll();
    const interval = setInterval(poll, 400);
    return () => { cancelled = true; clearInterval(interval); };
  }, [displayItems.some(item => item.type === 'command' && item.active), ptyId]);

  const aiWorking = hasActiveAi(displayItems);
  useEffect(() => {
    onAiWorkingChange?.(aiWorking);
  }, [aiWorking, onAiWorkingChange]);

  useEffect(() => {
    if (ptyId === null) return;
    let cancelled = false;
    const segmenter = segmenterRef.current;

    segmenter.onBlock((block) => {
      if (cancelled) return;
      // Hide the initial shell-integration injection (`. /path/to/tai-zsh.zsh`
      // or `source .../tai-bash.sh` etc.) — this is an internal concern and
      // should never appear as a visible card.
      if (/^(?:\.|source)\s+.*\btai-(?:zsh|bash|fish)\b/.test(block.command)) return;
      setPasswordPrompt(false);
      const pending = pendingCommandRef.current;
      pendingCommandRef.current = null;
      const captured = capturedOutputRef.current;
      capturedOutputRef.current = null;
      let fixedBlock = pending
        ? { ...block, command: pending.fromShell ? block.command : pending.command, duration: Date.now() - pending.startTime }
        : block;
      if (captured && captured.trim()) {
        fixedBlock = { ...fixedBlock, output: captured, rawOutput: captured };
      }
      const isSuggested = aiSuggestedCommands.current.has(fixedBlock.command);
      if (isSuggested) aiSuggestedCommands.current.delete(fixedBlock.command);
      // Session un-morph: tag the finished block and summarize it. Finished
      // sessions stay expanded in history — after a ^C on `npm run dev` or
      // `pm2 logs` the tail of the output is exactly what the user wants.
      const sess = activeSessionRef.current;
      const sessionEnded = !!(pending && sess && (sess.rooted || sess.kind === 'agent'));
      if (sessionEnded && sess) {
        fixedBlock = {
          ...fixedBlock,
          sessionKind: sess.kind,
          summaryLine: summarizeSession(sess.kind, fixedBlock.output, sess.port),
        };
      }
      if (pending) {
        if (sessionPromoteTimerRef.current) {
          clearTimeout(sessionPromoteTimerRef.current);
          sessionPromoteTimerRef.current = null;
        }
        setActiveSession(null);
      }
      // Orphan detection: a leftover ACTIVE pending card whose command just
      // finalized without consuming pendingCommandRef (e.g. a frame that
      // collapsed out from under it). The command must match — during an
      // interactive ssh session, nested remote blocks routinely arrive with
      // no local pending, and those must NOT deactivate the live ssh card.
      const orphaned = !pending && displayItemsRef.current.some(item =>
        item.type === 'command' && item.block.id === 'pending' && item.active &&
        item.block.command === fixedBlock.command,
      );
      // Ingest the finalized block into the command index for ghost-text ranking.
      // We resolve the cwd via getCwd (reads /proc/<pid>/cwd on Linux) so the
      // stored cwd is the canonical/symlink-resolved path — matching the form
      // the predictor receives from the tab `cwd` state (also sourced from
      // getCwd). Using fixedBlock.cwd here would preserve symlinks (e.g.
      // $PWD = /var/home/user) while the predictor sees the resolved form
      // (/home/user), causing cwdCounts lookups to never match.
      if (shouldIndexBlock({ isRemote: fixedBlock.isRemote, command: fixedBlock.command ?? '' })) {
        const prevCmd = lastFinalizedCommandRef.current;
        lastFinalizedCommandRef.current = fixedBlock.command;
        setLastFinalizedCmd(fixedBlock.command);
        setLastFinalizedExit(fixedBlock.exitCode);
        const _ingestCmd = fixedBlock.command;
        const _ingestExit = fixedBlock.exitCode;
        const _ingestTs = fixedBlock.startTime || Date.now();
        (async () => {
          // For remote blocks shouldIndexBlock already returns false above, so
          // here we know the block is local and pty cwd is valid.
          const resolvedCwd = ptyId !== null
            ? (await window.tai?.pty?.getCwd(ptyId) ?? fixedBlock.cwd)
            : fixedBlock.cwd;
          const entry = {
            command: _ingestCmd,
            cwd: resolvedCwd,
            exitCode: _ingestExit,
            ts: _ingestTs,
            prevCommand: prevCmd,
          };
          window.tai?.commandIndex?.ingest([entry]);
          setCommandIndex((prev) => { ingestBlock(prev, entry); return { ...prev }; });
        })();
      }
      setDisplayItems(prev => {
        if (pending) {
          const idx = prev.findIndex(item => item.type === 'command' && item.block.id === 'pending');
          if (idx !== -1) {
            const next = [...prev];
            const prevItem = next[idx] as DisplayItem & { type: 'command' };
            // A raw-mode flip (vite shortcuts etc.) can finalize with empty
            // output — keep what was streamed into the pending card, and
            // recompute the summary against the preserved text.
            let finalBlock = preserveStreamedOutput(fixedBlock, prevItem.block);
            if (sessionEnded && sess && finalBlock.output !== fixedBlock.output) {
              finalBlock = { ...finalBlock, summaryLine: summarizeSession(sess.kind, finalBlock.output, sess.port) };
            }
            next[idx] = { type: 'command', block: finalBlock, aiSuggested: isSuggested };
            return capDisplayItems(next);
          }
        }
        const cleaned = orphaned
          ? prev.map(item =>
              item.type === 'command' && item.block.id === 'pending' && item.active
                ? { ...item, active: false, block: { ...item.block, id: `stale-${Date.now()}` } }
                : item)
          : prev;
        return capDisplayItems([...cleaned, { type: 'command', block: fixedBlock, aiSuggested: isSuggested }]);
      });
      // The orphan's session morph also lingers — clear the STOP/stdin chrome.
      if (orphaned && activeSessionRef.current) {
        if (sessionPromoteTimerRef.current) {
          clearTimeout(sessionPromoteTimerRef.current);
          sessionPromoteTimerRef.current = null;
        }
        setActiveSession(null);
      }
      // Queued RESTART: re-run once the stopped session's block has finalized.
      if (pending && pendingRestartRef.current) {
        const cmd = pendingRestartRef.current;
        pendingRestartRef.current = null;
        setTimeout(() => rerunRef.current?.(cmd), 150);
      }
      if (pending) {
        window.tai?.notify?.completion({
          kind: 'command',
          tabId,
          tabLabel: tabLabelRef.current,
          command: fixedBlock.command,
          duration: fixedBlock.duration,
        });
      }
      // Resolve the git branch for the card chip from the post-exec cwd
      // (cached main-process lookup). Local blocks only — the cwd of a
      // remote block means nothing on this machine.
      if (fixedBlock.cwd && !fixedBlock.isRemote) {
        const blockId = fixedBlock.id;
        window.tai?.git?.branch?.(fixedBlock.cwd)
          .then((branch) => {
            if (cancelled || !branch) return;
            setDisplayItems(prev => patchBlock(prev, blockId, { gitBranch: branch }));
          })
          .catch(() => {});
      }
      refreshCwd(ptyId);
    });

    let outputRafId: number | null = null;
    let latestOutput: { clean: string; raw: string } | null = null;
    segmenter.onOutput((output, rawOutput) => {
      if (cancelled) return;
      if (!pendingCommandRef.current) return;
      latestOutput = { clean: output, raw: rawOutput };
      if (outputRafId !== null) return;
      outputRafId = requestAnimationFrame(() => {
        outputRafId = null;
        const current = latestOutput;
        if (current === null) return;
        latestOutput = null;
        // Session port chip: first local port mentioned in output wins.
        const liveSess = activeSessionRef.current;
        if (liveSess && liveSess.port == null && (liveSess.rooted || liveSess.kind === 'agent')) {
          const p = detectPort(current.clean);
          if (p != null) setActiveSession(s => (s && s.port == null ? { ...s, port: p } : s));
        }
        setDisplayItems(prev => {
          const idx = prev.findIndex(item => item.type === 'command' && item.block.id === 'pending');
          if (idx === -1) return prev;
          const next = [...prev];
          const item = next[idx];
          if (item.type === 'command') {
            next[idx] = { ...item, block: { ...item.block, output: clampStoredOutput(current.clean), rawOutput: clampStoredOutput(current.raw) } };
          }
          return next;
        });
      });
    });

    // ConPTY exposes no termios and no /proc (electron/services/pty.ts only
    // constructs the TermiosPoller when process.platform !== 'win32'), so the
    // authoritative raw-mode signal will never arrive on this platform. Say so
    // once rather than special-casing the platform downstream. Renderer-side
    // platform detection goes through the preload bridge: this file runs with
    // contextIsolation on and no Node integration, so `process` does not exist
    // here even though vitest's node environment would happily resolve it.
    if (window.tai?.system?.platform === 'win32') {
      applyModeSignal({ kind: 'sourceUnavailable', source: 'termios' });
    }

    segmenter.onModeSignal((signal) => {
      if (cancelled) return;
      // The hidden-xterm capture used to hang off the legacy interactive callback;
      // it keys on the same fullscreen takeover, now a fullscreenHint.
      if (signal.kind === 'fullscreenHint') {
        if (signal.entered) {
          hiddenXtermRef.current?.clear();
        } else {
          const content = hiddenXtermRef.current?.getBufferContent();
          if (content && content.trim()) capturedOutputRef.current = content;
          setPasswordPrompt(false);
        }
      }
      mode.onModeSignal(signal);
    });

    segmenter.onPasswordPrompt(() => {
      if (cancelled) return;
      // A password prompt is the `tier1` surface, driven solely by passwordPrompt
      // (it wins in deriveInputSurface). Do NOT claim the input here: that would
      // pull the surface to `docked`, show the xterm over the PasswordPrompt widget,
      // and — since nothing cleanly resets it for this path — leave the surface
      // stuck off `composer` after the prompt clears (sudo never "kicks back").
      setPasswordPrompt(true);
    });

    segmenter.onPromptChange((prompt, isRemote, sshTarget) => {
      if (cancelled) return;
      setPromptInfo({ text: prompt, isRemote, sshTarget: sshTarget ?? undefined });
      onRemoteChange(isRemote, sshTarget);
    });

    segmenter.onShellIntegration((active) => {
      if (cancelled) return;
      setShellIntegrated(active);
    });

    segmenter.onSshSession((active, target) => {
      if (cancelled) return;
      setSshSessionActive(active);
      setSshSessionTarget(active ? target : null);
      setRemoteAi(prev => onSshChange(
        prev, active, target,
        active && target ? remoteAiMemory.current.get(target) : undefined,
      ));
    });

    segmenter.onBlockActive((active) => {
      if (cancelled) return;
      if (ptyId === null) return;
      if (active) {
        window.tai?.pty?.startEchoPoll?.(ptyId);
        // A multi-line submit opens no card up front. Without one, a command in
        // it that asks for a password or goes interactive leaves the pinned
        // region empty and the composer hidden, so open the card as each starts.
        const submitted = multilineSubmitRef.current;
        if (submitted !== null && !pendingCommandRef.current) {
          const command = segmenter.pendingCommand || submitted;
          const startTime = Date.now();
          pendingCommandRef.current = { command, startTime, fromShell: true };
          setDisplayItems(prev => capDisplayItems([...prev, {
            type: 'command' as const,
            block: {
              id: 'pending', command, output: '', rawOutput: '',
              promptText: segmenter.currentPrompt, startTime, duration: 0,
              isRemote: segmenter.sshSessionActive,
            },
            active: true,
          }]));
        }
      } else {
        window.tai?.pty?.stopEchoPoll?.(ptyId);
        setPasswordPrompt(false);
        // A completed block means the foreground is the shell again, so no
        // raw-mode program can be running — a command boundary, so a stale
        // reading can never strand the surface off `composer`.
        mode.onCommandEnd();
      }
    });

    const cleanupEcho = window.tai?.pty?.onEchoChange?.((evtId: number, e: { echo: boolean; icanon: boolean; passwordPrompt: boolean; interactiveProgram: boolean }) => {
      if (cancelled) return;
      if (evtId !== ptyId) return;
      recorderRef.current.termios(e.icanon, e.echo);
      setPasswordPrompt(e.passwordPrompt);
      // No debounce. It existed to paper over the race between this signal and
      // the two byte-sniffing ones; the resolver settles that race by tier, so
      // delaying the authoritative signal now only delays the correction of a
      // bad guess. Transient raw-mode blips (brew's progress bar) are handled
      // by the restore signal, and no longer cost output — see the
      // provenance-gated retention in _routeChunk.
      mode.onTermios({ icanon: e.icanon, echo: e.echo });
    });

    const cleanupAutoAuth = window.tai?.pty?.onAutoAuth?.((id: number) => {
      if (cancelled) return;
      if (id !== ptyId) return;
      // A cached sudo auto-fill happened in the main process: the termios
      // echo-change widget was suppressed there, but the text-driven
      // BlockSegmenter prompt may still have fired — dismiss it.
      setPasswordPrompt(false);
    });

    const cleanupData = window.tai?.pty?.onData((id: number, data: string) => {
      if (cancelled) return;
      if (id !== ptyId) return;
      recorderRef.current.data(data);
      if (hiddenXtermRef.current) {
        hiddenXtermRef.current.write(data);
      } else {
        segmenterRef.current.feed(data);
      }
    });

    const cleanupResized = window.tai?.pty?.onResized?.((id: number, cols: number, rows: number) => {
      if (cancelled) return;
      if (id !== ptyId) return;
      recorderRef.current.resize(cols, rows);
      segmenterRef.current.onResize(cols, rows);
    });

    return () => {
      cancelled = true;
      cleanupData?.();
      cleanupResized?.();
      cleanupEcho?.();
      cleanupAutoAuth?.();
      if (outputRafId !== null) cancelAnimationFrame(outputRafId);
      segmenter.reset();
      mode.reset();
      recorderRef.current.clear();
      setShellIntegrated(false);
      setSshSessionActive(false);
      setSshSessionTarget(null);
      setShellIntegrationCard(null);
    };
  }, [ptyId, refreshCwd]);

  // An ssh session on a host with no OSC 133 is opaque end to end: no command
  // boundaries, no exit codes, nothing for a block to frame. Declare the hooks
  // gap (which hands the whole pane to the session) and offer to install
  // integration over there. Per-target "don't ask again" lives in localStorage.
  useEffect(() => {
    if (!sshSessionActive || !sshSessionTarget) {
      setShellIntegrationCard(null);
      return;
    }
    // Dismissal silences the OFFER only. It used to return early and skip the
    // probe altogether, which meant saying "don't ask again" also quietly gave
    // up the takeover and left the session wrapped in block chrome forever.
    const dismissed = !!localStorage.getItem(`tai:si:dismissed:${sshSessionTarget}`);
    const declareGap = () => {
      // No remote hooks, so no OSC 133 will ever arrive from this host: every
      // command-boundary and foreground fact for the rest of the session is a
      // guess. Declared as an observation, not as "we are in SSH" — if the
      // host later gains integration the first hook self-heals it.
      applyModeSignal({ kind: 'sourceUnavailable', source: 'hooks' });
      if (!dismissed) setShellIntegrationCard({ target: sshSessionTarget });
    };

    // A host we have already probed and found bare gets the gap declared NOW,
    // before the remote prompt has even painted. Waiting on the round trip
    // wrapped a couple of seconds of block chrome around a session that was
    // never going to be blockable. See isKnownUnintegrated for why acting on a
    // remembered verdict is safe.
    if (isKnownUnintegrated(sshSessionTarget, localStorage)) declareGap();

    let cancelled = false;
    // Probed on every connect regardless, to keep the remembered verdict
    // honest. There is no debounce in front of this: the 2.5s one that used to
    // be here existed to avoid prompting during one-shot `ssh host whoami`,
    // but parseInteractiveSshCommand rejects those outright (a second
    // positional argument means it is not an interactive session), so they
    // never reach this effect in the first place.
    void (async () => {
      const result = await window.tai.shellIntegration.checkRemote(sshSessionTarget);
      if (cancelled) return;
      rememberRemoteProbe(sshSessionTarget, result, localStorage);
      if (!result.installed) declareGap();
    })();
    return () => { cancelled = true; };
  }, [sshSessionActive, sshSessionTarget, applyModeSignal]);

  const handleSaveRecording = useCallback(async () => {
    const jsonl = recorderRef.current.serialize();
    if (!jsonl) return;
    const ok = window.confirm(
      'Save PTY recording?\n\n' +
      'This file contains the raw terminal output of this session verbatim, ' +
      'including anything secret that appeared on screen. It is written only ' +
      'to the location you choose and is never uploaded.',
    );
    if (!ok) return;
    await window.tai?.debug?.saveRecording?.(jsonl, `tai-pty-${ptyId ?? 0}.jsonl`);
  }, [ptyId]);

  // No menu host exists at this component level to attach a "Save PTY
  // recording" action to, so it is exposed as a debug hook on `window`
  // instead of designing new UI chrome for it.
  //
  // Only the visible session claims the hook. Every mounted tab holds its own
  // recorder, so an unconditional assignment is last-writer-wins: with more
  // than one tab open the hook reached an arbitrary session — in practice a
  // background one whose ring buffer is empty, which made the save silently
  // do nothing. The teardown checks identity before deleting, because tab
  // switches mount the incoming session before unmounting the outgoing one
  // and a blind delete would drop the new claim.
  useEffect(() => {
    if (!visible) return;
    const w = window as unknown as Record<string, unknown>;
    w.__taiSaveRecording = handleSaveRecording;
    return () => {
      if (w.__taiSaveRecording === handleSaveRecording) delete w.__taiSaveRecording;
    };
  }, [handleSaveRecording, visible]);

  const executeCommand = useCallback((command: string) => {
    if (ptyId === null) return;
    segmenterRef.current.bootstrapPrompt();
    segmenterRef.current.markCommandSent();
    window.tai?.pty?.write(ptyId, command + '\n');
  }, [ptyId]);

  // displayQuestion: what the AI card shows as the user's question (and what
  // history picks up) when the actual prompt carries framing/context.
  const handleAIRequest = useCallback((prompt: string, displayQuestion?: string) => {
    // Covers the paths that never touch the composer — "Ask AI about this"
    // from a block's context menu, session prompts — as well as a plain submit.
    setSubmitToken(t => t + 1);
    handleInputModeChange('ai');
    const aiId = nextBlockId();
    const aiStartTime = Date.now();
    let gotContent = false;

    const drainQueue = () => {
      if (queuedPromptsRef.current.length > 0) {
        const combined = joinQueuedPrompts(queuedPromptsRef.current);
        setQueuedPrompts([]);
        queuedPromptsRef.current = [];
        handleAIRequestRef.current(combined);
      }
    };

    const fallbackQueueToInput = () => {
      if (queuedPromptsRef.current.length > 0) {
        const combined = joinQueuedPrompts(queuedPromptsRef.current);
        setQueuedPrompts([]);
        queuedPromptsRef.current = [];
        const existing = editValueRef.current;
        setEditValue(existing && existing.trim() ? `${existing}\n\n${combined}` : combined);
      }
    };

    setDisplayItems(prev => capDisplayItems([...prev,
      { type: 'ai' as const, id: aiId, question: displayQuestion ?? prompt, content: '', suggestedCommands: [], streaming: true, remote: eff.isRemote },
    ]));

    const finalize = () => {
      setDisplayItems(prev => {
        const aiItem = prev.find((item): item is DisplayItem & { type: 'ai' } => item.type === 'ai' && item.id === aiId);
        if (!aiItem || aiItem.type !== 'ai') return prev;
        const bashMatches = [...aiItem.content.matchAll(/```(?:bash|sh|shell)\n([\s\S]*?)```/g)];
        if (bashMatches.length === 0) return prev;
        const commands = bashMatches.map(m => m[1].trim());
        return prev.map(item =>
          item.type === 'ai' && item.id === aiId
            ? { ...item, suggestedCommands: commands }
            : item
        );
      });
    };

    let entries: AIEntry[] = [];
    let knownToolIds = new Set<string>();
    let lastTextEntry = '';
    let lastThinkingEntry = '';
    let currentAiId = aiId;
    let needsNewBlock = false;
    // Entries before this index belong to an earlier turn of the same block
    // (the one that ended to wait on a background task) and are never merged into.
    let turnStart = 0;
    // Set once the provider reports it can't run (signed out / CLI missing);
    // the block then offers the fix. Sticky for the turn.
    const turnProvider = providerRef.current.id as AIProvider;
    let setupIssue: SetupIssue | null = null;
    const noteSetupIssue = (issue: SetupIssue | null) => {
      // "Not installed" is the root cause when both show up.
      if (issue && setupIssue !== 'not-installed') setupIssue = issue;
    };

    const updateItem = () => {
      const contentParts = entries.filter(e => e.kind === 'text').map(e => e.text);
      const content = contentParts.join('\n\n');
      const entriesSnapshot = [...entries];
      for (const part of contentParts) noteSetupIssue(setupIssueFromAnswer(part));
      const setup = setupIssue ? { provider: turnProvider, issue: setupIssue } : undefined;
      setDisplayItems(prev => prev.map(item =>
        item.type === 'ai' && item.id === currentAiId
          ? { ...item, content, entries: entriesSnapshot, waitingOn: undefined, setup }
          : item
      ));
    };

    const isRemoteExec = eff.isRemote && eff.exec === 'auto';

    let fullPrompt = prompt;
    const lines: string[] = [];
    if (!preambleSentRef.current) {
      preambleSentRef.current = true;
      lines.push(
        'You are a general-purpose AI terminal assistant.',
        '',
        'Your default mode is as a system-wide helper:',
        '- Answer general questions (tech, trivia, how-tos, troubleshooting, etc.)',
        '- Help with shell commands, system administration, networking, file management',
        '',
        'When the user asks about code or development tasks, shift into developer mode:',
        '- Use tools (Bash, Read, Write, Edit) to actually do the work rather than just explaining',
        '- Run commands yourself instead of just suggesting them',
        '',
        'General guidelines:',
        '- Be concise and direct. Lead with the answer or action.',
        '- When showing commands, use ```bash code blocks.',
        '- Skip pleasantries and unnecessary explanation.',
        '- You have a TerminalHistory tool that retrieves recent commands and output from this terminal session. Use it when the user references previous commands, errors, or output.',
      );

      if (isRemoteExec && eff.sshTarget) {
        lines.push(
          '',
          `REMOTE EXECUTION: You are connected to remote host: ${eff.sshTarget}`,
          'All tool calls (Bash, Read, Write, Edit, Grep, Glob) execute on the remote host, not locally.',
        );
        if (remoteSystemInfoRef.current) {
          lines.push(`Remote system: ${remoteSystemInfoRef.current}`);
        }
      }

    }
    const recent = buildRecentContext(displayItems, lastContextBlockIdRef.current, {
      cwd,
      gitBranch: gitBranchRef.current,
    });
    if (recent.text) {
      lines.push('', recent.text);
    } else {
      lines.push(`Working directory: ${cwd}`);
    }
    lastContextBlockIdRef.current = recent.lastId;
    // Watch mode: AI runs locally but should see the remote session.
    // Runs every turn so the context stays current.
    if (eff.isRemote && eff.exec === 'local' && eff.sshTarget) {
      const remoteOut = displayItems
        .filter((it): it is DisplayItem & { type: 'command' } => it.type === 'command' && !!it.block.isRemote)
        .slice(-5)
        .map(it => `$ ${it.block.command}\n${(it.block.output || '').trim()}`.trim())
        .join('\n\n');
      if (remoteOut.trim()) {
        lines.push(
          '',
          `REMOTE SESSION (observe-only): the user is in an ssh session on ${eff.sshTarget}.`,
          'Recent remote activity follows. Your tools still run locally; help by reading this context.',
          redactSecrets(remoteOut),
        );
      }
    }
    if (lines.length > 0) {
      fullPrompt = `<system>\n${lines.join('\n')}\n</system>\n\n${prompt}`;
    }

    const cleanup = providerRef.current.onMessage((msg: any) => {
      if (msg.type === 'user' && msg.message?.content) {
        const content = Array.isArray(msg.message.content) ? msg.message.content : [];
        for (const block of content) {
          if (block.type === 'tool_result' && block.tool_use_id) {
            const output = typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content.map((c: any) => c.text || '').join('')
                : '';
            const toolEntry = entries.find(
              e => e.kind === 'tool' && e.call?.id === block.tool_use_id
            );
            if (toolEntry && toolEntry.kind === 'tool' && toolEntry.call) {
              toolEntry.call.output = output;
              toolEntry.call.error = block.is_error ? output : undefined;
              updateItem();
            }
          }
        }
      }

      if (msg.type === 'assistant' && msg.message?.content) {
        if (needsNewBlock) {
          needsNewBlock = false;
          currentAiId = nextBlockId();
          entries = [];
          turnStart = 0;
          knownToolIds = new Set<string>();
          lastTextEntry = '';
          lastThinkingEntry = '';
          setDisplayItems(prev => capDisplayItems([...prev, {
            type: 'ai' as const,
            id: currentAiId,
            question: '',
            content: '',
            suggestedCommands: [],
            streaming: true,
            remote: eff.isRemote,
          }]));
          aiBlockIdRef.current = currentAiId;
        }

        const contentBlocks = Array.isArray(msg.message.content) ? msg.message.content : [];
        let hasNewData = false;

        // Reasoning ("thinking") blocks arrive before the text in their own
        // assistant message when summaries are enabled. Surface them as their
        // own entry, ordered ahead of the answer text. Merge deltas the way
        // text does; the SDK marks streamed fragments with block.delta.
        const thinkingParts: string[] = [];
        let thinkingIsDelta = false;
        for (const block of contentBlocks) {
          if (block.type === 'thinking' && block.thinking) {
            thinkingParts.push(block.thinking);
            if (block.delta) thinkingIsDelta = true;
          }
        }
        const thinking = thinkingParts.join('');
        if (thinking && (thinkingIsDelta || thinking !== lastThinkingEntry)) {
          gotContent = true;
          // Deltas extend the entry they are streaming into (the last one);
          // a complete message instead replaces the thinking entry of the
          // current turn, which the answer text may already sit after.
          let lastIdx = entries.length - 1;
          if (!thinkingIsDelta) {
            while (lastIdx >= turnStart && entries[lastIdx].kind === 'text') lastIdx--;
          }
          const lastEntry = lastIdx >= turnStart ? entries[lastIdx] : null;
          if (lastEntry && lastEntry.kind === 'thinking') {
            const updated = thinkingIsDelta ? (lastEntry.text || '') + thinking : thinking;
            lastEntry.text = updated;
            lastThinkingEntry = updated;
          } else {
            entries.push({ kind: 'thinking', text: thinking });
            lastThinkingEntry = thinking;
          }
          hasNewData = true;
        }

        const textParts: string[] = [];
        let isDelta = false;
        for (const block of contentBlocks) {
          if (block.type === 'text' && block.text) {
            textParts.push(block.text);
            if (block.delta) isDelta = true;
          }
        }
        const text = textParts.join('');

        if (text && (isDelta || text !== lastTextEntry)) {
          gotContent = true;
          const lastIdx = entries.length - 1;
          const lastEntry = lastIdx >= turnStart ? entries[lastIdx] : null;
          if (lastEntry && lastEntry.kind === 'text') {
            const updated = isDelta ? (lastEntry.text || '') + text : text;
            lastEntry.text = updated;
            lastTextEntry = updated;
          } else {
            entries.push({ kind: 'text', text });
            lastTextEntry = text;
          }
          hasNewData = true;
        }

        for (const block of contentBlocks) {
          if (block.type === 'tool_use' && block.id && !knownToolIds.has(block.id)) {
            knownToolIds.add(block.id);
            const name = block.name || 'unknown';
            const input = block.input ? JSON.stringify(block.input) : '';
            entries.push({
              kind: 'tool',
              call: { id: block.id, name, input },
            });
            hasNewData = true;
          }
        }

        if (hasNewData) updateItem();
      }

      if (msg.type === 'sudo_prompt' || msg.type === 'sudo_auth') {
        // The sudo item was appended by the always-on listener; later AI text
        // starts a new block below it instead of growing the one above.
        needsNewBlock = true;
        return;
      }
      if (msg.type === 'sudo_resolved') return;
      if (msg.type === 'waiting') {
        // The model's turn ended but a background task will wake it; the block
        // stays open and the wake-up turn continues below what is already there.
        turnStart = entries.length;
        lastTextEntry = '';
        lastThinkingEntry = '';
        const waitingOn = Array.isArray(msg.tasks) ? msg.tasks : [];
        setDisplayItems(prev => prev.map(item =>
          item.type === 'ai' && item.id === currentAiId ? { ...item, waitingOn } : item
        ));
        return;
      }
      if (msg.type === 'approval_needed') {
        setDisplayItems(prev => {
          const updated = prev.map(item =>
            item.type === 'ai' && item.id === currentAiId
              ? { ...item, streaming: false, duration: Date.now() - aiStartTime }
              : item
          );
          return [...updated, {
            type: 'approval' as const,
            id: nextBlockId(),
            toolName: msg.toolName,
            toolUseId: msg.toolUseId,
            command: msg.command || '',
            input: msg.input,
            status: 'pending' as const,
          }];
        });
        needsNewBlock = true;
      }

      if (msg.type === 'remote:connection_failed') {
        const sshErr = detectSshError(msg.error ?? '');
        const hint = sshErr ? `\n\n${sshErr.message}` : '';
        setDisplayItems(prev => capDisplayItems([...prev, {
          type: 'ai' as const,
          id: nextBlockId(),
          question: '',
          content: `**SSH connection failed:** ${msg.error}${hint}\n\nAI commands will run locally. Use key-based SSH auth for remote AI support.`,
          suggestedCommands: [],
          streaming: false,
          entries: [{ kind: 'text' as const, text: `**SSH connection failed:** ${msg.error}${hint}\n\nAI commands will run locally.` }],
        }]));
        return;
      }

      if (msg.type === 'error' && msg.text) {
        gotContent = true;
        const issue = setupIssueFromError(msg.text) ?? (msg.category === 'auth' ? 'signed-out' : null);
        // A CLI that can't authenticate retries and logs every attempt; once
        // the banner names the cause, the repeats only bury it.
        const repeat = issue !== null && setupIssue !== null;
        noteSetupIssue(issue);
        if (repeat) {
          updateItem();
          fallbackQueueToInput();
          return;
        }
        const errorText = `**Error:** ${msg.text}`;
        const lastIdx = entries.length - 1;
        const lastEntry = lastIdx >= 0 ? entries[lastIdx] : null;
        if (lastEntry && lastEntry.kind === 'text') {
          lastEntry.text += '\n\n' + errorText;
        } else {
          entries.push({ kind: 'text', text: errorText });
        }
        lastTextEntry = errorText;
        updateItem();
        fallbackQueueToInput();
        return;
      }

      if (msg.type === 'result') {
        if (msg.result) {
          const text = typeof msg.result === 'string' ? msg.result : '';
          if (text && text !== lastTextEntry) {
            gotContent = true;
            const lastIdx = entries.length - 1;
            const lastEntry = lastIdx >= turnStart ? entries[lastIdx] : null;
            if (lastEntry && lastEntry.kind === 'text') {
              lastEntry.text = text;
            } else {
              entries.push({ kind: 'text', text });
            }
            lastTextEntry = text;
            updateItem();
          }
        }
        return;
      }

      if (msg.type === 'done') {
        refreshUsageRef.current();
        if (!gotContent) {
          setDisplayItems(prev => prev.filter(item => !(item.type === 'ai' && item.id === currentAiId)));
          aiCleanupRef.current = null;
          aiBlockIdRef.current = null;
          if (queuedPromptsRef.current.length === 0) {
            handleInputModeChange('shell');
          }
          cleanup();
          drainQueue();
          return;
        }
        setDisplayItems(prev => prev.map(item =>
          item.type === 'ai' && item.id === currentAiId
            ? { ...item, streaming: false, duration: Date.now() - aiStartTime }
            : item
        ));
        aiCleanupRef.current = null;
        aiBlockIdRef.current = null;
        if (queuedPromptsRef.current.length === 0) {
          handleInputModeChange('shell');
        }
        cleanup();
        finalize();
        window.tai?.notify?.completion({
          kind: 'ai',
          tabId,
          tabLabel: tabLabelRef.current,
          provider: aiProvider,
          duration: Date.now() - aiStartTime,
          summary: lastTextEntry,
        });
        drainQueue();
      }
    });

    aiCleanupRef.current = cleanup;
    aiBlockIdRef.current = aiId;

    // Each provider gets its own model settings; Gemini uses its CLI default.
    const pid = providerRef.current.id;
    if (pid === 'codex') {
      providerRef.current.send(fullPrompt, cwd, trustLevel, codexModel, codexEffort);
    } else {
      const model = pid === 'claude' ? claudeModel : undefined;
      providerRef.current.send(fullPrompt, cwd, trustLevel, model, claudeEffort, claudeShowReasoning);
    }
  }, [cwd, trustLevel, handleInputModeChange, promptInfo, eff, claudeModel, claudeEffort, claudeShowReasoning, codexModel, codexEffort, displayItems]);

  const handleAIRequestRef = useRef(handleAIRequest);
  useEffect(() => {
    handleAIRequestRef.current = handleAIRequest;
  }, [handleAIRequest]);

  // Derived early so handleSubmit can reference it for the shell-submit guard.
  const hasActiveBlock = displayItems.some(item => item.type === 'command' && item.active);

  const handleSubmit = useCallback((value: string) => {
    // Every submit re-pins the block list, whichever mode it lands in.
    setSubmitToken(t => t + 1);
    if (inputMode === 'shell') {
      // When remote-AI is active the composer is unlocked during a foreground
      // command, but shell submits must not write to the PTY mid-command
      // (the running command owns stdin). Block the submit; the user can switch
      // to AI mode to send queries while the foreground command is running.
      if (hasActiveBlock) return;
      const isMultiline = isMultilineCommand(value);
      // Multi-line inputs are sent raw — bash handles each line as a separate
      // command (or as a continuation for heredocs/loops), and each gets its
      // own block via OSC 133 markers. Wrapping in `bash -c '...'` would
      // collapse everything into one block AND pollute the output buffer with
      // PS2 echoes from the outer shell's multi-line readline.
      const display = isMultiline ? value : value.trim();
      const toRun = isMultiline ? value : value.trim();
      const pendingBlock = {
        id: 'pending',
        command: display,
        output: '',
        rawOutput: '',
        promptText: promptInfo?.text ?? '',
        startTime: Date.now(),
        duration: 0,
        isRemote: promptInfo?.isRemote ?? false,
      };
      // Only show a pending placeholder for single-line commands; multi-line
      // would otherwise show one big pending card while N real blocks arrive.
      // Those get a card per command as the shell starts each (onBlockActive).
      multilineSubmitRef.current = isMultiline ? value : null;
      if (!isMultiline) {
        pendingCommandRef.current = { command: display, startTime: Date.now() };
        beginSession(display);
      }
      setDisplayItems(prev => {
        const cleaned = prev.map(item =>
          item.type === 'command' && item.block.id === 'pending'
            ? { ...item, active: false, block: { ...item.block, id: `stale-${Date.now()}` } }
            : item
        );
        if (isMultiline) return cleaned;
        return [...cleaned, { type: 'command' as const, block: pendingBlock, active: true }];
      });
      executeCommand(toRun);
      // Clear stale zero-state so the ghost suggestion isn't retained between
      // commands. The new values will be populated once the next block finalizes.
      setLastFinalizedCmd(undefined);
      setLastFinalizedExit(undefined);
      setEditValue(undefined);
    } else if (aiWorking || isAiActive()) {
      setQueuedPrompts(prev => addQueuedPrompt(prev, value));
      setEditValue('');
    } else {
      handleAIRequest(value);
    }
  }, [inputMode, hasActiveBlock, executeCommand, promptInfo, aiWorking, handleAIRequest, beginSession]);

  const handleAskAI = useCallback((block: import('@/types').SegmentedBlock) => {
    const prompt = `The following command ran:\n\n\`\`\`\n$ ${block.command}\n${block.output}\n\`\`\`\n\nAnalyze this and suggest a fix if needed. If you suggest a command, put it in a \`\`\`bash code block.`;
    handleInputModeChange('ai');
    handleAIRequest(prompt);
  }, [handleAIRequest, handleInputModeChange]);

  const handleCopy = useCallback((text: string) => {
    navigator.clipboard.writeText(text);
  }, []);

  const handleRerun = useCallback((command: string, displayCommand?: string) => {
    const display = displayCommand ?? command;
    const pendingBlock = {
      id: 'pending',
      command: display,
      output: '',
      rawOutput: '',
      promptText: promptInfo?.text ?? '',
      startTime: Date.now(),
      duration: 0,
      isRemote: promptInfo?.isRemote ?? false,
    };
    multilineSubmitRef.current = null;
    pendingCommandRef.current = { command: display, startTime: Date.now() };
    beginSession(display);
    setDisplayItems(prev => capDisplayItems([...prev, { type: 'command' as const, block: pendingBlock, active: true }]));
    executeCommand(command);
  }, [executeCommand, promptInfo, beginSession]);
  useEffect(() => { rerunRef.current = handleRerun; }, [handleRerun]);

  // A provider banner's fix (sign in / install) runs as an ordinary command in
  // this shell, so the user sees the CLI's own login prompts and URLs.
  const handleProviderSetup = useCallback(async (setup: ProviderSetup) => {
    const cmd = await window.tai?.ai?.setupCommand?.(setup.provider, setup.issue);
    if (!cmd) return;
    handleRerun(cmd.command, cmd.display);
  }, [handleRerun]);

  const handleStopAI = useCallback(() => {
    // Always, even with no live turn (a prompt can arrive outside one): cancel
    // pending sudo requests in the main process (a no-op for any the provider
    // stop already dismissed) and clear the fields locally so a dead one never
    // lingers if the broker's notice is late.
    cancelPendingSudoRequests(displayItemsRef.current);
    setDisplayItems(prev => cancelPendingSudo(prev));
    if (aiCleanupRef.current) {
      const blockId = aiBlockIdRef.current;
      providerRef.current.stop();
      if (blockId) {
        setDisplayItems(prev => prev.map(item =>
          item.type === 'ai' && item.id === blockId
            ? { ...item, streaming: false }
            : item
        ));
      }
      aiCleanupRef.current();
      aiCleanupRef.current = null;
      aiBlockIdRef.current = null;
      handleInputModeChange('shell');
    }
    setQueuedPrompts([]);
    queuedPromptsRef.current = [];
  }, [handleInputModeChange]);

  const rememberRemoteAi = useCallback((s: RemoteAiState) => {
    if (s.target) {
      remoteAiMemory.current.set(s.target, {
        mode: s.mode,
        helperInstalled: s.helperInstalled,
        dismissed: s.dismissed,
      });
      // Persist to disk so the setting survives app restarts.
      const obj: Record<string, RememberedHost> = {};
      remoteAiMemory.current.forEach((v, k) => { obj[k] = v; });
      window.tai?.config?.set('remote.rememberedHosts', obj);
    }
  }, []);

  const handleEnableRemoteAi = useCallback(() => {
    setRemoteAi(prev => { const next = enableWatch(prev); rememberRemoteAi(next); return next; });
  }, [rememberRemoteAi]);

  const handleDismissRemoteAi = useCallback(() => {
    setRemoteAi(prev => { const next = dismissOffer(prev); rememberRemoteAi(next); return next; });
  }, [rememberRemoteAi]);

  const handleSetRemoteAiMode = useCallback(async (mode: RemoteAiMode) => {
    if (mode !== 'run') {
      setRemoteAi(prev => { const next = setMode(prev, mode); rememberRemoteAi(next); return next; });
      return;
    }
    const { target, helperInstalled } = remoteAi;
    if (!target) return;
    if (!helperInstalled) {
      setRemoteAi(prev => setInstalling(prev, true));
    }
    try {
      if (!helperInstalled) {
        const res = await window.tai.daemon.check(target);
        if (!res.installed) {
          const r = await window.tai.daemon.install(target);
          if (!r?.success) throw new Error(r?.error || 'daemon install failed');
        }
      }
      await window.tai.ai.setDaemonEnabled(tabId, true);
      setRemoteAi(prev => {
        const base = setInstalling(prev, false);
        const withHelper = setHelperInstalled(base, true);
        const next = setMode(withHelper, 'run');
        rememberRemoteAi(next);
        return next;
      });
    } catch (e: any) {
      setRemoteAi(prev => {
        const next = setError(setInstalling(prev, false), e instanceof Error ? e.message : String(e));
        rememberRemoteAi(next);
        return next;
      });
    }
  }, [tabId, remoteAi, rememberRemoteAi]);

  const handleToolApprove = useCallback((item: DisplayItem & { type: 'approval' }, answers?: Record<string, string>) => {
    if (providerRef.current.id === 'gemini') {
      window.tai.gemini.approve(tabId, item.toolUseId, true);
    } else {
      // AskUserQuestion reads the user's reply back off its own input, so the
      // picks ride along as updatedInput rather than needing a tool result.
      window.tai?.ai?.approve(tabId, item.toolUseId, true, answers ? withAnswers(item.input ?? item.command, answers) : null);
    }
    setDisplayItems(prev => prev.map(di =>
      di.type === 'approval' && di.id === item.id
        ? { ...di, status: 'approved' as const, ...(answers ? { answers } : {}) }
        : di
    ));
  }, [tabId]);

  const handleToolReject = useCallback((item: DisplayItem & { type: 'approval' }) => {
    if (providerRef.current.id === 'gemini') {
      window.tai.gemini.approve(tabId, item.toolUseId, false);
    } else {
      window.tai?.ai?.approve(tabId, item.toolUseId, false);
    }
    setDisplayItems(prev => prev.map(di =>
      di.type === 'approval' && di.id === item.id
        ? { ...di, status: 'rejected' as const }
        : di
    ));
  }, [tabId]);

  // The palette opens from two places — Cmd/Ctrl-K and the top bar's search
  // pill — so its item assembly lives here rather than inside the key handler.
  const openPalette = useCallback(() => {
    const now = Date.now();
    const histItems: PaletteItem[] = Object.values(commandIndex.stats)
      .sort((a, b) => frecency(b, now, cwd) - frecency(a, now, cwd))
      .slice(0, 30)
      .map(s => ({ id: `h:${s.command}`, label: s.command, value: s.command, source: 'history' as const }));
    const cmdItems: PaletteItem[] = getCommandNames().map(name => ({
      id: `c:${name}`, label: name, value: name, source: 'command' as const,
    }));
    const cmdSet = new Set(cmdItems.map(c => c.value));
    const dedupedHist = histItems.filter(h => !cmdSet.has(h.value));
    Promise.resolve(window.tai?.workflows?.get?.() ?? []).then((wfRaw: Workflow[]) => {
      const wfItems: PaletteItem[] = wfRaw.map(w => ({
        id: `w:${w.id}`, label: w.name, value: w.command, source: 'workflow' as const, description: w.description,
      }));
      // Deduplicate history against commands
      setPaletteItems([...wfItems, ...dedupedHist, ...cmdItems]);
      setPaletteOpen(true);
    });
  }, [commandIndex, cwd]);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // Target-aware instead of a blanket interactive-mode bail: the xterm
      // and single-line inputs forward their own keys (double-handling would
      // send two SIGINTs); anywhere else — including during a raw-mode
      // session with focus on the page — the chord must still work, or
      // Ctrl+C appears to need two presses.
      const keyTarget = classifyKeyTarget(e.target);
      if (keyTarget !== 'page') return;

      const isMac = navigator.platform.startsWith('Mac');
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      if (!ctrlOrMeta) return;

      // Copy: Cmd+C (macOS) or Ctrl+Shift+C (Linux/Windows)
      if ((isMac && e.metaKey && e.key === 'c' && !e.shiftKey) ||
          (!isMac && e.ctrlKey && e.key === 'C' && e.shiftKey)) {
        e.preventDefault();
        const selection = window.getSelection()?.toString();
        if (selection) navigator.clipboard.writeText(selection);
        return;
      }

      // Paste: Cmd+V (macOS) or Ctrl+Shift+V (Linux/Windows)
      if ((isMac && e.metaKey && e.key === 'v' && !e.shiftKey) ||
          (!isMac && e.ctrlKey && e.key === 'V' && e.shiftKey)) {
        e.preventDefault();
        navigator.clipboard.readText().then(text => {
          if (text && inputRef.current) inputRef.current.paste(text);
        });
        return;
      }

      // SIGINT: Ctrl+C (all platforms, not Cmd+C on macOS)
      if (e.key === 'c' && e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        handleStopAI();
        if (ptyId !== null) window.tai?.pty?.write(ptyId, '\x03');
      }

      // Cmd/Ctrl-K: open command palette (page-level focus only — not from xterm)
      if (e.key === 'k' && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
        e.preventDefault();
        openPalette();
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('tai:open-palette', openPalette);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('tai:open-palette', openPalette);
    };
  }, [visible, ptyId, handleStopAI, commandIndex, cwd, openPalette]);

  // The one projection from the resolver's state to the interactivity signals
  // every consumer below reads. It lives in a tested pure function rather than
  // inline here: this component has no test file, so an inlined mapping can be
  // broken (all three false strands every TUI on the composer) with tsc clean
  // and the suite green. See inputSignalsFromMode.
  const modeSignals = inputSignalsFromMode(modeState);

  useEffect(() => {
    if (!visible) return;
    const handleFocus = () => {
      if (aiNeedsInput) {
        // HiddenXterm skips its own focus grab while a sudo field is pending
        // (suppressFocus), so hand focus straight to the field, no frame gap.
        focusPendingSudoField(sessionRootRef.current);
        return;
      }
      if (!modeSignals.altScreenVisible && !awaitingInput && !passwordPrompt) inputRef.current?.focus();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [visible, modeSignals.altScreenVisible, awaitingInput, passwordPrompt, aiNeedsInput]);

  const surface = deriveInputSurface({
    ...modeSignals,
    awaitingInput,
    passwordPrompt,
    rootedSession: !!(activeSession?.rooted && hasActiveBlock),
    // `degraded` arrives with the spread above (inputSignalsFromMode). It was
    // the Windows special case: nothing authoritative is reporting for this
    // context, so fall back to the live terminal whenever a command is running
    // rather than stranding the user on the composer. Windows still reaches it
    // — no TermiosPoller is created on win32 (electron/services/pty.ts guards
    // on process.platform), so the 'termios' gap declared in the wiring effect
    // is never cleared and provenance stays 'degraded' for the session.
    //
    // Deliberately hasActiveBlock, not modeState.commandRunning: commandRunning
    // is fed by OSC 133 / shell hooks, and the sessions that reach this line are
    // exactly the ones with no hooks, so the resolver's value is always false
    // precisely where this fallback is the only thing keeping the user able to
    // type.
    commandRunning: hasActiveBlock,
    // An ssh session whose host never sends OSC 133: raw passthrough end to
    // end, so it takes over the pane rather than docking into a card that has
    // no boundaries to draw.
    remoteRaw: isRemoteRawSession({ sshActive: sshSessionActive, hooksGap: modeState.hooksGap }),
  });

  // Session chrome only for genuinely rooted/agent sessions — a quick oneshot
  // that briefly pins (tier1 prompt etc.) keeps its normal prompt header.
  const sessionForCard = activeSession && (activeSession.rooted || activeSession.kind === 'agent')
    ? activeSession
    : null;
  const handleSessionStop = useCallback(() => {
    if (ptyId !== null) window.tai?.pty?.write(ptyId, '\x03');
  }, [ptyId]);
  const handleSessionRestart = useCallback(() => {
    const sess = activeSessionRef.current;
    if (!sess || ptyId === null) return;
    pendingRestartRef.current = sess.command;
    window.tai?.pty?.write(ptyId, '\x03');
  }, [ptyId]);

  const handlePalettePick = useCallback((item: PaletteItem, runNow: boolean) => {
    setPaletteOpen(false);
    const params = parseParams(item.value);
    if (params.length > 0) {
      // Show the param dialog. We need a Workflow-shaped object.
      setWfDialog({ id: item.id, name: item.label, command: item.value, description: item.description });
      return;
    }
    // Insert into composer (paste) or run immediately
    if (runNow) {
      handleSubmit(item.value);
    } else {
      // Call insertValue directly on the TerminalInput imperative ref so that
      // repeated identical picks always update the composer — React 18 batching
      // would collapse a setEditValue(undefined)+setEditValue(same) double-call
      // into a single commit, making the initialValue useEffect a no-op.
      inputRef.current?.insertValue(item.value);
    }
  }, [handleSubmit]);

  const handleWorkflowRun = useCallback((command: string, runNow: boolean) => {
    setWfDialog(null);
    if (runNow) {
      handleSubmit(command);
    } else {
      // Same imperative-ref approach as handlePalettePick: avoids batching issue
      // on repeated identical workflow substitutions.
      inputRef.current?.insertValue(command);
    }
  }, [handleSubmit]);

  // Visibility and surface focus restore; both yield to a pending AI sudo field.
  useSessionFocus({ visible, surface, aiNeedsInput, rootRef: sessionRootRef, composerRef: inputRef, xtermRef: hiddenXtermRef });

  // Welcome-card actions. Each one does exactly what its keybinding does —
  // the card is a second door onto the same room, not a separate feature.
  const handleWelcomeShell = useCallback(() => {
    handleInputModeChange('shell');
    inputRef.current?.focus();
  }, [handleInputModeChange]);

  const handleWelcomeAI = useCallback(() => {
    handleInputModeChange('ai');
    inputRef.current?.focus();
  }, [handleInputModeChange]);

  const handleWelcomePalette = useCallback(() => setPaletteOpen(true), []);

  const isRemote = promptInfo?.isRemote ?? false;
  const sessionHistory = displayItems
    .filter(item => {
      if (item.type === 'command') return item.block.isRemote === isRemote;
      if (item.type === 'ai') return !isRemote;
      return false;
    })
    .map(item => item.type === 'command' ? item.block.command : (item as DisplayItem & { type: 'ai' }).question);
  const baseHistory = isRemote ? remoteHistory : shellHistory;
  const inputHistory = assembleInputHistory(baseHistory, sessionHistory);

  const handleSendInput = useCallback((data: string) => {
    if (ptyId === null) return;
    window.tai?.pty?.write(ptyId, data);
  }, [ptyId]);

  // Stable identity: an inline closure here would defeat memo(CommandBlock)
  // for every card on every session render.
  const handlePasswordDone = useCallback(() => setPasswordPrompt(false), []);

  // Find-in-blocks (Ctrl/Cmd+F) and block navigation (Ctrl/Cmd+Up/Down),
  // visible tab only. (sessionRootRef is declared with the other element refs.)
  const findFlashTimerRef = useRef<number | null>(null);
  const navItemIdRef = useRef<string | null>(null);
  const handleFindNavigate = useCallback((itemId: string) => {
    const el = sessionRootRef.current?.querySelector(`[data-item-id="${itemId}"]`) as HTMLElement | null;
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
    el.classList.add('tai-find-flash');
    if (findFlashTimerRef.current) window.clearTimeout(findFlashTimerRef.current);
    findFlashTimerRef.current = window.setTimeout(() => el.classList.remove('tai-find-flash'), 1200);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        return;
      }
      // Warp-style block jumping: Ctrl/Cmd+Up walks back through command
      // blocks, Ctrl/Cmd+Down walks forward. Reuses the finder's flash.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const els = Array.from(
          sessionRootRef.current?.querySelectorAll('[data-item-id]') ?? [],
        ) as HTMLElement[];
        if (els.length === 0) return;
        e.preventDefault();
        let idx = els.findIndex(el => el.dataset.itemId === navItemIdRef.current);
        if (idx === -1) idx = els.length; // first press starts at the newest block
        idx = e.key === 'ArrowUp' ? Math.max(0, idx - 1) : Math.min(els.length - 1, idx + 1);
        const id = els[idx].dataset.itemId;
        if (!id) return;
        navItemIdRef.current = id;
        handleFindNavigate(id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, handleFindNavigate]);

  // "You are here": the top-most block currently in the viewport, fed to the
  // sidebar outline. Re-observed when the block count changes, since new cards
  // are appended to the DOM the observer was built over.
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const blockCount = displayItems.length;
  useEffect(() => {
    const root = sessionRootRef.current;
    if (!root || !visible || typeof IntersectionObserver === 'undefined') return;
    const els = Array.from(root.querySelectorAll('[data-item-id]')) as HTMLElement[];
    if (els.length === 0) { setCurrentItemId(null); return; }
    const onScreen = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.itemId;
        if (!id) continue;
        if (entry.isIntersecting) onScreen.add(id); else onScreen.delete(id);
      }
      const first = els.find(el => el.dataset.itemId && onScreen.has(el.dataset.itemId));
      setCurrentItemId(first?.dataset.itemId ?? null);
    }, { threshold: 0 });
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, [visible, blockCount]);

  // Publish this tab's block outline for the sidebar. A module store rather
  // than App state: App keeps every tab mounted, so lifting this would
  // re-render every session on every line of output.
  const outline = useMemo(() => buildOutline(displayItems), [displayItems]);
  useEffect(() => {
    publishOutline(tabId, { outline, currentId: currentItemId, navigate: handleFindNavigate });
  }, [tabId, outline, currentItemId, handleFindNavigate]);
  useEffect(() => () => clearOutline(tabId), [tabId]);

  const handleFindClose = useCallback(() => setFindOpen(false), []);

  // Debounced persistence of finished blocks for next-launch restore.
  useEffect(() => {
    const t = window.setTimeout(() => persistBlocks(tabId, displayItems), 500);
    return () => window.clearTimeout(t);
  }, [displayItems, tabId]);

  // Surface-driven: the xterm renders only for `docked` (portaled into the
  // pinned block) and `fullscreen`. Crucially NOT for `tier1` — a password
  // prompt used to claim the input, so the old `|| interactiveMode` formula
  // rendered the fallback xterm over the PasswordPrompt widget and stole its
  // keystrokes (masked dots never updated).
  const showXterm = shouldShowXterm(surface);
  // Whether to offer remote shell integration — a tested pure function rather
  // than an inline JSX condition, which is how the previous one broke silently.
  const offerIntegration = shouldOfferRemoteIntegration({
    offer: shellIntegrationCard,
    hooksGap: modeState.hooksGap,
  });
  const integrationOffer = offerIntegration && shellIntegrationCard ? (
    <ShellIntegrationInstallCard
      target={shellIntegrationCard.target}
      onInstalled={() => { /* Will activate on the user's next reconnect. */ }}
      onDismiss={() => {
        localStorage.setItem(`tai:si:dismissed:${shellIntegrationCard.target}`, '1');
        setShellIntegrationCard(null);
      }}
    />
  ) : null;
  // When remote-AI is active, keep the composer usable during a foreground
  // command (e.g. the interactive ssh) — AI input is out-of-band from the PTY.
  // Shell submits still queue (handled in the submit path); password/awaiting locks stay.
  const remoteAiActive = remoteAi.mode === 'watch' || remoteAi.mode === 'run';
  // The active interactive block (Tier 2 / Tier 1) is pinned to the bottom region.
  const isPinned = pinnedActiveBlock(surface);
  // Tier 3 takeover: the xterm gets the whole session pane. Scrollback is not
  // rendered while it is up — a full-screen program sharing the pane 50/50 with
  // history (both were `flex: 1` siblings) gave neither enough room, and for a
  // raw ssh session it pushed the remote prompt off the bottom edge with no way
  // to scroll to it, since the region is overflow:hidden and xterm owns its own
  // scrollback.
  const takeover = surface === 'fullscreen';
  const showComposer = composerVisible(surface) && !showXterm;
  const blockInputLocked = awaitingInput || passwordPrompt;
  const inputDisabled = blockInputLocked || (hasActiveBlock && !passwordPrompt && !remoteAiActive);
  const activeBodyMode: import('@/types').BlockBodyMode =
    passwordPrompt ? 'password'
    : modeSignals.interactiveMode ? 'interactive'
    : 'output';

  // While docked/tier1/rooted, the trailing active command block is rendered
  // in the bottom-pinned region (Personality 2), not inside the scrolling
  // history. Found by scanning back past trailing AI items: a session side
  // conversation appends 'ai' items after the active command, which must not
  // un-pin the live card.
  let lastActiveCommand: (DisplayItem & { type: 'command' }) | null = null;
  for (let i = displayItems.length - 1; i >= 0; i--) {
    const it = displayItems[i];
    if (it.type === 'command') {
      if (it.active) lastActiveCommand = it;
      break;
    }
    if (it.type !== 'ai') break;
  }
  // Trailing AI items form the session side conversation while a live
  // session exists (pinned card OR a rooted session living in the
  // scrollback): shown in the side panel, hidden from history for the
  // duration (they drop back into the normal stream when the session ends).
  const pinnedBlock = isPinned && lastActiveCommand ? lastActiveCommand : null;
  const sessionInList = !isPinned && !!sessionForCard && !!lastActiveCommand;
  const sideChatItems: Array<DisplayItem & { type: 'ai' }> = [];
  if (pinnedBlock || sessionInList) {
    for (let i = displayItems.length - 1; i >= 0; i--) {
      const it = displayItems[i];
      if (it.type !== 'ai') break;
      sideChatItems.unshift(it);
    }
  }
  const historyItems = (pinnedBlock || sideChatItems.length > 0)
    ? displayItems.filter(i => i !== pinnedBlock && !(sideChatItems as DisplayItem[]).includes(i))
    : displayItems;
  // The pane runs flush to the window edge, so the row hosting it drops its
  // right padding while it is up.
  const sideChatVisible = sideChatOpen && sideChatItems.length > 0;

  const handleSessionAIPrompt = useCallback((text: string) => {
    const sess = activeSessionRef.current;
    const pendingItem = displayItemsRef.current.find(
      (i): i is DisplayItem & { type: 'command' } => i.type === 'command' && i.block.id === 'pending',
    );
    setSideChatOpen(true);
    handleAIRequestRef.current(
      pendingItem ? buildSessionAiPrompt(text, pendingItem.block, sess?.port ?? null) : text,
      text,
    );
  }, []);

  return (
    <div ref={sessionRootRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0, position: 'relative' }}>
      <SudoCacheBadge
        cached={sudoCache.cached}
        flash={sudoCache.flash}
        overTerminal={!showComposer}
        onForget={() => window.tai?.pty?.forgetSecret?.()}
      />
      {findOpen && (
        <BlockFinder
          items={historyItems}
          onClose={handleFindClose}
          onNavigate={handleFindNavigate}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          open={paletteOpen}
          items={paletteItems}
          onPick={handlePalettePick}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {wfDialog && (
        <WorkflowRunDialog
          workflow={wfDialog}
          onRun={handleWorkflowRun}
          onCancel={() => setWfDialog(null)}
        />
      )}
      {!showXterm && daemonCardState?.show && remoteTarget && (
        <DaemonInstallCard
          target={remoteTarget}
          mode={daemonCardState.mode}
          currentVersion={daemonCardState.currentVersion}
          newVersion={daemonCardState.newVersion}
          onInstall={handleDaemonInstall}
          onDismiss={handleDaemonDismiss}
        />
      )}
      {/* The shell-integration offer for a remote host.
          It is deliberately gated on the RESOLVER's observation as well as on
          the SSH timer that raised it: the offer's whole claim is "no hooks
          here", so the moment a hook proves otherwise the gap closes and the
          offer withdraws itself. `hooksGap`, not `degradedReason` — the latter
          reports one gap and prefers 'no-termios', which suppressed this for
          any session that also lacked termios.

          Not extended to local no-integration shells: the only action here is
          shellIntegration.installRemote(target) and a local shell has no
          target, so it would offer a button that cannot work. A local shell
          with no integration is deliberately not declared as a gap either —
          with no hooks locally EVERY command would be degraded, docking the
          input for all of them and coarsening every block. That needs its own
          design, not a reused remote card.

          Rendered here only as the fallback for when there is no live block to
          host it; normally it rides inside the session's own card (see
          `headerNotice` below), because the docked xterm covers this region
          for the entire duration of an ssh session — which is precisely when
          the offer applies. That is how it went unseen for two months. */}
      {integrationOffer && !(isPinned && pinnedBlock) && !takeover && integrationOffer}
      {/* Rooted sessions live in the scrollback: one continuous scroll for
          history + live output. The session side conversation docks as a
          right-hand column beside the whole stream — flush to the frame, the
          way the tab sidebar docks on the left, so no gap here. */}
      {!takeover && (
      <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'stretch' }}>
        <BlockList
          items={historyItems}
          activeBlockId={null}
          awaitingInput={awaitingInput}
          cwd={cwd}
          onCopy={handleCopy}
          onAskAI={handleAskAI}
          onRerun={handleRerun}
          onRunSuggested={(cmd) => {
            const toRun = cmd.includes('\n')
              ? `bash -c '${cmd.replace(/'/g, `'\\''`)}'`
              : cmd;
            aiSuggestedCommands.current.add(toRun);
            handleRerun(toRun, cmd);
          }}
          onProviderSetup={handleProviderSetup}
          onToolApprove={handleToolApprove}
          onToolReject={handleToolReject}
          onStopAI={handleStopAI}
          onSendInput={handleSendInput}
          queuedPrompts={queuedPrompts}
          onEditQueued={handleEditQueued}
          onRemoveQueued={handleRemoveQueued}
          aiProvider={aiProvider}
          activeBodyMode={activeBodyMode}
          ptyId={ptyId ?? undefined}
          onPasswordDone={handlePasswordDone}
          onInteractiveContainerRef={setInteractivePortalTarget}
          sessionRemoteSince={remoteSinceRef.current}
          sessionKind={sessionInList ? sessionForCard?.kind : undefined}
          port={sessionInList ? sessionForCard?.port : undefined}
          onSessionStop={sessionInList ? handleSessionStop : undefined}
          onSessionRestart={sessionInList && sessionForCard?.kind !== 'agent' ? handleSessionRestart : undefined}
          onAIPrompt={sessionInList ? handleSessionAIPrompt : undefined}
          submitToken={submitToken}
          restoredSavedAt={restoredRef.current?.savedAt ?? null}
          onFocusComposer={handleWelcomeShell}
          onStartAI={handleWelcomeAI}
          onOpenPalette={handleWelcomePalette}
          activeHeaderExtra={sessionInList && eff.isRemote && remoteAi.target ? (
            <RemoteAiPill
              view={pillView(remoteAi)}
              onEnable={handleEnableRemoteAi}
              onSetMode={handleSetRemoteAiMode}
              onDismiss={handleDismissRemoteAi}
            />
          ) : undefined}
        />
        {sessionInList && sideChatVisible && (
          <SessionSideChat
            items={sideChatItems}
            onAsk={handleSessionAIPrompt}
            onClose={() => setSideChatOpen(false)}
            onCopy={handleCopy}
            onRunCommand={(cmd) => { aiSuggestedCommands.current.add(cmd); handleRerun(cmd); }}
            onStopAI={handleStopAI}
            aiProvider={aiProvider}
            sessionName={sessionForCard?.command}
            sessionKind={sessionForCard?.kind}
          />
        )}
      </div>
      )}
      {/* The takeover's entire chrome: one bar, plus the integration offer when
          the host has none. No card — a takeover exists because TAI cannot see
          boundaries on that surface, and card padding would be pixels stolen
          from the terminal for a structure that is not there. */}
      {takeover && (
        <>
          <TakeoverBar
            label={sshSessionTarget ?? lastActiveCommand?.block.command ?? 'terminal'}
            tag={sshSessionTarget ? 'raw passthrough' : 'fullscreen'}
            remote={!!sshSessionTarget}
            onStop={sessionForCard ? handleSessionStop : undefined}
            extra={eff.isRemote && remoteAi.target ? (
              <RemoteAiPill
                view={pillView(remoteAi)}
                onEnable={handleEnableRemoteAi}
                onSetMode={handleSetRemoteAiMode}
                onDismiss={handleDismissRemoteAi}
              />
            ) : undefined}
          />
          {integrationOffer}
        </>
      )}
      {/* Stable home for the xterm DOM. HiddenXterm always renders here so its
          xterm.js instance is never disposed/remounted. When alt-screen is active
          and the active card exposes a portal container, we imperatively relocate
          the xterm's outer DOM element into the card, then move it back when the
          card goes away. This preserves xterm's buffer/render state across the
          transition. */}
      <div
        ref={setXtermFallbackEl}
        style={
          showXterm && !interactivePortalTarget
            ? { flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }
            : { position: 'absolute', width: 0, height: 0, overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none' }
        }
      />
      {ptyId !== null && xtermFallbackEl && (
        <HiddenXterm
          ref={hiddenXtermRef}
          ptyId={ptyId}
          visible={showXterm}
          onData={(data) => segmenterRef.current.feed(data)}
          hostEl={(showXterm && interactivePortalTarget) ? interactivePortalTarget : xtermFallbackEl}
          suppressFocus={aiNeedsInput}
        />
      )}
      {/* Password prompt is now rendered inside the active CommandBlock via bodyMode='password'. */}
      {isPinned && pinnedBlock && (
        /* Match the block list's geometry: 14px padding plus the 14px
           scrollbar gutter the list always reserves on the right, so the
           pinned live card's edges line up exactly with history cards.
           Row layout: live card + optional AI side conversation — and when
           that pane is showing it runs flush to the frame like the tab
           sidebar, so the row gives up its right padding. */
        <div style={{
          flexShrink: 0, display: 'flex', alignItems: 'stretch', minHeight: 0, maxHeight: '76vh',
          padding: sideChatVisible ? '0 0 0 14px' : '0 28px 0 14px',
        }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <CommandBlock
            block={pinnedBlock.block}
            active
            isActive
            awaitingInput={awaitingInput}
            cwd={cwd}
            bodyMode={activeBodyMode}
            ptyId={ptyId ?? undefined}
            docked={pinnedActiveBlock(surface)}
            sessionRemote={eff.isRemote}
            remoteHost={sshSessionTarget}
            headerNotice={integrationOffer}
            onCopy={handleCopy}
            onAskAI={handleAskAI}
            onRerun={handleRerun}
            onSendInput={handleSendInput}
            onPasswordDone={handlePasswordDone}
            onInteractiveContainerRef={setInteractivePortalTarget}
            sessionKind={sessionForCard?.kind}
            port={sessionForCard?.port}
            onStop={sessionForCard ? handleSessionStop : undefined}
            onRestart={sessionForCard && sessionForCard.kind !== 'agent' ? handleSessionRestart : undefined}
            onAIPrompt={sessionForCard ? handleSessionAIPrompt : undefined}
            headerExtra={
              eff.isRemote && remoteAi.target ? (
                <RemoteAiPill
                  view={pillView(remoteAi)}
                  onEnable={handleEnableRemoteAi}
                  onSetMode={handleSetRemoteAiMode}
                  onDismiss={handleDismissRemoteAi}
                />
              ) : undefined
            }
          />
          </div>
          {sideChatVisible && (
            <SessionSideChat
              items={sideChatItems}
              onAsk={handleSessionAIPrompt}
              onClose={() => setSideChatOpen(false)}
              onCopy={handleCopy}
              onRunCommand={(cmd) => { aiSuggestedCommands.current.add(cmd); handleRerun(cmd); }}
              onStopAI={handleStopAI}
              aiProvider={aiProvider}
              sessionName={pinnedBlock.block.command}
              sessionKind={sessionForCard?.kind}
            />
          )}
        </div>
      )}
      {showComposer && (
        <div style={{ flexShrink: 0, opacity: inputDisabled ? (blockInputLocked ? 0.3 : 0.5) : 1, pointerEvents: blockInputLocked ? 'none' : 'auto', transition: 'opacity 0.15s', cursor: inputDisabled && !blockInputLocked ? 'not-allowed' : undefined }}>
          <TerminalInput
            ref={inputRef}
            onSubmit={handleSubmit}
            mode={inputMode}
            onModeChange={handleInputModeChange}
            cwd={cwd}
            ptyId={ptyId ?? undefined}
            commandIndex={commandIndex}
            promptInfo={eff.isRemote
              ? { text: promptInfo?.text ?? '', isRemote: true, sshTarget: eff.sshTarget ?? undefined }
              : promptInfo}
            shellIntegrated={shellIntegrated && !sshSessionActive}
            initialValue={editValue}
            disabled={inputDisabled}
            history={inputHistory}
            onClear={() => setDisplayItems([])}
            remoteAiView={pillView(remoteAi)}
            onEnableRemoteAi={handleEnableRemoteAi}
            onSetRemoteAiMode={handleSetRemoteAiMode}
            onDismissRemoteAi={handleDismissRemoteAi}
            aiProvider={aiProvider}
            trustLevel={trustLevel}
            onTrustLevelChange={onTrustLevelChange}
            lastCommand={lastFinalizedCmd}
            lastExitCode={lastFinalizedExit}
            aiNextCommandRefine={aiNextCommandRefine}
            onRequestAiSuggestion={singleShotAi}
            modelChoice={modelChoiceView}
            onModelChoiceChange={setSetting}
            usage={usageSnapshot}
            contextUsage={contextUsage}
          />
        </div>
      )}
      {daemonToast && (
        <div style={{
          position: 'fixed', bottom: 16, right: 16, zIndex: 2500,
          background: 'var(--bg-card)', border: '1px solid var(--border-card)',
          borderRadius: 'var(--r-lg)', padding: '10px 14px', display: 'flex', alignItems: 'center',
          gap: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.4)', fontSize: 13,
          color: 'var(--text-primary)', fontFamily: 'var(--font-sans)', maxWidth: 360,
          animation: 'slideIn 0.2s ease',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
            background: daemonToast.ok ? 'var(--color-success, #4ade80)' : 'var(--color-error, #f87171)' }} />
          {daemonToast.message}
          <button onClick={() => setDaemonToast(null)} style={{
            background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer',
            padding: 2, borderRadius: 'var(--r-sm)', marginLeft: 'auto', display: 'flex',
          }}>✕</button>
        </div>
      )}
    </div>
  );
}
