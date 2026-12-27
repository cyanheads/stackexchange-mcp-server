/**
 * @fileoverview Wire-shape tests for the tool error contract — the dual-surface
 * envelope a client actually receives.
 *
 * These run the REAL StackExchangeService against a mocked `fetch`, driven
 * through `runToolContract` so both consumption surfaces are exercised:
 * `structuredContent.error` (Claude Code and other JSON clients) and
 * `content[0].text` (Claude Desktop and other format()-only clients). Errors
 * raised inside a called service are invisible to the conformance linter, so
 * the declared `reason` and `recovery` hint only stay honest if asserted here.
 *
 * Recovery hints are asserted against each tool's own `errors[]` entry rather
 * than a copied literal — the contract is the source of truth, and a reworded
 * hint must not silently pass.
 * @module tests/tools/error-contract.wire.test
 */

import { execFileSync } from 'node:child_process';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeFindUsers } from '@/mcp-server/tools/definitions/stackexchange-find-users.tool.js';
import { stackexchangeGetAnswers } from '@/mcp-server/tools/definitions/stackexchange-get-answers.tool.js';
import { stackexchangeGetPostRevisions } from '@/mcp-server/tools/definitions/stackexchange-get-post-revisions.tool.js';
import { stackexchangeGetTagFaq } from '@/mcp-server/tools/definitions/stackexchange-get-tag-faq.tool.js';
import { stackexchangeGetThread } from '@/mcp-server/tools/definitions/stackexchange-get-thread.tool.js';
import { stackexchangeGetTopAnswerers } from '@/mcp-server/tools/definitions/stackexchange-get-top-answerers.tool.js';
import { stackexchangeGetUser } from '@/mcp-server/tools/definitions/stackexchange-get-user.tool.js';
import { stackexchangeListSites } from '@/mcp-server/tools/definitions/stackexchange-list-sites.tool.js';
import { stackexchangeSearchQuestions } from '@/mcp-server/tools/definitions/stackexchange-search-questions.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

/**
 * The service sleeps out an upstream backoff through `node:timers/promises`,
 * which fake timers do not reach. Route it through the global clock so they do,
 * rejecting on abort with the `AbortError` Node's own implementation raises.
 */
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      const aborted = () => new DOMException('The operation was aborted', 'AbortError');
      if (signal?.aborted) {
        reject(aborted());
        return;
      }
      const onAbort = () => {
        globalThis.clearTimeout(timer);
        reject(aborted());
      };
      const timer = globalThis.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
}));

// ---------------------------------------------------------------------------
// Contract lookup
// ---------------------------------------------------------------------------

/** The shape every tool `errors[]` entry shares, narrowed to what these tests read. */
type ContractEntry = { readonly reason: string; readonly recovery: string };
type Contracted = { readonly errors?: readonly ContractEntry[] };

/**
 * The `recovery` string a tool declares for one reason. Throws rather than
 * returning undefined so a renamed reason fails loudly instead of comparing
 * `undefined` to `undefined`.
 */
const declaredRecovery = (def: Contracted, reason: string): string => {
  const entry = def.errors?.find((e) => e.reason === reason);
  if (!entry) throw new Error(`No errors[] entry declares reason "${reason}"`);
  return entry.recovery;
};

/** Every reason a tool advertises — what a client is entitled to switch on. */
const declaredReasons = (def: Contracted): string[] => (def.errors ?? []).map((e) => e.reason);

// ---------------------------------------------------------------------------
// Wire surfaces
// ---------------------------------------------------------------------------

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

interface WireError {
  code: number;
  data?: {
    reason?: string;
    recovery?: { hint?: string };
  } & Record<string, unknown>;
  message: string;
}

/** The JSON surface — `structuredContent.error`, read by Claude Code-style clients. */
const wireError = (result: ToolResult): WireError => {
  expect(result.isError).toBe(true);
  const error = (result.structuredContent as { error?: WireError } | undefined)?.error;
  if (!error) throw new Error('Expected structuredContent.error on an error result');
  return error;
};

/** The markdown surface — `content[0].text`, read by format()-only clients. */
const wireText = (result: ToolResult): string => (result.content[0] as { text: string }).text;
const allWireText = (result: ToolResult): string =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

/**
 * Assert both surfaces carry one reason's contract recovery: `data.recovery.hint`
 * on the JSON surface, and the mirrored `Recovery:` line on the markdown surface.
 */
const expectRecoveryParity = (result: ToolResult, def: Contracted, reason: string): void => {
  const hint = declaredRecovery(def, reason);
  expect(wireError(result).data?.recovery?.hint).toBe(hint);
  expect(wireText(result)).toContain(`Recovery: ${hint}`);
};

// ---------------------------------------------------------------------------
// Upstream fixtures
// ---------------------------------------------------------------------------

/** A 200 OK SE wrapper. */
const seOk = (body: Record<string, unknown>): Response =>
  new Response(JSON.stringify({ has_more: false, quota_remaining: 100, quota_max: 300, ...body }), {
    status: 200,
  });

/**
 * SE's `bad_parameter` rejection: HTTP 400 with a JSON envelope. `errorMessage`
 * is either prose naming an unknown site ("No site found for name `x`") or the
 * bare name of the field SE refused ("ids", "pagesize") — both wordings
 * reproduced live against api.stackexchange.com.
 */
const seBadParameter = (errorMessage: string): Response =>
  new Response(
    JSON.stringify({ error_id: 400, error_message: errorMessage, error_name: 'bad_parameter' }),
    { status: 400 },
  );

const UNKNOWN_SITE_MESSAGE = 'No site found for name `notarealsite`';

/** Answer every outgoing request with the same response. */
const mockFetch = (response: () => Response) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());

beforeEach(() => {
  // The tool definitions resolve the service through the module singleton, so
  // the real service — not a stand-in — is what these tests exercise.
  initStackExchangeService({} as AppConfig, {} as StorageService);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const primaryLookups = [
  {
    label: 'question',
    definition: stackexchangeGetThread,
    reason: 'question_not_found',
    call: () => runToolContract(stackexchangeGetThread, { questionIdOrUrl: '/q/1' }),
  },
  {
    label: 'user',
    definition: stackexchangeGetUser,
    reason: 'user_not_found',
    call: () => runToolContract(stackexchangeGetUser, { userId: 1 }),
  },
];

describe('multi-read quota precedence', () => {
  it.each(primaryLookups)(
    'reports exhausted quota before a missing $label',
    async ({ call, definition }) => {
      const fetchSpy = mockFetch(() => seOk({ items: [], quota_remaining: 0 }));
      const result = await call();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(wireError(result).data?.reason).toBe('quota_exceeded');
      expectRecoveryParity(result, definition, 'quota_exceeded');
    },
  );
});

describe('multi-read lookup results', () => {
  it('propagates an answer lookup failure after a bare ID misses the question lookup', async () => {
    const fetch = mockFetch(() => seBadParameter('ids'));
    fetch.mockImplementationOnce(async () => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '1' });
    expect(wireError(result).data?.reason).toBe('invalid_id_or_url');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('does not spend quota checking a bare answer after the final allowance was used', async () => {
    const fetch = mockFetch(() => seOk({ items: [], quota_remaining: 0 }));
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '1' });
    expect(wireError(result).data?.reason).toBe('quota_exceeded');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(primaryLookups)(
    'reports a missing $label before a sibling request can mask it',
    async ({ call, definition, reason }) => {
      const fetchSpy = mockFetch(() => seBadParameter('ids'));
      fetchSpy.mockImplementationOnce(async () => seOk({ items: [] }));
      const result = await call();

      expect(wireError(result).data?.reason).toBe(reason);
      expectRecoveryParity(result, definition, reason);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    },
  );

  it('reports quota from the answer-tag lookup even when no tags remain', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [], quota_remaining: 0, quota_max: 301 }));
    fetchSpy.mockImplementationOnce(async () =>
      seOk({
        items: [
          {
            user_id: 1,
            display_name: 'User',
            link: 'https://stackoverflow.com/users/1',
            reputation: 1,
          },
        ],
      }),
    );
    const result = await runToolContract(stackexchangeGetUser, { userId: 1 });

    expect(result.structuredContent).toMatchObject({
      topTags: [],
      quotaRemaining: 0,
      quotaMax: 301,
    });
    expect(allWireText(result)).toContain('**Quota Remaining:** 0');
    expect(allWireText(result)).toContain('**Quota Max:** 301');
  });
});

describe.each([
  {
    name: 'search',
    call: () => runToolContract(stackexchangeSearchQuestions, { query: 'hydration', tags: ['js'] }),
    page: { questions: [], totalMatches: 0 },
  },
  {
    name: 'unanswered',
    call: () =>
      runToolContract(stackexchangeSearchQuestions, {
        query: '',
        unansweredOnly: true,
        tags: ['js'],
      }),
    page: { questions: [], totalMatches: 0 },
  },
  {
    name: 'FAQ',
    call: () => runToolContract(stackexchangeGetTagFaq, { tag: 'js' }),
    page: { questions: [], tag: 'js', totalMatches: 0 },
  },
  {
    name: 'ranking',
    call: () => runToolContract(stackexchangeGetTopAnswerers, { tag: 'js' }),
    page: { answerers: [], tag: 'js' },
  },
])('$name tag diagnostics', ({ call, page }) => {
  it('keeps primary failures visible and skips diagnostics', async () => {
    const fetch = mockFetch(() => seOk({ items: [], quota_remaining: 0 }));
    expect(wireError(await call()).data?.reason).toBe('quota_exceeded');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(['lookup', 'retry'])('keeps the original page when the %s fails', async (stage) => {
    const fetch = mockFetch(() => new Response('', { status: 404 })).mockResolvedValueOnce(
      seOk({ items: [], total: 0 }),
    );
    if (stage === 'retry')
      fetch.mockResolvedValueOnce(seOk({ items: [{ name: 'javascript' }], quota_remaining: 99 }));
    const result = await call();
    const remaining = stage === 'retry' ? 99 : 100;
    expect(result.structuredContent).toMatchObject({
      ...page,
      page: 1,
      quotaRemaining: remaining,
      notice: expect.stringContaining('Could not verify'),
    });
    const text = allWireText(result);
    expect(text).toContain('Could not verify');
    expect(text).toContain('original names only');
    expect(text).not.toMatch(/Unknown tags|Used canonical tags|No questions matched/);
    expect(text).toContain(`**Quota Remaining:** ${remaining}`);
    expect(fetch).toHaveBeenCalledTimes(stage === 'retry' ? 3 : 2);
  });
});

describe('discovery compatibility', () => {
  it('browses page 2 with an empty query, retaining other search criteria', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: '',
      page: 2,
      sort: 'newest',
      tags: ['python'],
      acceptedOnly: true,
    });

    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/2.3/search/advanced');
    expect(url.searchParams.has('q')).toBe(false);
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('sort')).toBe('creation');
    expect(url.searchParams.get('tagged')).toBe('python');
    expect(url.searchParams.get('accepted')).toBe('True');
    expect(result.structuredContent).toMatchObject({ page: 2, questions: [] });
  });

  it('keeps sparse sites discoverable on a second catalog page', async () => {
    const fetchSpy = mockFetch(() =>
      seOk({
        items: [
          {
            name: 'Cross Validated',
            api_site_parameter: 'stats',
            site_url: 'https://stats.stackexchange.com',
          },
        ],
      }),
    );
    fetchSpy.mockImplementationOnce(async () => seOk({ items: [], has_more: true }));
    const result = await runToolContract(stackexchangeListSites, { filter: 'stats' });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchSpy.mock.calls[1]?.[0])).searchParams.get('page')).toBe('2');
    expect(result.structuredContent).toMatchObject({
      sites: [{ apiSiteParameter: 'stats' }],
      totalCount: 1,
    });
    expect(wireText(result)).toContain('Cross Validated');
  });
});

