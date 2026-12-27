/** @fileoverview Display-name recovery through the live service and both MCP surfaces. */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeGetTagFaq } from '@/mcp-server/tools/definitions/stackexchange-get-tag-faq.tool.js';
import { stackexchangeGetThread } from '@/mcp-server/tools/definitions/stackexchange-get-thread.tool.js';
import { stackexchangeGetUser } from '@/mcp-server/tools/definitions/stackexchange-get-user.tool.js';
import { stackexchangeListSites } from '@/mcp-server/tools/definitions/stackexchange-list-sites.tool.js';
import { stackexchangeSearchQuestions } from '@/mcp-server/tools/definitions/stackexchange-search-questions.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

const ubuntu = {
  name: 'Ask Ubuntu',
  api_site_parameter: 'askubuntu',
  site_type: 'main_site',
  site_url: 'https://askubuntu.com',
};
const meta = { ...ubuntu, site_type: 'meta_site', api_site_parameter: 'askubuntu.meta' };
const ok = (items: unknown[], has_more = false) =>
  Response.json({ items, has_more, quota_remaining: 99, quota_max: 300 });
const bad = () =>
  Response.json(
    { error_id: 400, error_name: 'bad_parameter', error_message: 'site' },
    { status: 400 },
  );
const search = (site: string) =>
  runToolContract(stackexchangeSearchQuestions, { site, query: 'wifi', page: 2 });
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join(' ');

