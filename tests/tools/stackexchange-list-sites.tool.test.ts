/**
 * @fileoverview Tests for the stackexchange_list_sites tool.
 * Covers site listing, filter logic (token matching, accent normalization),
 * empty result, and format().
 * @module tests/tools/stackexchange-list-sites.tool.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeListSites } from '@/mcp-server/tools/definitions/stackexchange-list-sites.tool.js';
import type { NormalizedSite } from '@/services/stackexchange/stackexchange-service.js';

// ---------------------------------------------------------------------------
// Service mock
// ---------------------------------------------------------------------------
vi.mock('@/services/stackexchange/stackexchange-service.js', () => ({
  getStackExchangeService: vi.fn(),
}));

import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

const mockGetService = vi.mocked(getStackExchangeService);

const mockService = (service: Partial<ReturnType<typeof getStackExchangeService>>): void => {
  mockGetService.mockReturnValue(service as ReturnType<typeof getStackExchangeService>);
};

/**
 * A mock context bound to the tool's own error contract, so `ctx.fail`
 * resolves the reasons stackexchange_list_sites declares.
 */
const contractCtx = () => createMockContext({ errors: stackexchangeListSites.errors });

const SITES: NormalizedSite[] = [
  {
    name: 'Stack Overflow',
    apiSiteParameter: 'stackoverflow',
    siteUrl: 'https://stackoverflow.com',
    audience: 'professional and enthusiast programmers',
  },
  {
    name: 'Super User',
    apiSiteParameter: 'superuser',
    siteUrl: 'https://superuser.com',
    audience: 'computer enthusiasts and power users',
  },
  {
    name: 'Server Fault',
    apiSiteParameter: 'serverfault',
    siteUrl: 'https://serverfault.com',
    audience: 'system and network administrators',
  },
  {
    name: 'Ask Ubuntu',
    apiSiteParameter: 'askubuntu',
    siteUrl: 'https://askubuntu.com',
  },
];

const makeSitesResult = (sites = SITES, truncated = false) => ({
  getSites: vi.fn().mockResolvedValue({ sites, quotaRemaining: 250, quotaMax: 300, truncated }),
});

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Handler tests
// ---------------------------------------------------------------------------
describe('stackexchangeListSites handler', () => {
  it.each([
    ['русский', 'rus'],
    ['スタック', 'ja.stackoverflow'],
    ['русском', 'ru.stackoverflow'],
    ['português', 'pt.stackoverflow'],
  ])('matches the Unicode terms in %s', async (filter, parameter) => {
    const records = [
      ['Русский язык', 'rus'],
      ['スタック・オーバーフロー', 'ja.stackoverflow'],
      ['Stack Overflow на русском', 'ru.stackoverflow'],
      ['Stack Overflow em Português', 'pt.stackoverflow'],
    ] as const;
    mockService(
      makeSitesResult(
        records.map(([name, apiSiteParameter]) => ({
          name,
          apiSiteParameter,
          siteUrl: 'https://example.com',
        })),
      ),
    );
    const result = await stackexchangeListSites.handler(
      stackexchangeListSites.input.parse({ filter }),
      contractCtx(),
    );
    expect(result.sites.map((s) => s.apiSiteParameter)).toEqual([parameter]);
  });

  it('refuses punctuation before reading the catalog', async () => {
    const svc = makeSitesResult();
    mockService(svc);
    await expect(
      stackexchangeListSites.handler(
        stackexchangeListSites.input.parse({ filter: '???' }),
        contractCtx(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
    expect(svc.getSites).not.toHaveBeenCalled();
  });

  it.each([{ limit: 0 }, { limit: -1 }, { limit: 1.1 }, { offset: -1 }, { offset: 1.5 }])(
    'rejects invalid page bounds %j',
    (input) => {
      expect(stackexchangeListSites.input.safeParse(input).success).toBe(false);
    },
  );

  it('filters before paging and keeps the default, clamped, final and past-end pages distinct', async () => {
    const rows = Array.from({ length: 1003 }, (_, index) => ({
      name: `Community ${index}`,
      apiSiteParameter: `site${index}`,
      siteUrl: 'https://example.org',
      siteType: index === 1 ? 'meta_site' : 'main_site',
    }));
    mockService(makeSitesResult(rows));
    const read = async (input: { limit?: number; offset?: number }) => {
      const ctx = contractCtx();
      const notices = vi.spyOn(ctx.enrich, 'notice');
      const result = await stackexchangeListSites.handler(
        stackexchangeListSites.input.parse({ filter: 'community', ...input }),
        ctx,
      );
      const formatted = stackexchangeListSites.format!(result);
      return { result, formatted, notice: notices.mock.calls[0]?.[0] };
    };
    const first = await read({});
    expect(first.result).toMatchObject({ totalCount: 25, totalMatches: 1002, nextOffset: 25 });
    expect(first.result.sites.at(-1)?.apiSiteParameter).toBe('site25');
    expect(first.notice).toContain('25');
    expect(JSON.stringify(first.formatted)).toContain('1002');
    const large = await read({ limit: 1500, offset: 1 });
    expect(large.result).toMatchObject({ totalCount: 1000, totalMatches: 1002, nextOffset: 1001 });
    expect(large.notice).toContain('1000');
    expect(large.notice).toContain('meta');
    const last = await read({ limit: 1, offset: 1001 });
    expect(last.result.sites[0]?.apiSiteParameter).toBe('site1002');
    expect(last.result).not.toHaveProperty('nextOffset');
    const past = await read({ offset: 1002 });
    expect(past.result).toMatchObject({ sites: [], totalMatches: 1002, totalCount: 0 });
    expect(past.notice).toContain('past');
    expect(JSON.stringify(past.formatted)).not.toContain('No sites matched');
  });
  it('returns all sites when no filter is provided', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({});
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites).toHaveLength(4);
    expect(result.totalCount).toBe(4);
  });

  it('filters sites by name token (case-insensitive)', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({ filter: 'stack overflow' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]!.apiSiteParameter).toBe('stackoverflow');
  });

  it('filters by api_site_parameter token', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({ filter: 'superuser' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites.some((s) => s.apiSiteParameter === 'superuser')).toBe(true);
  });

  it('returns empty sites when no sites match the filter', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({ filter: 'xyzzy-does-not-exist' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites).toHaveLength(0);
    expect(result.totalCount).toBe(0);
  });

  it('ignores whitespace-only filter (treated as no filter)', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const logInfo = vi.spyOn(ctx.log, 'info');
    const input = stackexchangeListSites.input.parse({ filter: '   ' });
    const result = await stackexchangeListSites.handler(input, ctx);
    // Whitespace-only → all sites returned
    expect(result.sites).toHaveLength(4);
    // ...and the call is not reported as a filtered one, since nothing narrowed.
    expect(logInfo).toHaveBeenCalledWith(
      'Listed SE sites',
      expect.objectContaining({ filtered: false, total: 4 }),
    );
  });

  it('matches multi-token filter (all tokens must match)', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    // "server fault" — two tokens, only serverfault matches both
    const input = stackexchangeListSites.input.parse({ filter: 'server fault' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]!.apiSiteParameter).toBe('serverfault');
  });

  it('returns correct totalCount equal to filtered sites length', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({ filter: 'user' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.totalCount).toBe(result.sites.length);
  });

  it('calls ctx.enrich.notice when filter returns no results', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');
    const input = stackexchangeListSites.input.parse({ filter: 'xyzzy-does-not-exist' });
    await stackexchangeListSites.handler(input, ctx);
    expect(noticeSpy).toHaveBeenCalledOnce();
    expect(noticeSpy.mock.calls[0]![0]).toContain('xyzzy-does-not-exist');
  });

  it('handles sites with no audience field (sparse)', async () => {
    mockService(makeSitesResult());
    const ctx = contractCtx();
    const input = stackexchangeListSites.input.parse({ filter: 'askubuntu' });
    const result = await stackexchangeListSites.handler(input, ctx);
    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]!.audience).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// format() tests