describe('discovery fixes on both wire surfaces', () => {
  it.each([
    ['invalid_query', { query: '<=>' }],
    ['conflicting_filters', { query: 'test', unansweredOnly: true }],
    ['conflicting_filters', { query: '', unansweredOnly: true, acceptedOnly: true }],
  ] as const)('returns %s before dispatch', async (reason, input) => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const result = await runToolContract(stackexchangeSearchQuestions, input);
    expect(wireError(result).data?.reason).toBe(reason);
    expectRecoveryParity(result, stackexchangeSearchQuestions, reason);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reports invalid_filter before reading the catalog', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const result = await runToolContract(stackexchangeListSites, { filter: '🔎?!' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter' } },
    });
    expectRecoveryParity(result, stackexchangeListSites, 'invalid_filter');
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([false, true])('reads the answer-ranked tags (empty: %s)', async (empty) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/225312')) {
        return seOk({
          items: [
            {
              user_id: 225312,
              display_name: 'User',
              link: 'https://stackoverflow.com/users/225312',
              reputation: 1,
            },
          ],
        });
      }
      if (path.endsWith('/top-answer-tags')) {
        return seOk({
          items: empty
            ? []
            : [
                { tag_name: 'regex', answer_score: 577, answer_count: 4 },
                { tag_name: 'bash', answer_score: 473, answer_count: 2 },
              ],
        });
      }
      return seOk({ items: [{ tag_name: 'progress-bar', answer_count: 0, question_score: 597 }] });
    });
    const result = await runToolContract(stackexchangeGetUser, { userId: 225312, site: '  ' });
    const urls = fetchSpy.mock.calls.map(([input]) => new URL(String(input)));

    expect(urls.map((url) => url.pathname)).toEqual([
      '/2.3/users/225312',
      '/2.3/users/225312/top-answer-tags',
    ]);
    expect(urls.map((url) => url.searchParams.get('site'))).toEqual([
      'stackoverflow',
      'stackoverflow',
    ]);
    expect(urls[1]?.searchParams.get('pagesize')).toBe('10');
    expect(result.structuredContent).toHaveProperty(
      'topTags',
      empty
        ? []
        : [
            { tagName: 'regex', answerScore: 577, answerCount: 4 },
            { tagName: 'bash', answerScore: 473, answerCount: 2 },
          ],
    );
    expect(wireText(result)).toContain(
      empty
        ? 'No top tags by answer score'
        : 'regex · score: 577 · 4 answers\n- bash · score: 473 · 2 answers',
    );
  });

  it('passes a dotted FAQ tag through as one path segment', async () => {
    const spy = mockFetch(() => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeGetTagFaq, { tag: ' .net ' });
    expect(result.isError).toBeFalsy();
    expect(new URL(String(spy.mock.calls[0]?.[0])).pathname).toBe('/2.3/tags/.net/faq');
  });

  it.each(['', '  ', '.', ' .. '])('reports an invalid FAQ tag locally for %j', async (tag) => {
    const fetchSpy = mockFetch(() => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeGetTagFaq, { tag });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wireError(result).code).toBe(JsonRpcErrorCode.ValidationError);
    expect(wireError(result).data?.reason).toBe('invalid_tag');
    expect(wireText(result)).toContain('invalid_tag');
    expectRecoveryParity(result, stackexchangeGetTagFaq, 'invalid_tag');
  });

  it('uses the effective FAQ tag and site on requests and responses', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeGetTagFaq, { tag: ' c++ ', site: '' });
    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]));

    expect(url.pathname).toBe('/2.3/tags/c%2B%2B/faq');
    expect(url.searchParams.get('site')).toBe('stackoverflow');
    expect(result.structuredContent).toMatchObject({ tag: 'c++', site: 'stackoverflow' });
    expect(wireText(result)).toContain('FAQ: c++ on stackoverflow');
  });

  it.each([
    ['  ', ['', '  '], undefined, undefined, 'No query or tag filter'],
    ['  ', [' python ', '  '], undefined, 'python', 'tagged questions'],
    [' heredoc ', [' bash ', ''], 'heredoc', 'bash', 'heredoc'],
  ] as const)(
    'normalizes search filters before the request for %j and %j',
    async (query, tags, q, tagged, notice) => {
      const fetchSpy = mockFetch(() => seOk({ items: [] }));
      const result = await runToolContract(stackexchangeSearchQuestions, {
        query,
        tags: [...tags],
        site: '  ',
        page: 2,
      });
      const url = new URL(String(fetchSpy.mock.calls[0]?.[0]));

      expect(url.searchParams.get('q')).toBe(q ?? null);
      expect(url.searchParams.get('tagged')).toBe(tagged ?? null);
      expect(url.searchParams.get('site')).toBe('stackoverflow');
      expect(result.structuredContent).toMatchObject({
        page: 2,
        questions: [],
        notice: expect.stringContaining(notice),
      });
      expect(result.structuredContent).toHaveProperty(
        'notice',
        expect.stringContaining('past the end'),
      );
      expect(allText(result)).toContain(notice);
      expect(allText(result)).not.toContain('""');
    },
  );

  it('keeps the browse notice on a capped results page', async () => {
    mockFetch(() =>
      seOk({
        has_more: true,
        items: [
          {
            question_id: 1,
            title: 'First question',
            link: 'https://stackoverflow.com/q/1',
            score: 1,
            answer_count: 0,
            is_answered: false,
            tags: [],
          },
        ],
      }),
    );
    const result = await runToolContract(stackexchangeSearchQuestions, { query: '', pageSize: 1 });

    expect(result.structuredContent).toMatchObject({ truncated: true, shown: 1, cap: 1 });
    expect(result.structuredContent).toHaveProperty(
      'notice',
      expect.stringContaining('No query or tag filter'),
    );
    expect(result.structuredContent).toHaveProperty('notice', expect.stringContaining('page 2'));
    expect(allText(result)).toContain('No query or tag filter');
    expect(allText(result)).toContain('page 2');
  });

  it.each([
    [undefined, ['stats', 'sparse', 'preview'], true],
    ['   ', ['stats', 'sparse', 'preview'], true],
    ['statistics', ['stats'], true],
    ['META statistics', ['stats', 'stats.meta'], false],
    ['meta', ['stats', 'sparse', 'preview', 'stats.meta'], false],
    ['moderation', [], true],
    ['metadata', [], true],
  ] as const)('discovers sites with filter %j', async (filter, ids, omitted) => {
    const fetchSpy = mockFetch(() =>
      seOk({
        items: [
          {
            name: 'Cross Validated Meta',
            api_site_parameter: 'stats.meta',
            site_url: 'https://stats.meta.stackexchange.com',
            audience: 'statistics moderation metadata',
            site_type: 'meta_site',
          },
        ],
      }),
    );
    fetchSpy.mockImplementationOnce(async () =>
      seOk({
        has_more: true,
        items: [
          {
            name: 'Cross Validated',
            api_site_parameter: 'stats',
            site_url: 'https://stats.stackexchange.com',
            audience: 'people interested in statistics',
            site_type: 'main_site',
          },
          {
            name: 'Sparse',
            api_site_parameter: 'sparse',
            site_url: 'https://sparse.stackexchange.com',
          },
          {
            name: 'Preview',
            api_site_parameter: 'preview',
            site_url: 'https://preview.stackexchange.com',
            site_type: 'preview_site',
          },
        ],
      }),
    );
    const result = await runToolContract(
      stackexchangeListSites,
      filter === undefined ? {} : { filter },
    );
    const { sites } = stackexchangeListSites.output.parse(result.structuredContent);
    const rendered = allText(result);

    expect(stackexchangeListSites.annotations?.openWorldHint).toBe(true);
    expect(sites.map((site) => site.apiSiteParameter)).toEqual(ids);
    expect(result.structuredContent).toHaveProperty('totalCount', ids.length);
    for (const site of sites) {
      if (site.apiSiteParameter === 'sparse') expect(site).not.toHaveProperty('siteType');
    }
    if (sites.some((site) => site.apiSiteParameter === 'preview')) {
      expect(sites.find((site) => site.apiSiteParameter === 'preview')).toHaveProperty(
        'siteType',
        'preview_site',
      );
      expect(rendered).toContain('preview_site');
    }
    if (sites.some((site) => site.apiSiteParameter === 'stats.meta')) {
      expect(sites.find((site) => site.apiSiteParameter === 'stats.meta')).toHaveProperty(
        'siteType',
        'meta_site',
      );
      expect(rendered).toContain('meta_site');
    }
    if (omitted) {
      expect(result.structuredContent).toHaveProperty(
        'notice',
        expect.stringContaining('1 matching meta site'),
      );
      expect(rendered).toContain('1 matching meta site');
    }
  });

  it('combines partial catalog and meta omission notices', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [], has_more: true }));
    fetchSpy.mockImplementationOnce(async () =>
      seOk({
        has_more: true,
        items: [
          {
            name: 'Meta Stack Overflow',
            api_site_parameter: 'meta.stackoverflow',
            site_url: 'https://meta.stackoverflow.com',
            site_type: 'meta_site',
          },
        ],
      }),
    );
    const result = await runToolContract(stackexchangeListSites, { filter: 'stackoverflow' });

    expect(fetchSpy).toHaveBeenCalledTimes(10);
    expect(result.structuredContent).toMatchObject({ sites: [], totalCount: 0 });
    for (const phrase of ['partial', '1 matching meta site']) {
      expect(result.structuredContent).toHaveProperty('notice', expect.stringContaining(phrase));
      expect(allText(result)).toContain(phrase);
    }
  });
});

// ---------------------------------------------------------------------------
// #16 — declared recovery hints reach the caller from service-thrown errors
// ---------------------------------------------------------------------------

