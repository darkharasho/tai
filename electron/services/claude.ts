import { ipcMain, BrowserWindow, app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { query, AbortError } from '@anthropic-ai/claude-agent-sdk';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { sdkOptions } from './claudeSdkOptions';
import { translateSdkMessage } from './claudeSdkTranslate';
import { ApprovalBridge } from './claudeApprovalBridge';
import { stripLoneSurrogates } from '../../src/utils/sanitizeSurrogates';
import { RemoteSshManager } from './remoteSsh';
import { RemoteDaemonProxy } from './remoteDaemonProxy';
import { generateMcpServerScript, generateMcpConfig } from './mcpRemoteServer';
import { generateHistoryServerScript, generateHistoryMcpConfig } from './mcpHistoryServer';
import { enrichEnv } from './platform';
import { getAvailableClaudeModels } from './claudeModels';
import { createIdleWatchdog } from './idleWatchdog';
import { resolveClaudeExecutable } from './claudeExecutable';
import { classifyProviderError } from '../../src/utils/classifyProviderError';
import { askpassEnvFor, cancelAskpassForKey } from './askpassService';
import { noteClaudeRateLimits } from './usage';
import { BackgroundTaskTracker } from './claudeBackgroundTasks';

const sshManager = new RemoteSshManager();

/** How long to wait for the CLI's wake-up turn after the last background task settles. */
const WAKE_GRACE_MS = 30_000;

// Resolved once: the CLI binary the SDK should spawn. Left null when we can't
// find it, so the SDK falls back to its own lookup.
let cachedExecutable: string | null | undefined;
export function claudeExecutable(): string | null {
  if (cachedExecutable === undefined) {
    let appPath: string | null = null;
    try { appPath = app.getAppPath(); } catch { appPath = null; }
    cachedExecutable = resolveClaudeExecutable({
      exists: fs.existsSync,
      appPath,
      resolve: typeof require !== 'undefined' ? (s) => require.resolve(s) : null,
    });
  }
  return cachedExecutable;
}

/** The SDK's usage call is a control request to the CLI; one per 30s is plenty. */
const SDK_USAGE_MIN_INTERVAL_MS = 30_000;
let lastSdkUsageAt = 0;

/**
 * After a turn: the context window's fill for this tab, and (throttled) the
 * plan rate limits — the SDK reaches them even where the credentials live in
 * the macOS Keychain and the usage service can't read a token. Fire and
 * forget: a failure only means the pill keeps its previous numbers.
 */
function reportTurnUsage(win: BrowserWindow | null, key: string, q: ReturnType<typeof query>) {
  q.getContextUsage().then((u) => {
    if (u && u.maxTokens > 0) {
      safeSend(win, 'ai:message', key, { type: 'context_usage', used: u.totalTokens, total: u.maxTokens });
    }
  }).catch(() => {});
  const now = Date.now();
  if (now - lastSdkUsageAt < SDK_USAGE_MIN_INTERVAL_MS) return;
  lastSdkUsageAt = now;
  q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET().then((u) => {
    if (u?.rate_limits_available && u.rate_limits) noteClaudeRateLimits(u.rate_limits);
  }).catch(() => {});
}

interface ClaudeState {
  /** Pushes the next queued user turn into the live query; null when idle. */
  pushInput: ((m: SDKUserMessage) => void) | null;
  /** Ends the input stream, letting the query finish. */
  endInput: (() => void) | null;
  sessionId: string | null;
  busy: boolean;
  permMode: string | null;
  cwd: string | null;
  remoteTarget: string | null;
  remoteExecMode: 'auto' | 'local';
  approvals: ApprovalBridge;
  abort: AbortController | null;
  daemonProxy: RemoteDaemonProxy | null;
  daemonEnabled: boolean;
  historyFilePath: string | null;
  tempFiles: string[];
}

const claudeStates = new Map<string, ClaudeState>();

function getState(key: string): ClaudeState {
  let state = claudeStates.get(key);
  if (!state) {
    state = {
      pushInput: null, endInput: null, sessionId: null, busy: false,
      permMode: null, cwd: null, remoteTarget: null, remoteExecMode: 'auto',
      approvals: new ApprovalBridge(), abort: null,
      daemonProxy: null, daemonEnabled: false, historyFilePath: null, tempFiles: [],
    };
    claudeStates.set(key, state);
  }
  return state;
}

function safeSend(win: BrowserWindow | null, channel: string, ...args: unknown[]) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  } catch {}
}

