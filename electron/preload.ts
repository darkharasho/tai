import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('tai', {
  pty: {
    create: (cwd: string) => ipcRenderer.invoke('pty:create', cwd),
    write: (id: number, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: number, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: number) => ipcRenderer.send('pty:kill', id),
    getProcess: (id: number) => ipcRenderer.invoke('pty:getProcess', id),
    getCwd: (id: number) => ipcRenderer.invoke('pty:getCwd', id),
    isAwaitingInput: (id: number) => ipcRenderer.invoke('pty:isAwaitingInput', id),
    tabComplete: (text: string, cwd: string, ptyId?: number) => ipcRenderer.invoke('pty:tabComplete', text, cwd, ptyId),
    getShellHistory: (count: number) => ipcRenderer.invoke('pty:getShellHistory', count),
    getRemoteShellHistory: (target: string, count: number) => ipcRenderer.invoke('pty:getRemoteShellHistory', target, count),
    onData: (callback: (id: number, data: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, id: number, data: string) => callback(id, data);
      ipcRenderer.on('pty:data', listener);
      return () => ipcRenderer.removeListener('pty:data', listener);
    },
    onResized: (callback: (id: number, cols: number, rows: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, id: number, cols: number, rows: number) =>
        callback(id, cols, rows);
      ipcRenderer.on('pty:resized', listener);
      return () => ipcRenderer.removeListener('pty:resized', listener);
    },
    dataAck: (id: number, bytes: number) => ipcRenderer.send('pty:data-ack', id, bytes),
    startEchoPoll: (id: number) => ipcRenderer.send('pty:start-echo-poll', id),
    stopEchoPoll: (id: number) => ipcRenderer.send('pty:stop-echo-poll', id),
    onEchoChange: (callback: (id: number, e: { echo: boolean; icanon: boolean; passwordPrompt: boolean; interactiveProgram: boolean }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, id: number, e: { echo: boolean; icanon: boolean; passwordPrompt: boolean; interactiveProgram: boolean }) =>
        callback(id, e);
      ipcRenderer.on('pty:echo-change', listener);
      return () => ipcRenderer.removeListener('pty:echo-change', listener);
    },
    rememberSecret: (secret: string) => ipcRenderer.send('pty:remember-secret', secret),
    forgetSecret: () => ipcRenderer.send('pty:forget-secret'),
    onAutoAuth: (callback: (id: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, id: number) => callback(id);
      ipcRenderer.on('pty:auto-auth', listener);
      return () => ipcRenderer.removeListener('pty:auto-auth', listener);
    },
    onSecretState: (callback: (cached: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, cached: boolean) => callback(cached);
      ipcRenderer.on('pty:secret-state', listener);
      return () => ipcRenderer.removeListener('pty:secret-state', listener);
    },
  },
  debug: {
    saveRecording: (jsonl: string, filename: string) =>
      ipcRenderer.invoke('debug:save-recording', jsonl, filename),
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
      ipcRenderer.on('window:maximized-change', listener);
      return () => ipcRenderer.removeListener('window:maximized-change', listener);
    },
  },
  ai: {
    send: (key: string, cwd: string, message: string, permMode: string, model: string, effort?: string, showReasoning?: boolean) =>
      ipcRenderer.invoke('ai:send', key, cwd, message, permMode, model, effort, showReasoning),
    cancel: (key: string) => ipcRenderer.send('ai:cancel', key),
    stop: (key: string) => ipcRenderer.send('ai:stop', key),
    updateHistory: (key: string, entries: Array<{ command: string; output: string; exitCode?: number; cwd?: string; gitBranch?: string | null; durationMs?: number; timestamp?: number }>) =>
      ipcRenderer.send('ai:updateHistory', key, entries),
    approve: (key: string, toolUseId: string, approved: boolean, updatedInput?: Record<string, unknown> | null) =>
      ipcRenderer.invoke('ai:approve', key, toolUseId, approved, updatedInput),
    sudoAnswer: (requestId: string, secret: string, remember: boolean) =>
      ipcRenderer.send('ai:sudo-answer', requestId, secret, remember),
    sudoCancel: (requestId: string) => ipcRenderer.send('ai:sudo-cancel', requestId),
    onMessage: (key: string, callback: (msg: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, msgKey: string, msg: any) => {
        if (msgKey === key) callback(msg);
      };
      ipcRenderer.on('ai:message', listener);
      return () => ipcRenderer.removeListener('ai:message', listener);
    },
    onError: (key: string, callback: (error: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, errKey: string, error: string) => {
        if (errKey === key) callback(error);
      };
      ipcRenderer.on('ai:error', listener);
      return () => ipcRenderer.removeListener('ai:error', listener);
    },
    setRemoteTarget: (key: string, target: string | null, mode: string) =>
      ipcRenderer.invoke('ai:setRemoteTarget', key, target, mode),
    setDaemonEnabled: (key: string, enabled: boolean) =>
      ipcRenderer.invoke('ai:setDaemonEnabled', key, enabled),
    models: () => ipcRenderer.invoke('ai:models'),
    setupCommand: (provider: string, issue: string): Promise<{ command: string; display: string } | null> =>
      ipcRenderer.invoke('ai:setupCommand', provider, issue),
  },
  usage: {
    get: (provider: string, force?: boolean) => ipcRenderer.invoke('usage:get', provider, force),
    onUpdate: (callback: (snapshot: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: any) => callback(snapshot);
      ipcRenderer.on('usage:update', listener);
      return () => ipcRenderer.removeListener('usage:update', listener);
    },
  },
  git: {
    branch: (cwd: string): Promise<string | null> => ipcRenderer.invoke('git:branch', cwd),
    status: (cwd: string): Promise<{ branch: string | null; dirty: number }> =>
      ipcRenderer.invoke('git:status', cwd),
  },
  codex: {
    send: (key: string, cwd: string, message: string, permMode: string, model: string, effort?: string) =>
      ipcRenderer.invoke('codex:send', key, cwd, message, permMode, model, effort),
    models: () => ipcRenderer.invoke('codex:models'),
    stop: (key: string) => ipcRenderer.send('codex:stop', key),
    setSessionId: (key: string, sessionId: string | undefined) =>
      ipcRenderer.send('codex:setSessionId', key, sessionId),
  },
  gemini: {
    send: (key: string, cwd: string, message: string, approvalMode: string, model: string) =>
      ipcRenderer.invoke('gemini:send', key, cwd, message, approvalMode, model),
    stop: (key: string) => ipcRenderer.send('gemini:stop', key),
    approve: (key: string, toolUseId: string, approved: boolean) =>
      ipcRenderer.invoke('gemini:approve', key, toolUseId, approved),
    setSessionId: (key: string, sessionId: string | undefined) =>
      ipcRenderer.send('gemini:setSessionId', key, sessionId),
  },
  system: {
    getHostname: () => ipcRenderer.invoke('system:hostname'),
    platform: process.platform,
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
    pathBinaries: () => ipcRenderer.invoke('shell:pathBinaries'),
  },
  notify: {
    setActiveTab: (tabId: string) => ipcRenderer.send('notify:setActiveTab', tabId),
    completion: (info: {
      kind: 'command' | 'ai';
      tabId: string;
      tabLabel?: string;
      provider?: string;
      command?: string;
      duration?: number;
      summary?: string;
    }) => ipcRenderer.send('notify:completion', info),
  },
  daemon: {
    check: (target: string) => ipcRenderer.invoke('tai:daemon:check', target),
    install: (target: string) => ipcRenderer.invoke('tai:daemon:install', target),
  },
  shellIntegration: {
    checkRemote: (target: string) => ipcRenderer.invoke('shellIntegration:checkRemote', target),
    installRemote: (target: string) => ipcRenderer.invoke('shellIntegration:installRemote', target),
  },
  commandIndex: {
    get: () => ipcRenderer.invoke('commandIndex:get'),
    ingest: (entries: any[]) => ipcRenderer.send('commandIndex:ingest', entries),
    flush: () => ipcRenderer.send('commandIndex:flush'),
  },
  workflows: {
    get: () => ipcRenderer.invoke('workflows:get'),
    set: (list: any[]) => ipcRenderer.send('workflows:set', list),
  },
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (key: string, value: any) => ipcRenderer.invoke('config:set', key, value),
    onChanged: (callback: (config: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, config: any) => callback(config);
      ipcRenderer.on('config:changed', listener);
      return () => ipcRenderer.removeListener('config:changed', listener);
    },
  },
  update: {
    check: () => ipcRenderer.send('update:check'),
    install: () => ipcRenderer.send('update:install'),
    getVersion: () => ipcRenderer.invoke('update:getVersion'),
    onStatus: (callback: (status: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: string) => callback(status);
      ipcRenderer.on('update:status', listener);
      return () => ipcRenderer.removeListener('update:status', listener);
    },
    onAvailable: (callback: (info: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
      ipcRenderer.on('update:available', listener);
      return () => ipcRenderer.removeListener('update:available', listener);
    },
    onProgress: (callback: (progress: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: any) => callback(progress);
      ipcRenderer.on('update:progress', listener);
      return () => ipcRenderer.removeListener('update:progress', listener);
    },
    onDownloaded: (callback: (info: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, info: any) => callback(info);
      ipcRenderer.on('update:downloaded', listener);
      return () => ipcRenderer.removeListener('update:downloaded', listener);
    },
    onError: (callback: (err: any) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, err: any) => callback(err);
      ipcRenderer.on('update:error', listener);
      return () => ipcRenderer.removeListener('update:error', listener);
    },
  },
});