describe('service-thrown errors carry the calling tool contract recovery hint', () => {
  it('invalid_site on stackexchange_search_questions', async () => {
    mockFetch(() => seBadParameter(UNKNOWN_SITE_MESSAGE));

    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'generics',
      site: 'notarealsite',
    });

    const error = wireError(result);
    // Unchanged by this fix — the code and reason are what they always were.
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_site');
    expectRecoveryParity(result, stackexchangeSearchQuestions, 'invalid_site');
  });

  it('invalid_site resolves against the calling tool, not a shared default', async () => {
    mockFetch(() => seBadParameter(UNKNOWN_SITE_MESSAGE));

    const result = await runToolContract(stackexchangeGetUser, {
      userId: 22656,
      site: 'notarealsite',
    });

    expect(wireError(result).data?.reason).toBe('invalid_site');
    expectRecoveryParity(result, stackexchangeGetUser, 'invalid_site');
  });

  it('question_not_found on stackexchange_get_thread', async () => {
    mockFetch(() => seOk({ items: [] }));

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: '999999999',
    });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data?.reason).toBe('question_not_found');
    expectRecoveryParity(result, stackexchangeGetThread, 'question_not_found');
  });

  it('user_not_found on stackexchange_get_user', async () => {
    mockFetch(() => seOk({ items: [] }));

    const result = await runToolContract(stackexchangeGetUser, { userId: 999999 });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data?.reason).toBe('user_not_found');
    expectRecoveryParity(result, stackexchangeGetUser, 'user_not_found');
  });

  it('quota_exceeded on stackexchange_get_tag_faq', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [], quota_remaining: 0 }));

    // Not retried: the page Stack Exchange already served is the only request,
    // so no timer needs driving.
    const result = await runToolContract(stackexchangeGetTagFaq, { tag: 'python' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('quota_exceeded');
    expectRecoveryParity(result, stackexchangeGetTagFaq, 'quota_exceeded');
  });

  it('handler-thrown invalid_id_or_url keeps carrying its hint', async () => {
    const fetchSpy = mockFetch(() => seOk({ items: [] }));

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'not-a-question',
    });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_id_or_url');
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_id_or_url');
    // Rejected before any upstream call.
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #21 — bad_parameter names the field Stack Exchange actually rejected
// ---------------------------------------------------------------------------

describe('bad_parameter attribution', () => {
  it('rejects an out-of-range userId locally, naming userId', async () => {
    const fetchSpy = mockFetch(() => seBadParameter('ids'));

    const result = await runToolContract(stackexchangeGetUser, { userId: 2147483648 });

    const error = wireError(result);
    expect(error.message).toContain('userId');
    expect(error.message).toContain('2147483647');
    expect(error.message).not.toContain('question ID');
    // The reason is one stackexchange_get_user declares — never invalid_id_or_url,
    // which that tool has no question-shaped input to justify.
    expect(error.data?.reason).toBe('invalid_user_id');
    expect(declaredReasons(stackexchangeGetUser)).toContain(error.data?.reason);
    expectRecoveryParity(result, stackexchangeGetUser, 'invalid_user_id');
    // Caught before the request goes out — the shared mapper is never reached.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts the largest in-range userId', async () => {
    mockFetch(() => seOk({ items: [] }));

    const result = await runToolContract(stackexchangeGetUser, { userId: 2147483647 });

    // Reaches the API and fails on the empty result set, not on the bound.
    expect(wireError(result).data?.reason).toBe('user_not_found');
  });

  it('reports a non-site rejection on stackexchange_get_tag_faq as a parameter problem', async () => {
    mockFetch(() => seBadParameter('pagesize'));

    const result = await runToolContract(stackexchangeGetTagFaq, {
      tag: 'python',
      pageSize: 30,
    });

    const error = wireError(result);
    // Pre-fix this was invalid_site, steering the caller to stackexchange_list_sites
    // for a rejection that has nothing to do with the site.
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(error.message).toContain('pagesize');
    expectRecoveryParity(result, stackexchangeGetTagFaq, 'invalid_parameter');
  });

  it('never reports a question ID problem on stackexchange_get_tag_faq', async () => {
    mockFetch(() => seBadParameter('ids'));

    const result = await runToolContract(stackexchangeGetTagFaq, { tag: 'python' });

    const error = wireError(result);
    expect(error.message).not.toContain('question ID');
    expect(error.data?.reason).not.toBe('invalid_id_or_url');
    expect(declaredReasons(stackexchangeGetTagFaq)).toContain(error.data?.reason);
  });

  it('never reports a question ID problem on stackexchange_get_user', async () => {
    mockFetch(() => seBadParameter('ids'));

    const result = await runToolContract(stackexchangeGetUser, { userId: 22656 });

    const error = wireError(result);
    expect(error.message).not.toContain('question ID');
    expect(error.data?.reason).not.toBe('invalid_id_or_url');
    expect(declaredReasons(stackexchangeGetUser)).toContain(error.data?.reason);
  });

  it('keeps the question-ID wording on stackexchange_get_thread, where it is correct', async () => {
    mockFetch(() => seBadParameter('ids'));

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: '2147483648',
    });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_id_or_url');
    expect(error.message).toBe('The question ID is not a valid Stack Exchange question ID.');
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_id_or_url');
  });

  it('reports a non-ids, non-site rejection on stackexchange_search_questions by field', async () => {
    mockFetch(() => seBadParameter('tagged'));

    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'generics',
      tags: ['not a tag'],
    });

    const error = wireError(result);
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(error.message).toContain('tagged');
    expectRecoveryParity(result, stackexchangeSearchQuestions, 'invalid_parameter');
  });
});

// ---------------------------------------------------------------------------
// #18 — the keyless paging wall reaches the caller as a declared reason
// ---------------------------------------------------------------------------

/**
 * SE's refusal to page past its keyless ceiling, reproduced live against
 * api.stackexchange.com on both `/search/advanced` and `/tags/{tag}/faq`: the
 * envelope carries `error_id: 403`, but the HTTP status line is 400 — the same
 * status `bad_parameter` arrives under, so only `error_name` separates them.
 */
const seAccessDenied = (
  errorMessage = 'page above 25 requires access token or app key',
): Response =>
  new Response(
    JSON.stringify({ error_id: 403, error_message: errorMessage, error_name: 'access_denied' }),
    { status: 400 },
  );

describe('paging depth limit', () => {
  it('paging_depth_limit on stackexchange_search_questions', async () => {
    mockFetch(() => seAccessDenied());

    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'python',
      page: 26,
    });

    const error = wireError(result);
    // Pre-fix a 403-flavoured envelope fell through to the framework's generic
    // HTTP classifier: -32602 with no reason and no recovery hint.
    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.data?.reason).toBe('paging_depth_limit');
    expect(declaredReasons(stackexchangeSearchQuestions)).toContain(error.data?.reason);
    expectRecoveryParity(result, stackexchangeSearchQuestions, 'paging_depth_limit');
    // The remedy is named on the wire, not just the failure.
    expect(wireText(result)).toContain('STACKEXCHANGE_API_KEY');
  });

  it('paging_depth_limit on stackexchange_get_tag_faq', async () => {
    mockFetch(() => seAccessDenied());

    const result = await runToolContract(stackexchangeGetTagFaq, { tag: 'python', page: 30 });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.data?.reason).toBe('paging_depth_limit');
    expectRecoveryParity(result, stackexchangeGetTagFaq, 'paging_depth_limit');
  });

  it('is not reported as invalid_parameter — the request was well formed', async () => {
    mockFetch(() => seAccessDenied());

    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'python',
      page: 26,
    });

    const error = wireError(result);
    expect(error.data?.reason).not.toBe('invalid_parameter');
    expect(error.code).not.toBe(JsonRpcErrorCode.ValidationError);
  });

  it('rejects page 0 at the schema, before any upstream call', async () => {
    const fetchSpy = mockFetch(() => seAccessDenied());

    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'q', page: 0 });

    expect(wireError(result).message).toContain('page');
    // A page below 1 never costs a quota unit — the schema stops it here.
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #17 — the excerpt reaches both wire surfaces from a real upstream payload
// ---------------------------------------------------------------------------

describe('search excerpt on the wire', () => {
  it('derives the excerpt from body_markdown and carries it on both surfaces', async () => {
    mockFetch(() =>
      seOk({
        items: [
          {
            question_id: 11227809,
            title: 'Why is a sorted array faster?',
            link: 'https://stackoverflow.com/q/11227809',
            score: 28000,
            answer_count: 27,
            is_answered: true,
            tags: ['java', 'performance'],
            body_markdown: 'It&#39;s branch prediction.\n\n    if (data[c] >= 128)\n\nWhy so fast?',
          },
        ],
      }),
    );

    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'sorted array' });

    expect(result.isError).toBeFalsy();
    const questions = (
      result.structuredContent as { questions: { excerpt?: string }[]; page: number }
    ).questions;
    expect(questions[0]!.excerpt).toBe(`It's branch prediction. Why so fast?`);
    expect((result.structuredContent as { page: number }).page).toBe(1);
    expect(wireText(result)).toContain(`It's branch prediction. Why so fast?`);
  });

  // -------------------------------------------------------------------------
  // #26 — markdown syntax stripped from the excerpt on both surfaces
  // -------------------------------------------------------------------------

  it('flattens a resolvable reference link, drops the definition and quote marker, and leaves an unresolved pair alone', async () => {
    mockFetch(() =>
      seOk({
        items: [
          {
            question_id: 37433157,
            title: 'Sending mail with an async SMTP client',
            link: 'https://stackoverflow.com/q/37433157',
            score: 12,
            answer_count: 2,
            is_answered: true,
            tags: ['python', 'tornado'],
            // Entity-encoded the way SE ships body_markdown — the quote marker
            // arrives as &gt;, so decoding has to precede the strip.
            body_markdown:
              '&gt; [Microsoft][SQL Server]Cannot open backup device.\n\nI have an [asynchronous API][1] which I&#39;m using to connect.\n\n  [1]: https://github.com/vuamitom/tornado-smtpclient\n',
          },
        ],
      }),
    );

    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'async smtp' });

    expect(result.isError).toBeFalsy();
    // Parsed through the tool's own output schema — the framework builds
    // structuredContent that way, so an undeclared field would be stripped here.
    const excerpt = stackexchangeSearchQuestions.output.parse(result.structuredContent).questions[0]
      ?.excerpt;
    expect(excerpt).toBe(
      "[Microsoft][SQL Server]Cannot open backup device. I have an asynchronous API which I'm using to connect.",
    );
    // The same prose on the format()-only surface, not just in the JSON one.
    const html = execFileSync(
      'bun',
      ['-e', 'console.write(Bun.markdown.html(await Bun.stdin.text()))'],
      {
        input: wireText(result),
        encoding: 'utf8',
      },
    );
    expect(html).toContain(
      "[Microsoft][SQL Server]Cannot open backup device. I have an asynchronous API which I'm using to connect.",
    );
  });
});

// ---------------------------------------------------------------------------
// #20 — opt-in comments reach both wire surfaces, empty distinct from unknown
// ---------------------------------------------------------------------------

const QUESTION_ID = 11227809;
const ANSWER_A = 11227902;
const ANSWER_B = 11227808;

/**
 * Route the whole getThread call graph. `answerComments` is the ONE combined
 * list `/answers/{ids}/comments` returns across every requested answer, and
 * `answerCommentsHasMore` reproduces a page SE cut short.
 */
const mockThreadFetch = (opts: {
  questionComments?: Record<string, unknown>[];
  answerComments?: Record<string, unknown>[];
  answerCommentsHasMore?: boolean;
}) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/comments')) {
      const isQuestionRoute = url.includes('/questions/');
      return seOk({
        items: isQuestionRoute ? (opts.questionComments ?? []) : (opts.answerComments ?? []),
        has_more: isQuestionRoute ? false : (opts.answerCommentsHasMore ?? false),
      });
    }
    if (url.includes('/answers')) {
      return seOk({
        items: [
          {
            answer_id: ANSWER_A,
            question_id: QUESTION_ID,
            score: 100,
            is_accepted: true,
            body: '<p>First answer.</p>',
          },
          {
            answer_id: ANSWER_B,
            question_id: QUESTION_ID,
            score: 20,
            is_accepted: false,
            body: '<p>Second answer.</p>',
          },
        ],
      });
    }
    return seOk({
      items: [
        {
          question_id: QUESTION_ID,
          title: 'Why is processing a sorted array faster?',
          link: 'https://stackoverflow.com/q/11227809',
          score: 28000,
          answer_count: 2,
          is_answered: true,
          tags: ['java'],
          body: '<p>Question body.</p>',
        },
      ],
    });
  });

