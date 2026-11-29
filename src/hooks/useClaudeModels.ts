import { useEffect, useState } from 'react';
import type { ClaudeModelOption } from '@/types';

// The Claude models this account/org can actually use. Orgs can restrict
// models and 1M context is gated per org, so the list comes from ai:models
// (derived from ~/.claude.json) rather than being assumed. Fetched once and
// shared by App (stale-setting fallback), Settings and the composer chip.
let pending: Promise<ClaudeModelOption[]> | null = null;

function load(): Promise<ClaudeModelOption[]> {
  if (!pending) {
    const fetcher = window.tai?.ai?.models;
    pending = fetcher
      ? fetcher().then(r => r?.models ?? []).catch(() => [])
      : Promise.resolve([]);
    // An empty list (signed out, no ~/.claude.json yet) is retried next mount.
    pending.then(r => { if (!r.length) pending = null; });
  }
  return pending;
}

export function useClaudeModels(): ClaudeModelOption[] {
  const [models, setModels] = useState<ClaudeModelOption[]>([]);
  useEffect(() => {
    let live = true;
    load().then(r => { if (live && r.length) setModels(r); });
    return () => { live = false; };
  }, []);
  return models;
}
