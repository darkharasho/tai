import { describe, it, expect } from 'vitest';
import { mergeExtraPaths, sortNvmVersionsDesc } from '../../electron/services/platform';

const nvm = (v: string) => `/home/u/.nvm/versions/node/${v}/bin`;

describe('sortNvmVersionsDesc', () => {
  it('orders numerically, newest first', () => {
    expect(sortNvmVersionsDesc(['v22.22.1', 'v24.13.0', 'v24.14.1', 'v24.22.3', 'v24.9.0']))
      .toEqual(['v24.22.3', 'v24.14.1', 'v24.13.0', 'v24.9.0', 'v22.22.1']);
  });
});

describe('mergeExtraPaths', () => {
  const extras = ['/home/u/.local/bin', nvm('v24.22.3'), nvm('v24.13.0')];

  it('puts extras in front of a bare GUI PATH', () => {
    expect(mergeExtraPaths('/usr/bin:/bin', extras, ':'))
      .toBe(`/home/u/.local/bin:${nvm('v24.22.3')}:${nvm('v24.13.0')}:/usr/bin:/bin`);
  });

  // The bug: launched from a shell on Node 24.22.3, the older installs were
  // prepended and their stale `codex` (0.93) won over the user's 0.172.
  it("keeps other nvm versions behind the one the user's PATH already chose", () => {
    const current = `${nvm('v24.22.3')}:/usr/bin`;
    expect(mergeExtraPaths(current, extras, ':'))
      .toBe(`/home/u/.local/bin:${nvm('v24.22.3')}:/usr/bin:${nvm('v24.13.0')}`);
  });

  it('leaves PATH alone when everything is already there', () => {
    expect(mergeExtraPaths('/a:/b', ['/a', '/b'], ':')).toBe('/a:/b');
  });
});