interface WireThread {
  answers: { answerId: number; comments?: { commentId: number }[]; commentsTruncated?: boolean }[];
  comments?: { commentId: number; bodyMarkdown: string }[];
}

const wireThread = (result: ToolResult): WireThread => {
  expect(result.isError).toBeFalsy();
  return result.structuredContent as unknown as WireThread;
};

describe('get_thread comments on the wire', () => {
  it.each([
    './questions/11227809',
    'unix/questions/11227809',
    'https://stackoverflow.com/questions/11227809/title#comments',
  ])('reads the question without an answer lookup for legacy input %s', async (questionIdOrUrl) => {
    const fetchSpy = mockThreadFetch({});
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });
    expect(wireThread(result).answers.map((answer) => answer.answerId)).toEqual([
      ANSWER_A,
      ANSWER_B,
    ]);
    expect(wireText(result)).toContain(`**Question ID:** ${QUESTION_ID}`);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('costs no extra call and carries no comments by default', async () => {
    const fetchSpy = mockThreadFetch({});

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const thread = wireThread(result);
    expect(thread.comments).toBeUndefined();
    expect(thread.answers.every((a) => a.comments === undefined)).toBe(true);
    expect(wireText(result)).not.toMatch(/Comments/i);
  });

  it('carries markdown-normalized comments on both surfaces when opted in', async () => {
    mockThreadFetch({
      questionComments: [
        {
          comment_id: 900,
          post_id: QUESTION_ID,
          score: 3,
          creation_date: 1_711_712_583,
          body: 'Too bad we can&#39;t edit comments.',
          owner: {
            display_name: 'Peter Cordes',
            link: 'https://stackoverflow.com/users/224132/peter-cordes',
          },
        },
      ],
      answerComments: [
        {
          comment_id: 901,
          post_id: ANSWER_A,
          score: 12,
          creation_date: 1_708_378_290,
          body: 'This breaks on v3 — use <code>cmov</code> instead, see <a href="https://example.com/x">the note</a>.',
          owner: { display_name: 'Reviewer', link: 'https://stackoverflow.com/users/2/reviewer' },
        },
        { comment_id: 902, post_id: ANSWER_B, score: 0, body: 'Only works on POSIX.' },
      ],
    });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      includeComments: true,
    });

    const thread = wireThread(result);
    // Entity-decoded and inline markup converted — comments take the same
    // normalizeHtml pass a post body does.
    expect(thread.comments?.[0]?.bodyMarkdown).toBe("Too bad we can't edit comments.");
    const byId = new Map(thread.answers.map((a) => [a.answerId, a]));
    expect(byId.get(ANSWER_A)?.comments?.[0]?.commentId).toBe(901);
    expect(byId.get(ANSWER_B)?.comments?.[0]?.commentId).toBe(902);

    const text = wireText(result);
    expect(text).toContain(
      'This breaks on v3 — use `cmov` instead, see [the note](https://example.com/x).',
    );
    expect(text).toContain('Only works on POSIX.');
    expect(text).toContain("Too bad we can't edit comments.");
  });

  it('keeps a starved post distinguishable from a comment-free one on both surfaces', async () => {
    // The live shape: two answer IDs, one combined page, every comment belonging
    // to the first answer, has_more still set.
    mockThreadFetch({
      questionComments: [],
      answerComments: [{ comment_id: 901, post_id: ANSWER_A, score: 1, body: 'Present.' }],
      answerCommentsHasMore: true,
    });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      includeComments: true,
    });

    const thread = wireThread(result);
    const byId = new Map(thread.answers.map((a) => [a.answerId, a]));
    // JSON surface: absent, never an empty array.
    expect(byId.get(ANSWER_B)?.comments).toBeUndefined();
    expect(byId.get(ANSWER_B)?.comments).not.toEqual([]);
    // The question genuinely has none, and says so.
    expect(thread.comments).toEqual([]);

    // Rendered surface: the starved answer does not read as comment-free.
    const text = wireText(result);
    const starvedSection = text.slice(text.indexOf(`### Answer ${ANSWER_B}`));
    expect(starvedSection).toMatch(/unknown/i);
    expect(starvedSection).not.toMatch(/No comments/i);
    // ...while the question's genuinely empty list does.
    expect(text.slice(text.indexOf('## Question'), text.indexOf('## Answers'))).toMatch(
      /No comments/i,
    );
  });

  it('blames the caller for an `ids` rejection from the question comments route', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/questions/') && url.includes('/comments')) return seBadParameter('ids');
      if (url.includes('/comments')) return seOk({ items: [] });
      if (url.includes('/answers')) {
        return seOk({
          items: [
            {
              answer_id: ANSWER_A,
              question_id: QUESTION_ID,
              score: 1,
              is_accepted: false,
              body: '<p>A.</p>',
            },
          ],
        });
      }
      return seOk({
        items: [
          {
            question_id: QUESTION_ID,
            title: 'Q',
            link: 'https://stackoverflow.com/q/11227809',
            score: 1,
            answer_count: 1,
            is_answered: true,
            tags: ['java'],
            body: '<p>Q.</p>',
          },
        ],
      });
    });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      includeComments: true,
    });

    const error = wireError(result);
    // `ids` on /questions/{id}/comments IS the caller's question ID, so it
    // reuses the mapping the other /questions routes already carry.
    expect(error.data?.reason).toBe('invalid_id_or_url');
    expect(error.message).toBe('The question ID is not a valid Stack Exchange question ID.');
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_id_or_url');
  });

  it('does not blame the caller for an `ids` rejection from the batched answers comments route', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/answers/') && url.includes('/comments')) return seBadParameter('ids');
      if (url.includes('/comments')) return seOk({ items: [] });
      if (url.includes('/answers')) {
        return seOk({
          items: [
            {
              answer_id: ANSWER_A,
              question_id: QUESTION_ID,
              score: 1,
              is_accepted: false,
              body: '<p>A.</p>',
            },
          ],
        });
      }
      return seOk({
        items: [
          {
            question_id: QUESTION_ID,
            title: 'Q',
            link: 'https://stackoverflow.com/q/11227809',
            score: 1,
            answer_count: 1,
            is_answered: true,
            tags: ['java'],
            body: '<p>Q.</p>',
          },
        ],
      });
    });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      includeComments: true,
    });

    const error = wireError(result);
    // These `ids` are the answer IDs SE itself returned — telling the caller to
    // fix their question ID would send them after the wrong thing.
    expect(error.message).not.toContain('question ID');
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(declaredReasons(stackexchangeGetThread)).toContain(error.data?.reason);
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_parameter');
  });
});