function network(
  catalog: (page: number) => Response = (page) => ok(page === 3 ? [ubuntu] : [meta], page < 3),
) {
  const requests: (string | null)[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { searchParams, pathname } = new URL(String(input));
    const site = searchParams.get('site');
    requests.push(site);
    if (pathname === '/2.3/sites') return catalog(Number(searchParams.get('page')));
    if (!['askubuntu', 'serverfault.com', 'unix'].includes(String(site))) return bad();
    if (pathname === '/2.3/users/1')
      return ok([
        { user_id: 1, display_name: 'User', reputation: 12, link: 'https://askubuntu.com/users/1' },
      ]);
    if (pathname === '/2.3/questions/1')
      return ok([
        {
          question_id: 1,
          title: 'Wifi',
          link: 'https://askubuntu.com/questions/1',
          score: 3,
          answer_count: 0,
          is_answered: false,
          tags: [],
          body: '<p>Question</p>',
        },
      ]);
    return ok([]);
  });
  return requests;
}

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('site display names', () => {
  it('shares the complete catalog with discovery and reports the latest cross-method quota', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([ubuntu, meta]))
      .mockResolvedValueOnce(bad())
      .mockResolvedValueOnce(
        Response.json({ items: [], has_more: false, quota_remaining: 77, quota_max: 300 }),
      );
    const first = await runToolContract(stackexchangeListSites, {});
    expect(first.structuredContent).toMatchObject({ totalCount: 1, quotaRemaining: 99 });
    expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('pagesize')).toBe('1000');
    expect((await search('Ask Ubuntu')).structuredContent).toMatchObject({ site: 'askubuntu' });
    const next = await runToolContract(stackexchangeListSites, { filter: 'meta', offset: 1 });
    expect(next.structuredContent).toMatchObject({
      totalCount: 1,
      totalMatches: 2,
      quotaRemaining: 77,
      sites: [{ siteType: 'meta_site' }],
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('reuses display-name discovery for listing until expiry', async () => {
    vi.useFakeTimers();
    const requests = network(() => ok([ubuntu]));
    await search('Ask Ubuntu');
    const first = await runToolContract(stackexchangeListSites, {});
    const visible = stackexchangeListSites.output.parse(first.structuredContent);
    expect(visible.sites[0]?.name).toBe('Ask Ubuntu');
    expect(requests).toEqual(['Ask Ubuntu', null, 'askubuntu']);
    vi.advanceTimersByTime(3_600_001);
    await runToolContract(stackexchangeListSites, {});
    expect(requests).toEqual(['Ask Ubuntu', null, 'askubuntu', null]);
  });
  it('keeps the operation name on exhausted search and FAQ retries', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<html>'));
    const pending = Promise.all([
      search('unix'),
      runToolContract(stackexchangeGetTagFaq, { tag: 'wifi' }),
    ]);
    await vi.advanceTimersByTimeAsync(15000);
    const [questions, faq] = await pending;
    expect(questions.structuredContent).toHaveProperty('error.data.operation', 'searchQuestions');
    expect(faq.structuredContent).toHaveProperty('error.data.operation', 'getTagFaq');
  });

  it('releases the slot after a stalled recovery body and retries without replaying the rejected name', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(bad())
      .mockImplementationOnce(
        async (_, init) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{'));
                const signal = init?.signal;
                signal?.addEventListener('abort', () => controller.error(signal.reason), {
                  once: true,
                });
              },
            }),
          ),
      )
      .mockResolvedValueOnce(ok([]))
      .mockResolvedValueOnce(ok([ubuntu]))
      .mockResolvedValueOnce(ok([]));
    const pending = search('Ask Ubuntu');
    await vi.advanceTimersByTimeAsync(100);
    const sibling = search('unix');
    await vi.advanceTimersByTimeAsync(1900);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect((await sibling).isError).toBeFalsy();
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pending).structuredContent).toMatchObject({ site: 'askubuntu' });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('site'))).toEqual([
      'Ask Ubuntu',
      null,
      'unix',
      null,
      'askubuntu',
    ]);
  });

  it('names the site to use for single-request paging after recovery', async () => {
    const row = {
      question_id: 1,
      title: 'Q',
      score: 0,
      answer_count: 0,
      is_answered: false,
      tags: ['wifi'],
      link: 'https://askubuntu.com/q/1',
    };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(bad())
      .mockResolvedValueOnce(ok([ubuntu]))
      .mockResolvedValueOnce(ok([row], true))
      .mockResolvedValueOnce(bad())
      .mockResolvedValueOnce(ok([row], true));
    const input = { site: 'Ask Ubuntu', pageSize: 1 };
    for (const result of [
      await runToolContract(stackexchangeSearchQuestions, { ...input, query: 'wifi' }),
      await runToolContract(stackexchangeGetTagFaq, { ...input, tag: 'wifi' }),
    ]) {
      const advice = 'Use site "askubuntu"';
      expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(advice) });
      expect(text(result)).toContain(advice);
      const cost = 'one API quota unit per page with site "askubuntu"';
      expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(cost) });
      expect(text(result)).toContain(cost);
    }
  });

  it('allows a slow primary read and a slow explicit list, with a faster recovery page', async () => {
    vi.useFakeTimers();
    const delayed = (ms: number, signal?: AbortSignal | null) =>
      new Promise<Response>((resolve, reject) => {
        setTimeout(() => resolve(ok([ubuntu])), ms);
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (_, init) => delayed(3000, init?.signal))
      .mockResolvedValueOnce(bad())
      .mockImplementationOnce(async (_, init) => delayed(1900, init?.signal))
      .mockImplementationOnce(async (_, init) => {
        await delayed(3000, init?.signal);
        return ok([]);
      });
    const list = runToolContract(stackexchangeListSites, {});
    await vi.advanceTimersByTimeAsync(3000);
    expect((await list).structuredContent).toMatchObject({ totalCount: 1 });
    // Expire the shared catalog to exercise the independent recovery timeout.
    vi.advanceTimersByTime(3_600_001);
    const resolved = search('Ask Ubuntu');
    await vi.advanceTimersByTimeAsync(4900);
    expect((await resolved).structuredContent).toMatchObject({ site: 'askubuntu' });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('passes accepted site values through without a catalog walk', async () => {
    const requests = network();
    for (const site of ['askubuntu', 'serverfault.com'])
      expect((await search(site)).isError).toBeFalsy();
    expect(requests).toEqual(['askubuntu', 'serverfault.com']);
  });
  it.each(['Ask Ubuntu', 'ask ubuntu', 'ASK \t Ubuntu'])(
    'resolves %s once across tools and preserves notices',
    async (site) => {
      const requests = network();
      const results = [
        await search(site),
        await runToolContract(stackexchangeGetTagFaq, { site, tag: 'wifi' }),
        await runToolContract(stackexchangeGetUser, { site, userId: 1 }),
        await runToolContract(stackexchangeGetThread, {
          site,
          questionIdOrUrl: 'https://example.com/questions/1',
        }),
      ];
      for (const result of results) {
        expect(result.structuredContent).toMatchObject({
          site: 'askubuntu',
          notice: expect.stringContaining('askubuntu'),
        });
        expect(text(result)).toContain('askubuntu');
        expect(text(result).toLowerCase().replace(/\s+/g, ' ')).toContain('ask ubuntu');
      }
      expect(text(results[0]!)).toContain('past the end');
      expect(text(results[1]!)).toContain('No FAQ');
      expect(text(results[3]!)).toContain('example.com');
      expect(requests).toEqual([
        site,
        null,
        null,
        null,
        'askubuntu',
        site,
        'askubuntu',
        'askubuntu', // Verify the empty first-page FAQ tag on the selected site.
        site,
        'askubuntu',
        'askubuntu',
        'example.com',
        site,
        'askubuntu',
        'askubuntu',
      ]);
    },
  );
  it('matches decoded names across pages and refreshes expired data', async () => {
    vi.useFakeTimers();
    const requests = network(() =>
      ok([{ ...ubuntu, name: 'Unix &amp; Linux', api_site_parameter: 'unix' }]),
    );
    for (let i = 0; i < 2; i++) {
      expect((await search('Unix & Linux')).structuredContent).toMatchObject({ site: 'unix' });
      vi.advanceTimersByTime(3600001);
    }
    expect(requests.filter((x) => x === null)).toHaveLength(2);
  });
  it('lists all ambiguous main sites on both surfaces', async () => {
    network((page) =>
      ok(
        page === 1 ? [ubuntu, meta] : [{ ...ubuntu, api_site_parameter: 'alternate' }],
        page === 1,
      ),
    );
    const result = await search('ask ubuntu');
    expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'invalid_site' } } });
    for (const value of [text(result), JSON.stringify(result.structuredContent)]) {
      expect(value).toContain('Ask Ubuntu');
      expect(value).toContain('askubuntu');
      expect(value).toContain('alternate');
      expect(value).not.toContain('askubuntu.meta');
    }
  });
  it('does not infer a unique match from partial data or cache it', async () => {
    let partial = true;
    const requests = network((page) => ok(page === 1 ? [ubuntu] : [meta], partial));
    expect((await search('Ask Ubuntu')).isError).toBe(true);
    expect(requests).toHaveLength(11);
    partial = false;
    expect((await search('Ask Ubuntu')).isError).toBeFalsy();
  });
  it('ignores meta sites and refuses substring matches', async () => {
    network(() => ok([meta, { ...ubuntu, name: 'Ask Ubuntu Linux' }]));
    expect((await search('Ask Ubuntu')).structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_site' } },
    });
  });

  it('does not treat missing pagination metadata as the end of the catalog', async () => {
    vi.useFakeTimers();
    let broken = true;
    const requests = network(() =>
      broken
        ? Response.json({ items: [ubuntu], quota_remaining: 100, quota_max: 300 })
        : ok([ubuntu]),
    );
    const pending = search('Ask Ubuntu');
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(5000);
    expect((await pending).structuredContent).toMatchObject({
      error: { data: { reason: 'upstream_unavailable' } },
    });
    expect(requests.filter(Boolean)).toEqual(['Ask Ubuntu']);
    broken = false;
    expect((await search('Ask Ubuntu')).structuredContent).toMatchObject({ site: 'askubuntu' });
  });

  it('preserves a throttle during a catalog walk', async () => {
    const requests = network((page) =>
      page === 1
        ? ok([ubuntu], true)
        : new Response(null, { status: 429, headers: { 'Retry-After': '180' } }),
    );
    const result = await search('Ask Ubuntu');
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'throttled', retryAfter: 180 } },
    });
    expect(text(result)).toContain('180 seconds');
    expect(requests).toEqual(['Ask Ubuntu', null, null]);
  });

  it('does not cache a cancelled walk or confuse a sibling call with it', async () => {
    const controller = new AbortController();
    let first = true;
    const requests = network(() => {
      if (first) {
        controller.abort();
        first = false;
      }
      return ok([ubuntu]);
    });
    const [cancelled, other] = await Promise.all([
      runToolContract(
        stackexchangeSearchQuestions,
        { site: 'Ask Ubuntu', query: 'wifi' },
        { context: { signal: controller.signal } },
      ),
      search('serverfault.com'),
    ]);
    expect(cancelled.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(other.isError).toBeFalsy();
    expect((await search('Ask Ubuntu')).structuredContent).toMatchObject({ site: 'askubuntu' });
    expect(requests.filter((x) => x === null)).toHaveLength(2);
  });

  it('does not resolve a name recursively when the selected parameter is refused', async () => {
    const requests = network(() => ok([{ ...ubuntu, api_site_parameter: 'refused' }]));
    expect((await search('Ask Ubuntu')).structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_site' } },
    });
    expect(requests).toEqual(['Ask Ubuntu', null, 'refused']);
  });
});