function enrichedEnv(): Record<string, string> {
  return enrichEnv();
}

/** Extract a human-readable command string from tool input. */
function toolCommandString(input: Record<string, any>): string {
  // AskUserQuestion nests everything under `questions`, so the generic
  // first-string search below would fall through to the raw JSON blob.
  const question = Array.isArray(input.questions)
    ? input.questions.map((q: any) => q?.question).filter((q: any) => typeof q === 'string' && q).join('\n')
    : '';
  if (question) return question;
  return input.command
    || input.file_path
    || input.path
    || input.pattern
    || input.url
    || input.query
    || Object.values(input).find(v => typeof v === 'string' && v.length > 0)
    || JSON.stringify(input);
}

// Build an MCP server map for the SDK from the temp .cjs server scripts.
// (Same scripts the CLI path used; only the wiring changes.)
function buildMcpServers(state: ClaudeState, key: string): Record<string, any> {
  state.tempFiles = [];
  const tmp = os.tmpdir();
  const safeKey = key.replace(/[^a-z0-9]/gi, '_');
  const historyFilePath = path.join(tmp, `tai-history-${safeKey}.json`);
  state.historyFilePath = historyFilePath;
  if (!fs.existsSync(historyFilePath)) {
    fs.writeFileSync(historyFilePath, '[]', { mode: 0o600 });
    state.tempFiles.push(historyFilePath);
  }
  const historyServerPath = path.join(tmp, `tai-mcp-history-${safeKey}.cjs`);
  fs.writeFileSync(historyServerPath, generateHistoryServerScript(historyFilePath), { mode: 0o755 });
  state.tempFiles.push(historyServerPath);
  const servers: Record<string, any> = { ...(generateHistoryMcpConfig(historyServerPath) as any).mcpServers };

  const isRemoteExec = state.remoteTarget && state.remoteExecMode === 'auto';
  if (isRemoteExec && state.daemonEnabled) {
    const sshConfigPath = path.join(tmp, `tai-ssh-config-${safeKey}`);
    fs.writeFileSync(sshConfigPath, `Include ~/.ssh/config\nBatchMode yes\nStrictHostKeyChecking accept-new\n`, { mode: 0o600 });
    state.tempFiles.push(sshConfigPath);
    const mcpServerPath = path.join(tmp, `tai-mcp-server-${safeKey}.cjs`);
    fs.writeFileSync(mcpServerPath, generateMcpServerScript(state.remoteTarget!, sshConfigPath), { mode: 0o755 });
    state.tempFiles.push(mcpServerPath);
    Object.assign(servers, (generateMcpConfig(mcpServerPath) as any).mcpServers);
  }
  return servers;
}