describe('get_thread Share URLs and continuations', () => {
  const question = {
    question_id: QUESTION_ID,
    title: 'Question',
    link: 'https://stackoverflow.com/q/11227809',
    score: 1,
    answer_count: 4,
    accepted_answer_id: ANSWER_A,
    tags: [],
    body: '<p>Question body.</p>',
  };
  const answer = (id: number, parent = QUESTION_ID) => ({
    answer_id: id,
    question_id: parent,
    is_accepted: id === ANSWER_A,
    score: id === ANSWER_A ? 1 : id,
    body: `<p>Body ${id}.</p>`,
  });
  const linked = 11227807;

  it.each([false, true])(
    'reports the last successful quota when linked comments fail: %s',
    async (fail) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith(`/answers/${linked}/comments`)) {
          return fail
            ? seBadParameter('ids')
            : seOk({ items: [], quota_remaining: 92, quota_max: 302 });
        }
        if (path.endsWith(`/answers/${linked}`)) {
          return seOk({ items: [answer(linked)], quota_remaining: 93, quota_max: 301 });
        }
        if (path.endsWith('/comments')) return seOk({ items: [], quota_remaining: 94 });
        if (path.endsWith('/answers')) return seOk({ items: [answer(ANSWER_A)] });
        return seOk({ items: [question] });
      });
      const result = await runToolContract(stackexchangeGetThread, {
        questionIdOrUrl: `https://stackoverflow.com/questions/${QUESTION_ID}/title/${linked}#${linked}`,
        includeComments: true,
      });
      const latest = fail
        ? { quotaRemaining: 93, quotaMax: 301 }
        : { quotaRemaining: 92, quotaMax: 302 };

      expect(fetchSpy).toHaveBeenCalledTimes(6);
      expect(wireThread(result).answers.map((item) => item.answerId)).toContain(linked);
      expect(result.structuredContent).toMatchObject(latest);
      expect(allWireText(result)).toContain(`**Quota Remaining:** ${latest.quotaRemaining}`);
      expect(allWireText(result)).toContain(`**Quota Max:** ${latest.quotaMax}`);
      if (fail)
        expect(allWireText(result)).toContain('Could not read the linked answer’s comments');
    },
  );

  const fetchThread = (linkedResponse = () => seOk({ items: [answer(linked)] })) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = url.searchParams.get('page');
      if (url.pathname.endsWith(`/answers/${linked}`)) return linkedResponse();
      if (url.pathname.endsWith(`/answers/${ANSWER_A}`)) return seOk({ items: [answer(ANSWER_A)] });
      if (url.pathname.endsWith('/answers')) {
        return seOk({
          items: page === '3' ? [] : [answer(page === '2' ? ANSWER_B - 10 : ANSWER_B)],
          has_more: page !== '3',
        });
      }
      if (url.pathname.endsWith('/comments')) {
        const postId = url.pathname.split('/').at(-2);
        return seOk({
          has_more: page !== '2' && postId === String(QUESTION_ID),
          items:
            page === '2' || postId !== String(linked)
              ? []
              : [{ comment_id: 123, post_id: linked, body: 'Linked comment.', score: 1 }],
        });
      }
      return seOk({ items: [question] });
    });

  it.each([
    ['https://stackoverflow.com/a/11227807/987', 'stackoverflow.com'],
    ['https://stackoverflow.com/questions/11227809/title/11227807#11227807', 'stackoverflow.com'],
  ])('merges the target for %s alongside the accepted answer', async (questionIdOrUrl, site) => {
    const fetchSpy = fetchThread();
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl,
      maxAnswers: 1,
    });
    expect(wireThread(result).answers.map((a) => a.answerId)).toEqual([ANSWER_A, ANSWER_B, linked]);
    expect(wireText(result)).toContain(`Body ${linked}.`);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(
      fetchSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('site')),
    ).toEqual([site, site, site, site]);
  });

  it('uses the site from /q links', async () => {
    const fetchSpy = fetchThread();
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://unix.stackexchange.com/q/${QUESTION_ID}/987`,
    });
    expect(wireThread(result).answers[0]?.answerId).toBe(ANSWER_A);
    expect(wireText(result)).toContain(`**Question ID:** ${QUESTION_ID}`);
    expect(
      fetchSpy.mock.calls.every(([url]) => String(url).includes('site=unix.stackexchange.com')),
    ).toBe(true);
  });

  it('resolves an answer Share URL on the supplied fallback site if SE refuses its host', async () => {
    const fetchSpy = fetchThread();
    const fixture = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) =>
      new URL(String(input)).searchParams.get('site') === 'proxy.example'
        ? seBadParameter('No site found for name proxy.example')
        : fixture(input, init),
    );
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://proxy.example/a/${linked}/987`,
      site: 'stackoverflow',
    });
    expect(wireThread(result).answers.map((item) => item.answerId)).toContain(linked);
    expect(result.structuredContent).toMatchObject({
      siteConflict: { resolvedBy: 'site', site: 'stackoverflow', urlHost: 'proxy.example' },
    });
    expect(allWireText(result)).toContain('the question was read from site');
    const sites = fetchSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('site'));
    expect(sites).toEqual(['proxy.example', ...Array(4).fill('stackoverflow')]);
  });

  it('deduplicates a short target that is also accepted', async () => {
    const fetchSpy = fetchThread();
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://stackoverflow.com/a/${ANSWER_A}`,
      maxAnswers: 1,
    });
    expect(wireThread(result).answers.map((a) => a.answerId)).toEqual([ANSWER_A, ANSWER_B]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('reports a missing short target as answer_not_found on both surfaces', async () => {
    const fetchSpy = fetchThread(() => seOk({ items: [] }));
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://stackoverflow.com/a/${linked}`,
    });
    expect(wireError(result).data?.reason).toBe('answer_not_found');
    expectRecoveryParity(result, stackexchangeGetThread, 'answer_not_found');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing', () => seOk({ items: [] })],
    ['foreign', () => seOk({ items: [answer(linked, 10)] })],
    ['unavailable', () => new Response(null, { status: 503 })],
    ['throttled', () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } })],
  ])(
    'returns the question and baseline comments when a long target is %s',
    async (failure, reply) => {
      const fetchSpy = fetchThread(reply);
      const result = await runToolContract(stackexchangeGetThread, {
        questionIdOrUrl: `https://stackoverflow.com/questions/${QUESTION_ID}/title/${linked}#${linked}`,
        maxAnswers: 1,
        includeComments: true,
      });
      expect(wireThread(result).answers.map((a) => a.answerId)).toEqual([ANSWER_A, ANSWER_B]);
      expect(wireThread(result).comments).toEqual([]);
      const paths = fetchSpy.mock.calls.map(([url]) => new URL(String(url)).pathname);
      expect(paths).toHaveLength(6);
      expect(paths.at(-2)).toMatch(/\/comments$/);
      expect(paths.at(-1)).toBe(`/2.3/answers/${linked}`);
      if (failure === 'unavailable' || failure === 'throttled') {
        const notice =
          'Continue with answersPage: 2 and keep maxAnswers at 1. Could not read the linked answer from Stack Exchange.';
        expect(result.structuredContent).toMatchObject({ notice });
        expect(allWireText(result)).toContain(notice);
      }
    },
  );

  it('preserves caller cancellation during an optional answer fetch', async () => {
    const controller = new AbortController();
    fetchThread(() => {
      controller.abort();
      return new Response(null, { status: 503 });
    });
    const result = await runToolContract(
      stackexchangeGetThread,
      {
        questionIdOrUrl: `https://stackoverflow.com/questions/${QUESTION_ID}/title/${linked}`,
      },
      { context: { signal: controller.signal } },
    );
    expect(wireError(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('keeps a long linked target on later pages without injecting the accepted answer', async () => {
    const fetchSpy = fetchThread();
    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://stackoverflow.com/questions/${QUESTION_ID}/title/${linked}`,
      maxAnswers: 1,
      answersPage: 2,
      includeComments: true,
    });
    const thread = wireThread(result);
    expect(thread.answers.map((a) => a.answerId)).toEqual([linked, ANSWER_B - 10]);
    expect(thread.answers[0]?.comments?.map((comment) => comment.commentId)).toEqual([123]);
    expect(wireText(result)).toContain('Linked comment.');
    expect(fetchSpy).toHaveBeenCalledTimes(6);
  });

  it('splits 102 distinct answer IDs into stable comment batches of 100 and 2', async () => {
    const fetchSpy = fetchThread();
    const fixture = fetchSpy.getMockImplementation()!;
    const ids = Array.from({ length: 100 }, (_, index) => index + 1);
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/answers')) {
        return seOk({ items: ids.map((id) => answer(id)), has_more: true });
      }
      if (url.pathname.endsWith('/comments') && url.pathname.includes('/answers/')) {
        const batch = url.pathname.split('/').at(-2)!.split(';').map(Number);
        const post = batch.at(-1)!;
        return seOk({
          items: [{ comment_id: post + 100, post_id: post, body: `For ${post}.`, score: 1 }],
          has_more: batch.length === 2 && url.searchParams.get('page') !== '2',
        });
      }
      return fixture(input, init);
    });
    const params = {
      questionIdOrUrl: `https://stackoverflow.com/a/${linked}`,
      maxAnswers: 100,
      includeComments: true,
    };
    const first = await runToolContract(stackexchangeGetThread, params);
    const data = wireThread(first);
    expect(data.answers).toHaveLength(102);
    expect(data.answers[0]?.answerId).toBe(ANSWER_A);
    expect(data.answers[0]?.comments).toEqual([
      expect.objectContaining({ commentId: ANSWER_A + 100 }),
    ]);
    expect(data.answers.find((item) => item.answerId === 100)?.comments).toEqual([
      expect.objectContaining({ commentId: 200 }),
    ]);
    expect(data.answers.find((item) => item.answerId === linked)?.comments).toBeUndefined();
    expect(first.structuredContent).toMatchObject({ nextAnswerCommentsPage: 2, commentsCap: 100 });
    expect(allWireText(first)).toContain('at least one answer batch');
    const batches = () =>
      fetchSpy.mock.calls
        .map(([url]) => new URL(String(url)))
        .filter((url) => url.pathname.includes('/answers/') && url.pathname.endsWith('/comments'))
        .map((url) => [
          url.pathname,
          url.searchParams.get('page'),
          url.searchParams.get('pagesize'),
        ]);
    const firstBatches = batches();
    expect(firstBatches).toEqual([
      [`/2.3/answers/${ids.join(';')}/comments`, null, '100'],
      [`/2.3/answers/${linked};${ANSWER_A}/comments`, null, '100'],
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(7);
    fetchSpy.mockClear();

    const second = await runToolContract(stackexchangeGetThread, { ...params, commentsPage: 2 });
    expect(batches()).toEqual(firstBatches.map(([path]) => [path, '2', '100']));
    expect(second.structuredContent).not.toHaveProperty('nextAnswerCommentsPage');
    expect(
      wireThread(second).answers.find((item) => item.answerId === linked)?.comments,
    ).toBeUndefined();
    expect(wireText(second)).not.toContain('No comments.');
  });

  it.each(['answersPage', 'commentsPage'])(
    'declares the keyless %s limit and rejects page 0',
    async (field) => {
      const options = { questionIdOrUrl: String(QUESTION_ID), includeComments: true };
      const invalid = await runToolContract(stackexchangeGetThread, { ...options, [field]: 0 });
      expect(invalid.isError).toBe(true);
      expect(wireText(invalid)).toContain(field);

      const fetchSpy = fetchThread();
      const fixture = fetchSpy.getMockImplementation();
      fetchSpy.mockImplementation(async (input, init) =>
        new URL(String(input)).searchParams.get('page') === '26'
          ? new Response(
              JSON.stringify({
                error_id: 403,
                error_name: 'access_denied',
                error_message: 'page above 25 requires access token or app key',
              }),
              { status: 400 },
            )
          : fixture!(input, init),
      );
      const result = await runToolContract(stackexchangeGetThread, { ...options, [field]: 26 });
      expect(wireError(result).data?.reason).toBe('paging_depth_limit');
      expectRecoveryParity(result, stackexchangeGetThread, 'paging_depth_limit');
    },
  );

  it('names the next answers and comments pages, then reports an empty later slice', async () => {
    const fetchSpy = fetchThread();
    const first = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      maxAnswers: 1,
      includeComments: true,
    });
    expect(first.structuredContent).toMatchObject({
      nextAnswersPage: 2,
      nextQuestionCommentsPage: 2,
      notice: expect.stringContaining('answersPage: 2'),
    });
    const text = allWireText(first);
    expect(text).not.toContain('Raise the cap');
    expect(text).toContain('answersPage: 2');
    expect(text).toContain('commentsPage: 2');
    fetchSpy.mockClear();

    const later = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      maxAnswers: 1,
      answersPage: 2,
      includeComments: true,
      commentsPage: 2,
    });
    expect(wireThread(later).answers.map((a) => a.answerId)).toEqual([ANSWER_B - 10]);
    expect(wireThread(later).answers[0]?.comments).toBeUndefined();
    expect(later.structuredContent).not.toHaveProperty('nextQuestionCommentsPage');
    expect(wireText(later)).not.toContain('No comments.');
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    const end = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: String(QUESTION_ID),
      maxAnswers: 1,
      answersPage: 3,
    });
    expect(wireThread(end).answers).toEqual([]);
    expect(end.structuredContent).toMatchObject({ answersPage: 3 });
    expect(wireText(end)).toContain('No answers on page 3');
  });
});

// ---------------------------------------------------------------------------
// #24 — stackexchange_list_sites declares the reasons its page walk can raise
// ---------------------------------------------------------------------------

/**
 * Drive a call whose failure carries a transient code. `withRetry` sleeps
 * 1s/2s/4s before giving up, so fake timers advance those sleeps rather than
 * waiting them out. `afterEach` restores the real clock.
 */
const runTransient = async (run: () => Promise<ToolResult>): Promise<ToolResult> => {
  vi.useFakeTimers();
  const pending = run();
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(5_000);
  return pending;
};

/** The 1-based page a /sites request asked for. */
const pageOf = (input: unknown): number =>
  Number(new URL(String(input)).searchParams.get('page') ?? '1');

/** One /sites page, its single entry tagged with the page that served it. */
const sitePage = (
  page: number,
  opts: { hasMore?: boolean; quotaRemaining?: number } = {},
): Response =>
  seOk({
    items: [
      {
        name: `Site ${page}`,
        api_site_parameter: `site-${page}`,
        site_url: `https://site-${page}.example.com`,
      },
    ],
    has_more: opts.hasMore ?? false,
    ...(opts.quotaRemaining !== undefined ? { quota_remaining: opts.quotaRemaining } : {}),
  });