// ---------------------------------------------------------------------------
describe('stackexchangeListSites format', () => {
  it('renders site count, name, apiSiteParameter, and URL', () => {
    const output = { sites: SITES, totalCount: SITES.length, totalMatches: SITES.length };
    const blocks = stackexchangeListSites.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('4 sites');
    expect(text).toContain('Stack Overflow');
    expect(text).toContain('stackoverflow');
    expect(text).toContain('https://stackoverflow.com');
  });

  it('renders audience when present', () => {
    const output = { sites: SITES, totalCount: SITES.length, totalMatches: SITES.length };
    const blocks = stackexchangeListSites.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('professional and enthusiast programmers');
  });

  it('omits audience gracefully when absent (sparse)', () => {
    const sparseSites: NormalizedSite[] = [
      { name: 'Ask Ubuntu', apiSiteParameter: 'askubuntu', siteUrl: 'https://askubuntu.com' },
    ];
    const output = { sites: sparseSites, totalCount: 1, totalMatches: 1 };
    const blocks = stackexchangeListSites.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('Audience:');
  });

  it('renders "No sites matched" for empty result', () => {
    const output = { sites: [], totalCount: 0, totalMatches: 0 };
    const blocks = stackexchangeListSites.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No sites matched');
  });

  it('uses singular "site" for totalCount of 1', () => {
    const output = { sites: [SITES[0]!], totalCount: 1, totalMatches: 1 };
    const blocks = stackexchangeListSites.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('1 site');
    expect(text).not.toContain('1 sites');
  });
});

// ---------------------------------------------------------------------------
// Truncation signalling
// ---------------------------------------------------------------------------
describe('stackexchangeListSites truncation notice', () => {
  it('notices that the list is partial when the walk hit its page ceiling', async () => {
    mockService(makeSitesResult(SITES, true));
    const ctx = contractCtx();
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');
    const input = stackexchangeListSites.input.parse({});
    await stackexchangeListSites.handler(input, ctx);
    expect(noticeSpy).toHaveBeenCalledOnce();
    expect(noticeSpy.mock.calls[0]![0]).toContain('partial');
  });

  it('stays silent when the walk covered the whole network', async () => {
    mockService(makeSitesResult(SITES, false));
    const ctx = contractCtx();
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');
    const input = stackexchangeListSites.input.parse({});
    await stackexchangeListSites.handler(input, ctx);
    expect(noticeSpy).not.toHaveBeenCalled();
  });

  it('reports the unmatched filter and the partial list together', async () => {
    mockService(makeSitesResult(SITES, true));
    const ctx = contractCtx();
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');
    const input = stackexchangeListSites.input.parse({ filter: 'astronomy' });
    await stackexchangeListSites.handler(input, ctx);
    expect(noticeSpy).toHaveBeenCalledOnce();
    const notice = noticeSpy.mock.calls[0]![0] as string;
    expect(notice).toContain('astronomy');
    expect(notice).toContain('partial');
  });
});