function startQuery(win: BrowserWindow | null, key: string, firstMessage: string, model: string, effort?: string, showReasoning?: boolean) {
  const state = getState(key);
  const cwd = state.cwd || process.cwd();
  const abort = new AbortController();
  state.abort = abort;
  state.busy = true;

  // --- streaming input queue ---
  const firstMsg: SDKUserMessage = { type: 'user', message: { role: 'user', content: firstMessage }, parent_tool_use_id: null };
  const pending: SDKUserMessage[] = [firstMsg];
  let notify: (() => void) | null = null;
  let ended = false;
  state.endInput = () => { ended = true; notify?.(); };

  async function* inputStream(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (pending.length) yield pending.shift()!;
      if (ended) return;
      await new Promise<void>((r) => { notify = r; });
      notify = null;
    }
  }

  const isRemoteExec = !!(state.remoteTarget && state.remoteExecMode === 'auto');
  const mcpServers = buildMcpServers(state, key);
  const opts = sdkOptions({
    permMode: state.permMode || 'acceptEdits',
    model, cwd, sessionId: state.sessionId, remoteExec: isRemoteExec, mcpServers,
    effort, showReasoning,
  });

  const watchdog = createIdleWatchdog({
    onIdle: () => {
      try { abort.abort(); } catch {}
      if (state.busy) {
        state.busy = false;
        safeSend(win, 'ai:error', key, 'AI provider timed out (no output for 120s).');
        safeSend(win, 'ai:message', key, { type: 'done' });
      }
    },
  });

  const exe = claudeExecutable();

  // Arm before the query exists: a provider that hangs before its first message
  // would otherwise never start the clock, since only the read loop kicks it.
  watchdog.kick();

  // Between turns the CLI is legitimately silent — waiting on the user, or on a
  // background task to wake it — so the idle clock is parked, not left to abort
  // the process (and every background command it owns).
  let parked = false;
  const park = () => { if (!parked) { parked = true; watchdog.pause(); } };
  const unpark = () => { if (parked) { parked = false; watchdog.resume(); } };

  // A foreground command that outlives a few seconds becomes a task too, and the
  // CLI sends nothing until it exits — hashing a disk is not a hang. The Bash
  // tool's own timeout bounds it, so hold the idle clock while any task runs.
  let taskHold = false;
  const syncTaskHold = (running: boolean) => {
    if (running === taskHold) return;
    taskHold = running;
    if (running) watchdog.pause(); else watchdog.resume();
  };

  const tasks = new BackgroundTaskTracker();
  // Every task settled but no wake-up turn started: close the block anyway.
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const clearStall = () => { if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; } };

  const pushInput = (m: SDKUserMessage) => { pending.push(m); notify?.(); };
  state.pushInput = (m) => { clearStall(); unpark(); pushInput(m); };

  let q: ReturnType<typeof query>;
  try {
    q = query({
      prompt: inputStream(),
      options: {
        ...opts,
        ...(exe ? { pathToClaudeCodeExecutable: exe } : {}),
        abortController: abort,
        env: { ...enrichedEnv(), ...askpassEnvFor(key) },
        canUseTool: async (toolName: string, input: Record<string, unknown>, o: { toolUseID: string }) => {
          // History tool is auto-allowed via allowedTools and never reaches here;
          // bypass modes also skip canUseTool. Anything that arrives needs a decision.
          const p = state.approvals.request(o.toolUseID);
          safeSend(win, 'ai:message', key, {
            type: 'approval_needed',
            toolUseId: o.toolUseID,
            toolName,
            command: toolCommandString(input as Record<string, any>),
            input,
          });
          // No SDK output flows while the user reads the approval card, so hold
          // the idle clock rather than time out a perfectly healthy query.
          watchdog.pause();
          try {
            return await p;
          } finally {
            watchdog.resume();
          }
        },
      },
    });
  } catch (err: any) {
    // query() constructs (and spawns) its transport synchronously, so a failure
    // to launch the CLI lands here. Without this the throw escapes the ai:send
    // handler with state.busy still true and no `done` ever reaching the
    // renderer, leaving the block spinning forever.
    watchdog.cancel();
    if (state.abort === abort) {
      state.busy = false;
      state.pushInput = null;
      state.endInput = null;
      state.abort = null;
      state.approvals.clear();
    }
    const text = err?.message || String(err);
    const { category } = classifyProviderError(text);
    safeSend(win, 'ai:error', key, text, category);
    safeSend(win, 'ai:message', key, { type: 'done' });
    return;
  }

  (async () => {
    try {
      for await (const msg of q) {
        const type = (msg as any).type;
        // Only turn activity ends a park; task bookkeeping for a still-running
        // task must not restart the clock with no turn to follow it.
        if (type === 'assistant' || type === 'user' || type === 'stream_event') {
          clearStall();
          unpark();
        }
        watchdog.kick();
        if ((msg as any).session_id) state.sessionId = (msg as any).session_id;
        for (const env of tasks.process(msg, translateSdkMessage(msg))) safeSend(win, 'ai:message', key, env);
        syncTaskHold(tasks.runningCount > 0);
        if (type === 'result') {
          park();
          reportTurnUsage(win, key, q);
        }
        if (tasks.awaitingWake && !stallTimer) {
          stallTimer = setTimeout(() => {
            stallTimer = null;
            for (const env of tasks.finish()) safeSend(win, 'ai:message', key, env);
          }, WAKE_GRACE_MS);
        }
      }
    } catch (err: any) {
      if (!(err instanceof AbortError) && err?.name !== 'AbortError') {
        const text = err?.message || String(err);
        const { category } = classifyProviderError(text);
        safeSend(win, 'ai:error', key, text, category);
        tasks.finish();
        safeSend(win, 'ai:message', key, { type: 'done' });
      }
    } finally {
      watchdog.cancel();
      clearStall();
      // The CLI exited mid-wait on its own: the renderer is still owed a done.
      // ai:stop already sent one and cleared busy, and a newer query on this key
      // must not receive a stray done.
      const owed = tasks.finish();
      if (state.abort === abort && state.busy) for (const env of owed) safeSend(win, 'ai:message', key, env);
      if (state.abort === abort) {   // only the active query clears shared state
        state.busy = false;
        state.pushInput = null;
        state.endInput = null;
        state.abort = null;
        state.approvals.clear();
      }
    }
  })();
}