describe('stackexchange_list_sites error contract', () => {
  it('advertises a contract at all, so a recovery hint has something to resolve from', () => {
    // Pre-fix this tool declared no errors[], so every failure reached the
    // caller with no reason to branch on and no recovery hint.
    expect(declaredReasons(stackexchangeListSites).length).toBeGreaterThan(0);
  });

  it('carries every walked page onto both surfaces', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => sitePage(pageOf(input), { hasMore: pageOf(input) < 3 }));

    const result = await runToolContract(stackexchangeListSites, {});

    expect(result.isError).toBeFalsy();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    // Parsed through the tool's own output schema — a raw handler return would
    // not pin the emitted shape.
    const output = stackexchangeListSites.output.parse(result.structuredContent);
    expect(output.totalCount).toBe(3);
    expect(output.sites.map((s) => s.apiSiteParameter)).toEqual(['site-1', 'site-2', 'site-3']);
    // The pages past the first reach the rendered surface too, not just the JSON one.
    expect(wireText(result)).toContain('site-3');
  });

  it('declares quota_exceeded and stops the walk when quota lands at zero', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        sitePage(pageOf(input), { hasMore: true, quotaRemaining: 0 }),
      );

    const result = await runTransient(() => runToolContract(stackexchangeListSites, {}));

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('quota_exceeded');
    expect(declaredReasons(stackexchangeListSites)).toContain('quota_exceeded');
    expectRecoveryParity(result, stackexchangeListSites, 'quota_exceeded');
    // The walk never advanced past the page that reported the quota spent —
    // nine further requests against an exhausted quota is what the check buys.
    expect(fetchSpy.mock.calls.every((call) => pageOf(call[0]) === 1)).toBe(true);
    // And never re-sent: a spent quota is not retried.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('declares invalid_parameter for a rejected page-walk parameter', async () => {
    mockFetch(() => seBadParameter('pagesize'));

    const result = await runToolContract(stackexchangeListSites, {});

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(error.message).toContain('pagesize');
    expectRecoveryParity(result, stackexchangeListSites, 'invalid_parameter');
  });

  it('declares upstream_unavailable when the body is not JSON', async () => {
    mockFetch(() => new Response('<html>Bad Gateway</html>', { status: 200 }));

    const result = await runTransient(() => runToolContract(stackexchangeListSites, {}));

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('upstream_unavailable');
    expectRecoveryParity(result, stackexchangeListSites, 'upstream_unavailable');
  });

  it('carries upstream_unavailable from the shared parse path on a sibling tool', async () => {
    mockFetch(() => new Response('<html>Bad Gateway</html>', { status: 200 }));

    const result = await runTransient(() =>
      runToolContract(stackexchangeSearchQuestions, { query: 'generics' }),
    );

    // The throw site is shared, so the reason it puts on the wire has to be one
    // every calling tool declares — not one only stackexchange_list_sites has.
    expect(wireError(result).data?.reason).toBe('upstream_unavailable');
    expectRecoveryParity(result, stackexchangeSearchQuestions, 'upstream_unavailable');
  });

  it('declares upstream_unavailable for a 400-wrapped temporarily_unavailable envelope', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unmocked fetch'))
      .mockImplementation(async () =>
        seEnvelope('temporarily_unavailable', 503, 'Some or all of the API is unavailable.'),
      );

    const result = await runTransient(() => runToolContract(stackexchangeListSites, {}));

    const error = wireError(result);
    // Pre-fix: -32602, a caller parameter error, after one request.
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('upstream_unavailable');
    expectRecoveryParity(result, stackexchangeListSites, 'upstream_unavailable');
    // Retried like a 5xx: the full ladder ran.
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
});

// ---------------------------------------------------------------------------
// #30 — throttling and queue sheds reach every tool's contract
// ---------------------------------------------------------------------------

/** SE's method-error envelope; every method error arrives on HTTP 400. */
function seEnvelope(errorName: string, errorId: number, errorMessage: string): Response {
  return new Response(
    JSON.stringify({ error_id: errorId, error_message: errorMessage, error_name: errorName }),
    { status: 400 },
  );
}

/** SE's throttle once an IP's daily quota is spent — the wait runs to hours. */
const throttleViolation = () =>
  seEnvelope(
    'throttle_violation',
    502,
    'too many requests from this IP, more requests available in 83980 seconds',
  );

/** A request that never answers until its signal aborts — holds the pacer's one slot. */
const hangUntilAborted = async (_input: unknown, init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** One minimal valid call per tool, each reaching Stack Exchange first thing. */
const TOOL_CALLS: ReadonlyArray<readonly [string, Contracted, () => Promise<ToolResult>]> = [
  [
    'stackexchange_get_answers',
    stackexchangeGetAnswers,
    () => runToolContract(stackexchangeGetAnswers, { answerIdsOrUrls: [70974264] }),
  ],
  [
    'stackexchange_find_users',
    stackexchangeFindUsers,
    () => runToolContract(stackexchangeFindUsers, { name: 'Jon Skeet' }),
  ],
  [
    'stackexchange_get_top_answerers',
    stackexchangeGetTopAnswerers,
    () => runToolContract(stackexchangeGetTopAnswerers, { tag: 'python' }),
  ],
  [
    'stackexchange_get_post_revisions',
    stackexchangeGetPostRevisions,
    () => runToolContract(stackexchangeGetPostRevisions, { postIdOrUrl: ['70974264'] }),
  ],
  [
    'stackexchange_search_questions',
    stackexchangeSearchQuestions,
    () => runToolContract(stackexchangeSearchQuestions, { query: 'generics' }),
  ],
  [
    'stackexchange_get_thread',
    stackexchangeGetThread,
    () => runToolContract(stackexchangeGetThread, { questionIdOrUrl: '11227809' }),
  ],
  [
    'stackexchange_get_tag_faq',
    stackexchangeGetTagFaq,
    () => runToolContract(stackexchangeGetTagFaq, { tag: 'python' }),
  ],
  [
    'stackexchange_get_user',
    stackexchangeGetUser,
    () => runToolContract(stackexchangeGetUser, { userId: 22656 }),
  ],
  [
    'stackexchange_list_sites',
    stackexchangeListSites,
    () => runToolContract(stackexchangeListSites, {}),
  ],
];

describe('throttling on the wire', () => {
  it.each(TOOL_CALLS)('throttled on %s', async (_name, def, run) => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unmocked fetch'))
      .mockImplementationOnce(async () => throttleViolation());

    const result = await run();

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data).toMatchObject({ reason: 'throttled', retryAfter: 83_980 });
    expectRecoveryParity(result, def, 'throttled');
    for (const phrase of [
      'method across sites',
      'HTTP 429',
      'throttle_violation',
      'hours',
      'daily quota',
      'STACKEXCHANGE_API_KEY',
      '10,000',
    ]) {
      expect(error.data?.recovery?.hint).toContain(phrase);
      expect(wireText(result)).toContain(phrase);
    }
    // The wait reaches format()-only clients too, not just the JSON surface.
    expect(wireText(result)).toContain('83980 seconds');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('sends nothing on the call after a throttle names its wait', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unmocked fetch'))
      .mockImplementationOnce(async () => throttleViolation());

    await runToolContract(stackexchangeListSites, {});
    const result = await runToolContract(stackexchangeListSites, {});

    const error = wireError(result);
    expect(error.data?.reason).toBe('throttled');
    expectRecoveryParity(result, stackexchangeListSites, 'throttled');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(TOOL_CALLS)('pacer_shed on %s', async (_name, def, run) => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<Response>();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unmocked fetch'))
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(hangUntilAborted);

    // Two actual requests hold the shared slot past the queued call's wait budget.
    const initial = runToolContract(stackexchangeListSites, {});
    const holder = runToolContract(stackexchangeListSites, {});
    const pending = run();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    first.resolve(seOk({ items: [] }));
    await vi.advanceTimersByTimeAsync(25_001);
    const [result] = await Promise.all([pending, initial, holder]);

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data?.reason).toBe('pacer_shed');
    expect(typeof error.data?.retryAfter).toBe('number');
    expectRecoveryParity(result, def, 'pacer_shed');
    expect(wireText(result)).toContain(`${error.data?.retryAfter} seconds`);
    // The queued call never reached Stack Exchange.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// #25 — an unrecognized API key is a deployment fault, not a caller one
// ---------------------------------------------------------------------------

/**
 * SE's rejection of a key it does not recognize, reproduced live against
 * api.stackexchange.com: `bad_parameter` on HTTP 400, whose `error_message` is
 * prose naming the `key` parameter rather than the bare name of a refused field.
 */
const UNRECOGNIZED_KEY_MESSAGE = "`key` doesn't match a known application";

/** Not a credential — a placeholder that must never reach either wire surface. */
const FAKE_CONFIGURED_KEY = 'placeholder-not-a-real-stack-apps-key';

/** Assert the failure reads as the deployment's problem, on both surfaces. */
const expectDeploymentFault = (result: ToolResult, def: Contracted): void => {
  const error = wireError(result);
  expect(error.code).toBe(JsonRpcErrorCode.ConfigurationError);
  expect(error.data?.reason).toBe('invalid_api_key');
  expect(declaredReasons(def)).toContain('invalid_api_key');
  expectRecoveryParity(result, def, 'invalid_api_key');
  // The remedy names the environment variable an operator has to fix.
  expect(error.message).toContain('STACKEXCHANGE_API_KEY');
  expect(wireText(result)).toContain('STACKEXCHANGE_API_KEY');
};

describe('unrecognized API key', () => {
  beforeEach(() => {
    mockFetch(() => seBadParameter(UNRECOGNIZED_KEY_MESSAGE));
  });

  it.each(TOOL_CALLS)('is a configuration fault on %s', async (_name, def, run) => {
    expectDeploymentFault(await run(), def);
  });

  it('is never reported as invalid_site', async () => {
    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'generics',
      site: 'stackoverflow',
    });

    const error = wireError(result);
    // The site was fine. Steering the caller to stackexchange_list_sites would
    // send them after a value that is not the problem.
    expect(error.data?.reason).not.toBe('invalid_site');
    expect(wireText(result)).not.toContain('stackexchange_list_sites');
  });

  it('never quotes the prose back as the name of a refused parameter', async () => {
    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'generics' });

    const error = wireError(result);
    // Pre-fix: `Stack Exchange rejected the "`key` doesn't match a known
    // application" parameter.` — a sentence presented as a field name.
    expect(error.data?.reason).not.toBe('invalid_parameter');
    expect(error.message).not.toContain("doesn't match a known application");
  });

  it('never echoes the configured key onto either surface', async () => {
    initStackExchangeService({} as AppConfig, {} as StorageService, FAKE_CONFIGURED_KEY);

    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'generics' });

    expectDeploymentFault(result, stackexchangeSearchQuestions);
    // The whole envelope, not just the message — data and content[] included.
    expect(JSON.stringify(result)).not.toContain(FAKE_CONFIGURED_KEY);
  });
});

describe('field-name rejections are untouched by the key classification', () => {
  it('leaves a genuine field-name rejection on invalid_parameter', async () => {
    mockFetch(() => seBadParameter('pagesize'));

    const result = await runToolContract(stackexchangeGetTagFaq, { tag: 'python', pageSize: 30 });

    const error = wireError(result);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(error.message).toContain('pagesize');
    expectRecoveryParity(result, stackexchangeGetTagFaq, 'invalid_parameter');
  });

  it('does not fire on a field name that merely contains "key"', async () => {
    // The classification is anchored to the start of the message, so a field
    // name with "key" inside it stays a caller parameter problem.
    mockFetch(() => seBadParameter('monkey'));

    const result = await runToolContract(stackexchangeSearchQuestions, { query: 'generics' });

    const error = wireError(result);
    expect(error.data?.reason).toBe('invalid_parameter');
    expect(error.message).toContain('monkey');
  });

  it('leaves the unknown-site rejection on invalid_site', async () => {
    mockFetch(() => seBadParameter(UNKNOWN_SITE_MESSAGE));

    const result = await runToolContract(stackexchangeSearchQuestions, {
      query: 'generics',
      site: 'notarealsite',
    });

    expect(wireError(result).data?.reason).toBe('invalid_site');
    expectRecoveryParity(result, stackexchangeSearchQuestions, 'invalid_site');
  });
});

