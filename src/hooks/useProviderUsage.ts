import { useCallback, useEffect, useState } from 'react';
import type { AIProvider } from '@/types';
import type { UsageSnapshot } from '@/utils/usageLimits';

const POLL_MS = 60_000;

/**
 * Plan usage for the active provider. Asks on mount and every minute while
 * enabled (the main process caches, so this is cheap), takes pushed updates
 * (the SDK's post-turn numbers), and `refresh()` asks again after a turn.
 * Gemini has no usage source: always null.
 */
export function useProviderUsage(provider: AIProvider, enabled: boolean): { snapshot: UsageSnapshot | null; refresh: () => void } {
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const supported = provider === 'claude' || provider === 'codex';

  const fetchNow = useCallback((force: boolean) => {
    if (!supported) return;
    window.tai?.usage?.get(provider, force).then((s) => {
      // An older answer must not overwrite a newer pushed snapshot.
      if (s && s.provider === provider) setSnapshot(prev => (prev && prev.provider === provider && prev.fetchedAt > s.fetchedAt ? prev : s));
    }).catch(() => {});
  }, [provider, supported]);

  useEffect(() => {
    setSnapshot(null);
    if (!supported || !enabled) return;
    fetchNow(false);
    const t = setInterval(() => fetchNow(false), POLL_MS);
    const off = window.tai?.usage?.onUpdate((s) => { if (s.provider === provider) setSnapshot(s); });
    return () => { clearInterval(t); off?.(); };
  }, [provider, supported, enabled, fetchNow]);

  const refresh = useCallback(() => fetchNow(true), [fetchNow]);
  return { snapshot: supported ? snapshot : null, refresh };
}