export function setupClaudeService(getWindow: () => BrowserWindow | null) {
  ipcMain.handle('ai:setDaemonEnabled', async (_event, key: string, enabled: boolean) => {
    const state = getState(key);
    const win = getWindow();
    console.log(`[daemon] setDaemonEnabled key=${key} enabled=${enabled} remoteTarget=${state.remoteTarget}`);

    if (enabled && state.remoteTarget) {
      if (!state.daemonProxy) {
        state.daemonProxy = new RemoteDaemonProxy(state.remoteTarget);
        state.daemonProxy.setOnDisconnect(() => {
          state.daemonEnabled = false;
          safeSend(win, 'ai:message', key, { type: 'remote:daemon_disconnected' });
        });
      }
      try {
        await state.daemonProxy.connect();
        state.daemonEnabled = true;
        console.log(`[daemon] connected successfully to ${state.remoteTarget}`);
        let systemInfo = '';
        try {
          const infoResult = await state.daemonProxy.executeTool('Bash', {
            command: "uname -srm; cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2 | tr -d '\"'",
          });
          if (!infoResult.isError) systemInfo = infoResult.output.trim();
        } catch {}
        console.log(`[daemon] remote system info: ${systemInfo}`);
        safeSend(win, 'ai:message', key, { type: 'remote:daemon_connected', systemInfo });
      } catch (err: any) {
        state.daemonProxy = null;
        state.daemonEnabled = false;
        console.log(`[daemon] connect failed: ${err.message}`);
        safeSend(win, 'ai:message', key, { type: 'remote:daemon_connect_failed', error: err.message });
      }
    } else {
      state.daemonProxy?.disconnect();
      state.daemonProxy = null;
      state.daemonEnabled = false;
    }
    return state.daemonEnabled;
  });

  // ai:models — which Claude models this account/org can actually use (org
  // allow-lists and 1M gating vary), derived from the CLI cache in ~/.claude.json
  // rather than hardcoded. Falls back to the built-in set when not logged in.
  ipcMain.handle('ai:models', () => getAvailableClaudeModels());

  ipcMain.handle('ai:send', (_event, key: string, cwd: string, message: string, permMode: string, model: string, effort?: string, showReasoning?: boolean) => {
    const win = getWindow();
    const state = getState(key);
    state.cwd = cwd;
    // The message embeds terminal-derived context (recent output, remote
    // session text). That output can contain unpaired UTF-16 surrogates (mis-
    // decoded PTY bytes, or an emoji split by a .slice truncation), which make
    // the API request body invalid JSON ("no low surrogate in string"). Strip
    // them before the text reaches the SDK / API.
    const safeMessage = stripLoneSurrogates(message);
    // A permission-mode change requires a fresh query (it's a query-create option).
    const permChanged = state.permMode !== null && state.permMode !== permMode;
    state.permMode = permMode;

    if (state.busy && state.pushInput && !permChanged) {
      // Continue the live conversation with another user turn.
      state.pushInput({ type: 'user', message: { role: 'user', content: safeMessage }, parent_tool_use_id: null });
      return;
    }
    if (state.busy && state.abort) {
      // Permission mode changed mid-flight — end the old query and start fresh.
      state.approvals.clear();
      try { state.abort.abort(); } catch {}
    }
    startQuery(win, key, safeMessage, model, effort, showReasoning);
  });

  ipcMain.on('ai:cancel', (_event, key: string) => {
    cancelAskpassForKey(key);
    const state = getState(key);
    state.approvals.clear();
    try { state.abort?.abort(); } catch {}
  });

  ipcMain.on('ai:stop', (_event, key: string) => {
    cancelAskpassForKey(key);
    const win = getWindow();
    const state = getState(key);
    state.approvals.clear();
    state.endInput?.();
    try { state.abort?.abort(); } catch {}
    if (state.busy) {
      state.busy = false;
      safeSend(win, 'ai:message', key, { type: 'done' });
    }
  });

  // Receive terminal history snapshots from the renderer and persist to the
  // temp file that the MCP history server reads from.
  ipcMain.on('ai:updateHistory', (_event, key: string, entries: Array<{ command: string; output: string; exitCode?: number; cwd?: string; gitBranch?: string | null; durationMs?: number; timestamp?: number }>) => {
    const state = getState(key);
    if (state.historyFilePath) {
      try {
        // The MCP history tool feeds these entries back to the model, so the
        // command/output strings must be valid JSON — strip any unpaired
        // surrogates from terminal output before persisting.
        const safe = entries.map((e) => ({
          ...e,
          command: stripLoneSurrogates(e.command ?? ''),
          output: stripLoneSurrogates(e.output ?? ''),
        }));
        fs.writeFileSync(state.historyFilePath, JSON.stringify(safe), { mode: 0o600 });
      } catch {}
    }
  });

  ipcMain.handle('ai:approve', async (
    _event,
    key: string,
    toolUseId: string,
    approved: boolean,
    updatedInput?: Record<string, unknown> | null,
  ) => {
    const state = getState(key);
    return state.approvals.resolve(toolUseId, approved, updatedInput);
  });

  ipcMain.handle('ai:setRemoteTarget', (_event, key: string, target: string | null, mode: string) => {
    console.log(`[daemon] setRemoteTarget key=${key} target=${target} mode=${mode}`);
    const state = getState(key);
    const wasRemote = state.remoteTarget && state.remoteExecMode === 'auto';
    state.remoteTarget = target;
    state.remoteExecMode = mode as 'auto' | 'local';
    const isRemote = state.remoteTarget && state.remoteExecMode === 'auto';

    if (wasRemote !== isRemote && state.abort) {
      state.approvals.clear();
      try { state.abort.abort(); } catch {}
      state.abort = null;
      state.sessionId = null;
      state.busy = false;
      state.pushInput = null;
      state.endInput = null;
      safeSend(getWindow(), 'ai:message', key, { type: 'done' });
    }

    if (!target) {
      sshManager.disconnect(key);
    }
    return true;
  });
}

export function destroyAllClaude() {
  for (const state of claudeStates.values()) {
    try { state.approvals.clear(); } catch {}
    try { state.abort?.abort(); } catch {}
    state.busy = false;
    state.daemonProxy?.disconnect();
    for (const f of state.tempFiles) { try { fs.unlinkSync(f); } catch {} }
  }
  claudeStates.clear();
  sshManager.destroyAll();
}