// ---------------------------------------------------------------------------
// #34 — a question URL carries its own site
// ---------------------------------------------------------------------------

/** One request the service sent upstream, decoded for assertions. */
interface SentRequest {
  params: Record<string, string>;
  path: string;
  site: string | null;
}

const HEREDOC_TITLE =
  'How do you use output redirection in combination with here-documents and cat?';
const ASP_NET_TITLE = 'Throwing exceptions in ASP.NET C#';

/**
 * Route the getThread call graph and record every request. The question is
 * served from whichever ID the path names, and its title depends on the site
 * the request named, so a thread fetched from the wrong site is visible on
 * both surfaces — Stack Overflow's 88490 is an unrelated ASP.NET question.
 * The question `link` is on the site's canonical host, as Stack Exchange
 * returns it whatever alias was sent (`arqade.com` comes back on
 * `gaming.stackexchange.com`); `linkHost` sets it where the sent site is an
 * alias. A site in `unknownSites` draws SE's live "No site found" rejection;
 * `transient` answers the first `times` requests naming its site with SE's
 * 503 envelope, which the service retries like a 5xx. Anything not addressed
 * to the Stack Exchange API is refused, so a test can never reach the network.
 */
const recordThreadFetch = (
  opts: {
    acceptedAnswerId?: number;
    questionItems?: boolean;
    linkHost?: string;
    unknownSites?: string[];
    transient?: { site: string; times: number };
  } = {},
) => {
  const sent: SentRequest[] = [];
  let transientLeft = opts.transient?.times ?? 0;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://api.stackexchange.com') {
      throw new Error(`Unmocked fetch: ${url.origin}`);
    }
    const params = Object.fromEntries([...url.searchParams].filter(([k]) => k !== 'key')) as Record<
      string,
      string
    >;
    const path = url.pathname.replace(/^\/2\.3/, '');
    const sentSite = url.searchParams.get('site');
    sent.push({ path, site: sentSite, params });
    if (path === '/sites') return seOk({ items: [] });

    if (sentSite && opts.unknownSites?.includes(sentSite)) {
      return seBadParameter(`No site found for name \`${sentSite}\``);
    }
    if (sentSite === opts.transient?.site && transientLeft > 0) {
      transientLeft--;
      return seEnvelope('temporarily_unavailable', 503, 'Some or all of the API is unavailable.');
    }
    if (path.endsWith('/comments')) return seOk({ items: [] });
    if (path.startsWith('/answers/')) {
      return seOk({
        items: [{ answer_id: 5, question_id: 1, score: 1, is_accepted: true, body: '<p>A.</p>' }],
      });
    }
    if (path.endsWith('/answers')) {
      return seOk({
        items: [{ answer_id: 7, question_id: 1, score: 3, is_accepted: false, body: '<p>B.</p>' }],
      });
    }
    const id = Number(path.split('/')[2]);
    if (opts.questionItems === false) return seOk({ items: [] });
    const site = url.searchParams.get('site') ?? '';
    const linkHost =
      opts.linkHost ??
      (site.includes('.')
        ? site.replace(/^www\./, '')
        : site === 'stackoverflow'
          ? 'stackoverflow.com'
          : `${site}.stackexchange.com`);
    return seOk({
      items: [
        {
          question_id: id,
          title: site === 'stackoverflow' ? ASP_NET_TITLE : HEREDOC_TITLE,
          link: `https://${linkHost}/questions/${id}`,
          score: 1,
          answer_count: 1,
          is_answered: true,
          tags: ['bash'],
          body: '<p>Body.</p>',
          ...(opts.acceptedAnswerId ? { accepted_answer_id: opts.acceptedAnswerId } : {}),
        },
      ],
    });
  });
  return { spy, sent };
};

/**
 * Refuse every upstream call — for inputs that must be rejected before any
 * request. Answered with a non-retryable rejection rather than a thrown network
 * error, which the service would retry until the test timed out.
 */
const refuseFetch = () => mockFetch(() => seBadParameter('unexpected request'));

/** Every text block of `content[]` — the enrichment trailer is a block of its own. */
const allText = (result: ToolResult): string =>
  result.content.map((block) => (block as { text?: string }).text ?? '').join('\n');

describe('get_thread site resolution — unchanged shapes (characterization)', () => {
  it('sends the default site, unchanged, for a bare numeric ID', async () => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '11227809' });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => [r.path, r.params])).toEqual([
      [
        '/questions/11227809',
        { site: 'stackoverflow', filter: '!2vHqlW)1idY*y*4O4HFN67yFvg7vfdDXn)ZlC0*rKy' },
      ],
      [
        '/questions/11227809/answers',
        { site: 'stackoverflow', filter: 'withbody', sort: 'votes', pagesize: '10' },
      ],
    ]);
  });

  it.each([
    ['superuser', 'superuser'],
    ['unix', 'unix'],
    ['unix.stackexchange.com', 'unix.stackexchange.com'],
  ])('sends an explicit site %s verbatim for a bare numeric ID', async (site, sentSite) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: '88490',
      site,
    });

    expect(result.isError).toBeFalsy();
    expect(sent.length).toBe(2);
    expect(sent.every((r) => r.site === sentSite)).toBe(true);
  });

  it.each([
    ['https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster', {}],
    ['https://stackoverflow.com/questions/11227809', { site: 'stackoverflow' }],
    ['stackoverflow.com/questions/11227809/why', {}],
  ])('reads question 11227809 from the Stack Overflow URL %s', async (questionIdOrUrl, extra) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl, ...extra });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { questionId: number }).questionId).toBe(11227809);
    expect(sent.map((r) => [r.path, r.site])).toEqual([
      ['/questions/11227809', 'stackoverflow.com'],
      ['/questions/11227809/answers', 'stackoverflow.com'],
    ]);
  });

  it('returns the URL’s own question when the matching api_site_parameter is passed', async () => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://unix.stackexchange.com/questions/88490/how-do-i-use-a-heredoc',
      site: 'unix',
    });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { title: string }).title).toBe(HEREDOC_TITLE);
    expect(wireText(result)).toContain('here-documents');
    expect(sent[0]?.path).toBe('/questions/88490');
  });

  it.each([
    'https://stackoverflow.com/users/22656/jon-skeet',
    'https://stackoverflow.com/questions/tagged/python',
  ])('rejects %s as invalid_id_or_url before any request', async (questionIdOrUrl) => {
    const fetchSpy = refuseFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });

    expect(wireError(result).data?.reason).toBe('invalid_id_or_url');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/**
 * Inputs 0.1.17 answered with the right thread: it took the number after the
 * first `/questions/` anywhere in the text and read it from `site`, so any of
 * these returned the intended question when `site` named its site.
 */
describe('get_thread site resolution — shapes 0.1.17 answered correctly (characterization)', () => {
  it.each([
    [
      'https://arqade.com/questions/417783/auto-bridge',
      'gaming',
      'gaming.stackexchange.com',
      417783,
      'arqade.com',
    ],
    [
      'https://programmers.stackexchange.com/questions/225924/fail-fast',
      'softwareengineering',
      'softwareengineering.stackexchange.com',
      225924,
      'programmers.stackexchange.com',
    ],
    ['/questions/88490/how-do-i-use-a-heredoc', 'unix', undefined, 88490, 'unix'],
    [
      '<https://unix.stackexchange.com/questions/88490>',
      'unix',
      undefined,
      88490,
      'unix.stackexchange.com',
    ],
    [
      'https://web.archive.org/web/2015/https://unix.stackexchange.com/questions/88490/x',
      'unix',
      undefined,
      88490,
      'unix.stackexchange.com',
    ],
    [
      'ftp://stackoverflow.com/questions/11227809',
      'stackoverflow',
      undefined,
      11227809,
      'stackoverflow.com',
    ],
  ])(
    'still reads %s with site %j',
    async (questionIdOrUrl, site, linkHost, questionId, sentSite) => {
      const { sent } = recordThreadFetch(linkHost ? { linkHost } : {});

      const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl, site });

      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { questionId: number }).questionId).toBe(questionId);
      expect(sent.map((r) => [r.path, r.site])).toEqual([
        [`/questions/${questionId}`, sentSite],
        [`/questions/${questionId}/answers`, sentSite],
      ]);
    },
  );

  it('still reads a translation-proxy URL from the explicit site, and says why', async () => {
    const proxy = 'stackoverflow-com.translate.goog';
    const { sent } = recordThreadFetch({ unknownSites: [proxy] });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://${proxy}/questions/88490/x?_x_tr_sl=en&_x_tr_tl=de`,
      site: 'stackoverflow',
    });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { questionId: number }).questionId).toBe(88490);
    // The host is tried once, then the 0.1.17 request — question and answers
    // from the supplied site.
    expect(sent.map((r) => [r.path, r.site])).toEqual([
      ['/questions/88490', proxy],
      ['/questions/88490', 'stackoverflow'],
      ['/questions/88490/answers', 'stackoverflow'],
    ]);
    expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toEqual({
      resolvedBy: 'site',
      urlHost: proxy,
      site: 'stackoverflow',
    });
    expect(allText(result)).toContain(
      `${proxy} is not a Stack Exchange site, so the question was read from site "stackoverflow"`,
    );
  });

  it('sends a refused URL host once — retries after a transient failure go to the explicit site alone', async () => {
    const proxy = 'unix-stackexchange-com.translate.goog';
    const { sent } = recordThreadFetch({
      unknownSites: [proxy],
      transient: { site: 'unix', times: 2 },
    });

    const result = await runTransient(() =>
      runToolContract(stackexchangeGetThread, {
        questionIdOrUrl: `https://${proxy}/questions/88490/x`,
        site: 'unix',
      }),
    );

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { title: string }).title).toBe(HEREDOC_TITLE);
    // Attempts 2 and 3 skip the host Stack Exchange already refused.
    expect(sent.map((r) => [r.path, r.site])).toEqual([
      ['/questions/88490', proxy],
      ['/questions/88490', 'unix'],
      ['/questions/88490', 'unix'],
      ['/questions/88490', 'unix'],
      ['/questions/88490/answers', 'unix'],
    ]);
    expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toEqual({
      resolvedBy: 'site',
      urlHost: proxy,
      site: 'unix',
    });
  });

  it('keeps invalid_site for a translation-proxy URL sent without site, after one request', async () => {
    const proxy = 'stackoverflow-com.translate.goog';
    const { spy, sent } = recordThreadFetch({ unknownSites: [proxy] });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: `https://${proxy}/questions/88490`,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(sent[0]?.site).toBe(proxy);
    expect(wireError(result).data?.reason).toBe('invalid_site');
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_site');
  });

  it('reports the fallback site, not the URL host, when the supplied site is unknown too', async () => {
    const { sent } = recordThreadFetch({ unknownSites: ['example.com', 'notasite'] });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://example.com/questions/1',
      site: 'notasite',
    });

    expect(sent.map(({ site, path }) => [site, path])).toEqual([
      ['example.com', '/questions/1'],
      ['notasite', '/questions/1'],
      [null, '/sites'],
    ]);
    const error = wireError(result);
    expect(error.data?.reason).toBe('invalid_site');
    expect(error.message).toContain('notasite');
  });
});

