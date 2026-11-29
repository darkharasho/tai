declare global {
  interface Window {
    tai: {
      pty: {
        create: (cwd: string) => Promise<number>;
        write: (id: number, data: string) => void;
        resize: (id: number, cols: number, rows: number) => void;
        kill: (id: number) => void;
        getProcess: (id: number) => Promise<string | null>;
        getCwd: (id: number) => Promise<string | null>;
        isAwaitingInput: (id: number) => Promise<boolean>;
        tabComplete: (text: string, cwd: string, ptyId?: number) => Promise<string[]>;
        getShellHistory: (count: number) => Promise<string[]>;
        getRemoteShellHistory: (target: string, count: number) => Promise<string[]>;
        onData: (callback: (id: number, data: string) => void) => () => void;
        onResized: (callback: (id: number, cols: number, rows: number) => void) => () => void;
        dataAck: (id: number, bytes: number) => void;
        startEchoPoll: (id: number) => void;
        stopEchoPoll: (id: number) => void;
        onEchoChange: (callback: (id: number, e: { echo: boolean; icanon: boolean; passwordPrompt: boolean; interactiveProgram: boolean }) => void) => () => void;
        rememberSecret: (secret: string) => void;
        forgetSecret: () => void;
        onAutoAuth: (callback: (id: number) => void) => () => void;
        onSecretState: (callback: (cached: boolean) => void) => () => void;
      };
      debug?: {
        saveRecording?: (jsonl: string, filename: string) => Promise<string | null>;
      };
      window: {
        minimize: () => void;
        maximize: () => void;
        close: () => void;
        onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
      };
      ai: {
        send: (key: string, cwd: string, message: string, permMode: string, model: string, effort?: string, showReasoning?: boolean) => Promise<boolean>;
        cancel: (key: string) => void;
        stop: (key: string) => void;
        updateHistory: (key: string, entries: Array<{ command: string; output: string; exitCode?: number; cwd?: string; gitBranch?: string | null; durationMs?: number; timestamp?: number }>) => void;
        approve: (key: string, toolUseId: string, approved: boolean, updatedInput?: Record<string, unknown> | null) => Promise<boolean>;
        sudoAnswer?: (requestId: string, secret: string, remember: boolean) => void;
        sudoCancel?: (requestId: string) => void;
        onMessage: (key: string, callback: (msg: any) => void) => () => void;
        onError: (key: string, callback: (error: string) => void) => () => void;
        setRemoteTarget: (key: string, target: string | null, mode: string) => Promise<boolean>;
        setDaemonEnabled: (key: string, enabled: boolean) => Promise<boolean>;
        models: () => Promise<{ models: import('../types').ClaudeModelOption[]; detected: boolean }>;
        setupCommand?: (provider: string, issue: string) => Promise<{ command: string; display: string } | null>;
      };
      usage?: {
        get: (provider: string, force?: boolean) => Promise<import('../utils/usageLimits').UsageSnapshot | null>;
        onUpdate: (callback: (snapshot: import('../utils/usageLimits').UsageSnapshot) => void) => () => void;
      };
      git: {
        branch: (cwd: string) => Promise<string | null>;
        status: (cwd: string) => Promise<{ branch: string | null; dirty: number }>;
      };
      daemon: {
        check: (target: string) => Promise<{ installed: boolean; version?: string }>;
        install: (target: string) => Promise<{ success: boolean; error?: string }>;
      };
      shellIntegration: {
        checkRemote: (target: string) => Promise<{ installed: boolean; reachable: boolean }>;
        installRemote: (target: string) => Promise<{ ok: boolean; error?: string }>;
      };
      codex: {
        send: (key: string, cwd: string, message: string, permMode: string, model: string, effort?: string) => Promise<boolean>;
        models: () => Promise<{ models: import('../types').CodexModelOption[]; configModel: string | null; detected: boolean }>;
        stop: (key: string) => void;
        setSessionId: (key: string, sessionId: string | undefined) => void;
      };
      gemini: {
        send: (key: string, cwd: string, message: string, approvalMode: string, model: string) => Promise<boolean>;
        stop: (key: string) => void;
        approve: (key: string, toolUseId: string, approved: boolean) => Promise<boolean>;
        setSessionId: (key: string, sessionId: string | undefined) => void;
      };
      system: {
        getHostname: () => Promise<string>;
        platform: string;
      };
      shell: {
        openExternal: (url: string) => Promise<boolean>;
        pathBinaries: () => Promise<string[]>;
      };
      notify: {
        setActiveTab: (tabId: string) => void;
        completion: (info: {
          kind: 'command' | 'ai';
          tabId: string;
          tabLabel?: string;
          provider?: string;
          command?: string;
          duration?: number;
          summary?: string;
        }) => void;
      };
      commandIndex: {
        get: () => Promise<import('@/utils/commandIndex').CommandIndex>;
        ingest: (entries: import('@/utils/commandIndex').IngestEntry[]) => void;
        flush: () => void;
      };
      workflows: {
        get: () => Promise<import('@/utils/workflows').Workflow[]>;
        set: (list: import('@/utils/workflows').Workflow[]) => void;
      };
      config: {
        get: () => Promise<Record<string, any>>;
        set: (key: string, value: any) => Promise<Record<string, any>>;
        onChanged: (callback: (config: any) => void) => () => void;
      };
      update: {
        check: () => void;
        install: () => void;
        getVersion: () => Promise<string>;
        onStatus: (callback: (status: string) => void) => () => void;
        onAvailable: (callback: (info: any) => void) => () => void;
        onProgress: (callback: (progress: any) => void) => () => void;
        onDownloaded: (callback: (info: any) => void) => () => void;
        onError: (callback: (err: any) => void) => () => void;
      };
    };
  }
}

export {};
