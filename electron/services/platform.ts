import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const isWindows = process.platform === 'win32';

function versionKey(v: string): number[] {
  return v.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
}

/** nvm version directory names, newest first ("v24.22.3" before "v24.13.0"). */
export function sortNvmVersionsDesc(versions: string[]): string[] {
  return [...versions].sort((a, b) => {
    const ka = versionKey(a), kb = versionKey(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const d = (kb[i] ?? 0) - (ka[i] ?? 0);
      if (d) return d;
    }
    return 0;
  });
}

function collectNvmBins(home: string): string[] {
  const bins: string[] = [];
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  if (!fs.existsSync(nvmDir)) return bins;
  try {
    for (const v of sortNvmVersionsDesc(fs.readdirSync(nvmDir))) {
      bins.push(path.join(nvmDir, v, isWindows ? '' : 'bin'));
    }
  } catch { /* ignore */ }
  return bins;
}

const NVM_BIN = /[\\/]\.nvm[\\/]versions[\\/]node[\\/]/;

/**
 * PATH with the extra tool directories merged in. Extras go in front — a GUI
 * launch gets a bare PATH, and these are where the CLIs actually live — except
 * other nvm versions when PATH already names one: that is the version the user
 * chose, and an older install's `codex` must not shadow it.
 */
export function mergeExtraPaths(currentPath: string, extras: string[], delim: string): string {
  const existing = new Set(currentPath.split(delim).filter(Boolean));
  const additions = extras.filter(p => p && !existing.has(p));
  const userPickedNvm = [...existing].some(p => NVM_BIN.test(p));
  const front = userPickedNvm ? additions.filter(p => !NVM_BIN.test(p)) : additions;
  const back = userPickedNvm ? additions.filter(p => NVM_BIN.test(p)) : [];
  return [...front, ...(currentPath ? [currentPath] : []), ...back].join(delim);
}

export function platformExtraPaths(): string[] {
  const home = os.homedir();
  const extras: string[] = [];

  if (isWindows) {
    const appData = process.env.APPDATA;
    if (appData) extras.push(path.join(appData, 'npm'));
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      extras.push(path.join(localAppData, 'Programs', 'Python', 'Scripts'));
      extras.push(path.join(localAppData, 'Microsoft', 'WindowsApps'));
    }
    const scoopShims = path.join(home, 'scoop', 'shims');
    if (fs.existsSync(scoopShims)) extras.push(scoopShims);
  } else {
    extras.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.volta', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
    );
  }

  extras.push(...collectNvmBins(home));
  return extras;
}

export function enrichEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  const currentPath = env.PATH || env.Path || '';
  const merged = mergeExtraPaths(currentPath, platformExtraPaths(), path.delimiter);
  if (merged !== currentPath) env.PATH = merged;
  return env;
}

export function resolveBinary(name: string, env: Record<string, string>): string {
  if (!isWindows) return name;
  const exts = ['.cmd', '.exe', '.bat', '.ps1', ''];
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch { /* ignore */ }
    }
  }
  return name;
}