describe('get_thread site resolution — a URL carries its site', () => {
  it('reads the issue’s Unix & Linux URL from Unix & Linux, not Stack Overflow', async () => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://unix.stackexchange.com/questions/88490/how-do-i-use-a-heredoc',
    });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => r.site)).toEqual(['unix.stackexchange.com', 'unix.stackexchange.com']);
    expect((result.structuredContent as { title: string }).title).toBe(HEREDOC_TITLE);
    expect(wireText(result)).toContain('here-documents');
    expect(wireText(result)).not.toContain('ASP.NET');
  });

  it.each([
    [
      'https://stackoverflow.com/questions/11227809/why-is-processing',
      11227809,
      'stackoverflow.com',
    ],
    ['https://superuser.com/questions/1941255/no-access', 1941255, 'superuser.com'],
    ['https://askubuntu.com/questions/1570647', 1570647, 'askubuntu.com'],
    ['https://ru.stackoverflow.com/questions/1627572/c', 1627572, 'ru.stackoverflow.com'],
    ['https://meta.stackexchange.com/questions/420225', 420225, 'meta.stackexchange.com'],
    ['https://unix.stackexchange.com/questions/88490', 88490, 'unix.stackexchange.com'],
    ['https://unix.meta.stackexchange.com/questions/9311', 9311, 'unix.meta.stackexchange.com'],
    ['https://meta.unix.stackexchange.com/questions/9311', 9311, 'meta.unix.stackexchange.com'],
    ['https://stackapps.com/questions/12113/placeholder', 12113, 'stackapps.com'],
    ['https://mathoverflow.net/questions/7155', 7155, 'mathoverflow.net'],
    ['https://www.stackoverflow.com/questions/11227809', 11227809, 'stackoverflow.com'],
    ['http://Unix.StackExchange.com/questions/88490', 88490, 'unix.stackexchange.com'],
    ['unix.stackexchange.com/questions/88490/how', 88490, 'unix.stackexchange.com'],
    ['https://stackoverflow.com./questions/11227809', 11227809, 'stackoverflow.com'],
    [
      '  https://unix.stackexchange.com/questions/88490/x?noredirect=1#comment1  ',
      88490,
      'unix.stackexchange.com',
    ],
  ])('sends the host of %s as site', async (questionIdOrUrl, questionId, site) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => [r.path, r.site])).toEqual([
      [`/questions/${questionId}`, site],
      [`/questions/${questionId}/answers`, site],
    ]);
  });

  it('reads a fully qualified host (trailing dot) as its site, never as one off the network', async () => {
    // Live, Stack Exchange answers the dotted form with "No site found".
    const { sent } = recordThreadFetch({ unknownSites: ['stackoverflow.com.'] });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://stackoverflow.com./questions/11227809/why',
      site: 'stackoverflow',
    });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => [r.path, r.site])).toEqual([
      ['/questions/11227809', 'stackoverflow.com'],
      ['/questions/11227809/answers', 'stackoverflow.com'],
    ]);
    expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toBeUndefined();
    expect(allText(result)).not.toContain('is not a Stack Exchange site');
  });

  it('carries the URL’s site onto the accepted-answer and comment routes', async () => {
    const { sent } = recordThreadFetch({ acceptedAnswerId: 5 });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://unix.stackexchange.com/questions/88490',
      includeComments: true,
    });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => r.path)).toEqual([
      '/questions/88490',
      '/questions/88490/answers',
      '/answers/5',
      '/questions/88490/comments',
      '/answers/5;7/comments',
    ]);
    expect(sent.every((r) => r.site === 'unix.stackexchange.com')).toBe(true);
  });

  it('reports a missing question against the URL’s site', async () => {
    recordThreadFetch({ questionItems: false });

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://unix.stackexchange.com/questions/88490',
    });

    const error = wireError(result);
    expect(error.data?.reason).toBe('question_not_found');
    expect(error.message).toContain('unix.stackexchange.com');
  });

  it.each([
    ['https://unix.stackexchange.com/questions/88490', 'unix', undefined],
    ['https://unix.stackexchange.com/questions/88490', 'unix.stackexchange.com', undefined],
    ['https://unix.stackexchange.com/questions/88490', ' Unix ', undefined],
    ['https://stackoverflow.com/questions/11227809', 'stackoverflow', undefined],
    ['https://stackoverflow.com/questions/11227809', 'stackoverflow.com', undefined],
    ['https://stackoverflow.com/questions/11227809', 'www.stackoverflow.com', undefined],
    ['https://ru.stackoverflow.com/questions/1627572', 'ru.stackoverflow', undefined],
    ['https://meta.stackexchange.com/questions/420225', 'meta', undefined],
    ['https://unix.meta.stackexchange.com/questions/9311', 'unix.meta', undefined],
    [
      'https://meta.unix.stackexchange.com/questions/9311',
      'unix.meta',
      'unix.meta.stackexchange.com',
    ],
    ['https://askubuntu.com/questions/1570647', 'askubuntu', undefined],
    ['https://mathoverflow.net/questions/7155', 'mathoverflow.net', undefined],
    ['https://arqade.com/questions/417783', 'gaming', 'gaming.stackexchange.com'],
    ['https://arqade.com/questions/417783', 'arqade.com', 'gaming.stackexchange.com'],
    [
      'https://programmers.stackexchange.com/questions/225924',
      'softwareengineering',
      'softwareengineering.stackexchange.com',
    ],
  ])(
    'reads %s from its host and reports nothing for the matching site %j',
    async (questionIdOrUrl, site, linkHost) => {
      const { sent } = recordThreadFetch(linkHost ? { linkHost } : {});

      const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl, site });

      expect(result.isError).toBeFalsy();
      const host = new URL(questionIdOrUrl).hostname.replace(/^www\./, '');
      expect(sent.length).toBe(2);
      expect(sent.every((r) => r.site === host)).toBe(true);
      expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toBeUndefined();
      expect(allText(result)).not.toContain('was ignored');
    },
  );

  it.each([
    '/questions/88490/how-do-i-use-a-heredoc',
    // No scheme in front of the inner host, so nothing marks where it starts.
    'https://web.archive.org/web/2020/unix.stackexchange.com/questions/88490/x',
    // `.` and `..` are relative-path segments, not hosts.
    './questions/88490',
    '../questions/88490',
    'see ./questions/88490',
    'https://./questions/88490',
  ])('reads the hostless /questions/ path %s from site', async (questionIdOrUrl) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl,
      site: 'unix',
    });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => r.site)).toEqual(['unix', 'unix']);
    expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toBeUndefined();
    expect(allText(result)).not.toContain('is not a Stack Exchange site');
  });

  it.each([
    '/questions/88490/how-do-i-use-a-heredoc',
    './questions/88490',
    '../questions/88490',
    'see ./questions/88490',
    'https://./questions/88490',
  ])('reads the hostless /questions/ path %s from the default site', async (questionIdOrUrl) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => r.site)).toEqual(['stackoverflow', 'stackoverflow']);
    expect((result.structuredContent as { title: string }).title).toBe(ASP_NET_TITLE);
  });

  it.each([
    ['<https://unix.stackexchange.com/questions/88490>', 'unix.stackexchange.com'],
    [
      'https://web.archive.org/web/2015/https://unix.stackexchange.com/questions/88490/x',
      'unix.stackexchange.com',
    ],
    ['ftp://stackoverflow.com/questions/11227809', 'stackoverflow.com'],
    ['https://user@unix.stackexchange.com:443/questions/88490', 'unix.stackexchange.com'],
    ['<unix.stackexchange.com/questions/88490>', 'unix.stackexchange.com'],
    ['see unix.stackexchange.com/questions/88490', 'unix.stackexchange.com'],
    ['[heredoc](unix.stackexchange.com/questions/88490)', 'unix.stackexchange.com'],
    ['"unix.stackexchange.com/questions/88490"', 'unix.stackexchange.com'],
    ["'unix.stackexchange.com/questions/88490'", 'unix.stackexchange.com'],
    ['`unix.stackexchange.com/questions/88490`', 'unix.stackexchange.com'],
  ])('takes the host in front of /questions/ in %s', async (questionIdOrUrl, host) => {
    const { sent } = recordThreadFetch();

    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });

    expect(result.isError).toBeFalsy();
    expect(sent.map((r) => r.site)).toEqual([host, host]);
  });
});

describe('get_thread site resolution — a site the URL contradicts', () => {
  it.each([
    ['https://unix.stackexchange.com/questions/88490', 'superuser', 'unix.stackexchange.com'],
    ['https://unix.stackexchange.com/questions/88490', 'stackoverflow', 'unix.stackexchange.com'],
    ['https://ru.stackoverflow.com/questions/1627572', 'stackoverflow', 'ru.stackoverflow.com'],
    ['https://stackoverflow.com/questions/11227809', 'meta.stackoverflow', 'stackoverflow.com'],
    ['https://unix.meta.stackexchange.com/questions/9311', 'unix', 'unix.meta.stackexchange.com'],
    ['https://stackoverflow.com/questions/11227809', 'superuser.com', 'stackoverflow.com'],
  ])(
    'reads %s from its host, ignores site %j, and says so on both surfaces',
    async (questionIdOrUrl, site, host) => {
      const { sent } = recordThreadFetch();

      const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl, site });

      expect(result.isError).toBeFalsy();
      expect(sent.length).toBe(2);
      expect(sent.every((r) => r.site === host)).toBe(true);
      expect((result.structuredContent as { siteConflict?: unknown }).siteConflict).toEqual({
        resolvedBy: 'url_host',
        urlHost: host,
        site,
      });
      expect(allText(result)).toContain(
        `site "${site}" was ignored — the question was read from ${host}`,
      );
    },
  );

  it('advertises no site_mismatch reason — a contradicting site is never an error', () => {
    expect(declaredReasons(stackexchangeGetThread)).not.toContain('site_mismatch');
  });
});

describe('get_thread site resolution — a host off the network', () => {
  it.each([
    ['https://github.com/questions/123/how', 'github.com'],
    ['https://stackexchange.com/questions/123', 'stackexchange.com'],
    ['https://stackoverflow.com.evil.example/questions/123', 'stackoverflow.com.evil.example'],
    ['https://notstackoverflow.com/questions/123', 'notstackoverflow.com'],
    ['https://example.com/questions/123', 'example.com'],
  ])(
    'sends %s upstream and surfaces the unknown-site rejection as invalid_site',
    async (questionIdOrUrl, host) => {
      // The live wording for an unknown host, verified for example.com.
      const fetchSpy = mockFetch(() => seBadParameter(`No site found for name \`${host}\``));

      const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(new URL(String(fetchSpy.mock.calls[0]?.[0])).searchParams.get('site')).toBe(host);
      const error = wireError(result);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('invalid_site');
      expect(error.message).toContain(host);
      expectRecoveryParity(result, stackexchangeGetThread, 'invalid_site');
    },
  );

  it('rejects text with no /questions/{id} as invalid_id_or_url before any request', async () => {
    const fetchSpy = refuseFetch();

    const result = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: 'https://unix.stackexchange.com/users/1/someone',
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wireError(result).data?.reason).toBe('invalid_id_or_url');
    expectRecoveryParity(result, stackexchangeGetThread, 'invalid_id_or_url');
  });
});
