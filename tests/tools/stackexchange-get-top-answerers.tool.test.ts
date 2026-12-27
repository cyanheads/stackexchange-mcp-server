/**
 * @fileoverview Tag ranking through the real request, normalization and wire contract.
 * @module tests/tools/stackexchange-get-top-answerers.tool.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeGetTopAnswerers as tool } from '@/mcp-server/tools/definitions/stackexchange-get-top-answerers.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

const ok = (items: unknown[], has_more = false) =>
  Response.json({ items, has_more, quota_remaining: 241, quota_max: 300 });

type Result = Awaited<ReturnType<typeof runToolContract>>;
const text = (result: Result) =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

function checkError(result: Result, reason: string) {
  const hint = tool.errors?.find((entry) => entry.reason === reason)?.recovery;
  expect(hint).toBeTruthy();
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint } } },
  });
  expect(text(result)).toContain(reason);
  expect(text(result)).toContain(`Recovery: ${hint}`);
}

beforeEach(() => {
  initStackExchangeService({} as AppConfig, {} as StorageService);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('stackexchange_get_top_answerers', () => {
  it('retries the same ranking period under the canonical name', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([]))
      .mockResolvedValueOnce(ok([{ name: 'javascript' }]))
      .mockResolvedValueOnce(ok([{ score: 9 }], true));
    const result = await runToolContract(tool, { tag: 'js', period: 'month', pageSize: 1 });
    expect(result.structuredContent).toMatchObject({
      tag: 'javascript',
      notice: expect.stringMatching(/js.*javascript.*page 2/),
    });
    expect(text(result)).toMatch(/js.*javascript.*page 2/);
    expect(String(fetch.mock.calls[2]?.[0])).toContain('/tags/javascript/top-answerers/month');
  });

  it('preserves upstream order and every available profile field on both surfaces', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      ok(
        [
          {
            post_count: 206,
            score: 1147,
            user: {
              user_id: 6717054,
              display_name: 'R &amp; D',
              account_id: 48,
              reputation: 503,
              user_type: 'registered',
              accept_rate: 82,
              link: 'https://example.org/profile',
              profile_image: 'https://example.org/avatar',
            },
          },
          {
            post_count: 276,
            score: 869,
            user: { display_name: 'Former', user_type: 'does_not_exist' },
          },
        ],
        true,
      ),
    );
    const result = await runToolContract(tool, { tag: '  c++ ', site: ' ', pageSize: 2 });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/2.3/tags/c%2B%2B/top-answerers/all_time');
    expect(url.searchParams.get('site')).toBe('stackoverflow');
    expect(url.searchParams.get('pagesize')).toBe('2');
    expect(result.structuredContent).toMatchObject({
      tag: 'c++',
      site: 'stackoverflow',
      period: 'all_time',
      page: 1,
      pageSize: 2,
      hasMore: true,
      quotaRemaining: 241,
      quotaMax: 300,
      notice: expect.stringContaining('page 2'),
    });
    expect(tool.output.parse(result.structuredContent).answerers).toStrictEqual([
      {
        userId: 6717054,
        displayName: 'R & D',
        accountId: 48,
        reputation: 503,
        userType: 'registered',
        acceptRate: 82,
        link: 'https://example.org/profile',
        profileImage: 'https://example.org/avatar',
        answerCount: 206,
        answerScore: 1147,
      },
      { displayName: 'Former', userType: 'does_not_exist', answerCount: 276, answerScore: 869 },
    ]);
    const body = text(result);
    expect(body).toMatch(/Rank 1.*R & D.*1147.*206.*6717054.*registered.*503.*48.*82%/);
    expect(body).toContain('[Profile](<https://example.org/profile>)');
    expect(body).toContain('![Avatar](<https://example.org/avatar>)');
    expect(body).toMatch(/Rank 2.*Former.*869.*276.*does_not_exist/);
    expect(body.match(/User ID/g)).toHaveLength(1);
    for (const value of [
      'stackoverflow',
      'all_time',
      'Page: 1',
      'Page size: 2',
      'More: true',
      'page 2',
      '241',
      '300',
      'credit the contributors',
    ])
      expect(body).toContain(value);
  });

  it('passes a non-dividing page size unchanged on the final partial month page', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        ok([{ score: 0 }, { post_count: 0 }, { score: -1 }, { user: {} }, {}, { score: -2 }]),
      );
    const result = await runToolContract(tool, {
      tag: 'c#',
      period: 'month',
      page: 3,
      pageSize: 7,
    });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/2.3/tags/c%23/top-answerers/month');
    expect(url.searchParams.get('page')).toBe('3');
    expect(url.searchParams.get('pagesize')).toBe('7');
    expect(result.structuredContent).toMatchObject({
      page: 3,
      pageSize: 7,
      hasMore: false,
      period: 'month',
    });
    expect(tool.output.parse(result.structuredContent).answerers).toStrictEqual([
      { answerScore: 0 },
      { answerCount: 0 },
      { answerScore: -1 },
      {},
      {},
      { answerScore: -2 },
    ]);
    expect(text(result)).toMatch(/month.*Page: 3.*Page size: 7.*More: false/);
    expect(text(result)).toMatch(/Rank 15.*Score: 0/);
    expect(text(result)).toMatch(/Rank 16.*Answers: 0/);
    expect(text(result)).toMatch(/Rank 20.*Score: -2/);
    expect(text(result)).not.toMatch(/User ID|undefined|null|page 4/);
  });

  it('returns all twenty rows at the upstream maximum', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      ok(Array.from({ length: 20 }, (_, i) => ({ score: 30 - i }))),
    );
    const result = await runToolContract(tool, { tag: '.net', pageSize: 20 });
    expect(tool.output.parse(result.structuredContent).answerers).toHaveLength(20);
    expect(result.structuredContent).toMatchObject({ hasMore: false });
    expect(text(result)).toMatch(/Rank 20.*Score: 11/);
    expect(text(result)).not.toContain('page 2');
  });

  it.each([
    [1, 'No answerers found'],
    [4, 'Page 4 is past the end'],
  ] as const)('distinguishes empty page %i', async (page, notice) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok([]));
    const result = await runToolContract(tool, { tag: 'python', page, pageSize: 7 });
    expect(result.structuredContent).toMatchObject({
      answerers: [],
      hasMore: false,
      notice: expect.stringContaining(notice),
    });
    expect(text(result)).toContain(notice);
    if (page > 1) expect(text(result)).not.toContain('No answerers found');
  });

  it.each(['', ' \n ', '.', '..'])('rejects tag %j before fetch', async (tag) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok([]));
    checkError(await runToolContract(tool, { tag }), 'invalid_tag');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('limits the period to month or all_time', () => {
    expect(tool.input.safeParse({ tag: 'python', period: 'year' }).success).toBe(false);
  });

  it('applies the ranking limit even past the last page', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok([]));
    const result = await runToolContract(tool, {
      tag: 'python',
      page: 2,
      pageSize: 21,
      site: 'https://superuser.com/',
    });
    const params = new URL(String(fetch.mock.calls[0]?.[0])).searchParams;
    expect(params.get('pagesize')).toBe('20');
    expect(params.get('site')).toBe('superuser.com');
    const notice = /pageSize.*21.*20.*past the end/;
    expect(result.structuredContent).toMatchObject({
      pageSize: 20,
      notice: expect.stringMatching(notice),
    });
    expect(text(result)).toMatch(notice);
  });

  it.each([
    'https://',
    'https://user:private@bad host/',
    'http:///private',
    'https:/private',
    'ftp://user:private@host',
  ])('rejects malformed site %s locally', async (site) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok([]));
    const result = await runToolContract(tool, { tag: 'python', site });
    checkError(result, 'invalid_site');
    expect(JSON.stringify(result)).not.toContain('private');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([{ page: 0 }, { pageSize: 0 }, { pageSize: -1 }, { pageSize: 1.5 }])(
    'rejects invalid %j',
    async (input) => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok([]));
      const result = await runToolContract(tool, { tag: 'python', ...input });
      expect(result.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'invalid_parameter',
      () =>
        Response.json(
          { error_name: 'bad_parameter', error_id: 400, error_message: 'tag' },
          { status: 400 },
        ),
    ],
    [
      'paging_depth_limit',
      () =>
        Response.json(
          {
            error_name: 'access_denied',
            error_id: 403,
            error_message: 'page above 25 requires access token or app key',
          },
          { status: 400 },
        ),
    ],
    [
      'quota_exceeded',
      () => Response.json({ items: [], has_more: false, quota_remaining: 0, quota_max: 300 }),
    ],
  ] as const)('returns recovery for %s', async (reason, response) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
    const result = await runToolContract(tool, {
      tag: 'python',
      page: reason === 'paging_depth_limit' ? 26 : 1,
    });
    checkError(result, reason);
  });

  it('reports upstream_unavailable after invalid JSON retries', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('invalid'));
    const pending = runToolContract(tool, { tag: 'python' });
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(5000);
    checkError(await pending, 'upstream_unavailable');
  });

  it.each(['Super User', 'Unknown Site'])('resolves or rejects site %s', async (site) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/sites'))
        return ok([
          {
            name: 'Super User',
            site_type: 'main_site',
            api_site_parameter: 'superuser',
            site_url: 'https://superuser.com',
          },
        ]);
      if (url.searchParams.get('site') === 'superuser') return ok([]);
      return Response.json(
        {
          error_name: 'bad_parameter',
          error_id: 400,
          error_message: 'No site found for name `unknown`',
        },
        { status: 400 },
      );
    });
    const result = await runToolContract(tool, { tag: 'python', site });
    if (site === 'Unknown Site') return checkError(result, 'invalid_site');
    expect(result.structuredContent).toMatchObject({
      site: 'superuser',
      notice: expect.stringMatching(/Super User.*superuser.*No answerers found/),
    });
    expect(text(result)).toMatch(/Super User.*superuser.*No answerers found/);
  });
});
