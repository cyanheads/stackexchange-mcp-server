/**
 * @fileoverview Cancellation, deadline, and throttle coverage across the real
 * upstream seam.
 * @module tests/services/stackexchange/pacing
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeListSites } from '@/mcp-server/tools/definitions/stackexchange-list-sites.tool.js';
import { stackexchangeSearchQuestions } from '@/mcp-server/tools/definitions/stackexchange-search-questions.tool.js';
import { stackExchangeMethod } from '@/services/stackexchange/stackexchange-pacer.js';
import {
  getStackExchangeService,
  initStackExchangeService,
  StackExchangeService,
} from '@/services/stackexchange/stackexchange-service.js';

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

const makeService = () => new StackExchangeService({} as AppConfig, {} as StorageService);
const response = (backoff?: number) =>
  new Response(
    JSON.stringify({ items: [], has_more: false, quota_remaining: 100, quota_max: 300, backoff }),
  );
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('upstream pacing', () => {
  it.each([
    ['/tags/c%2B%2B/info', '/tags/js;typescript/info', '/tags/{tags}/info'],
    [
      '/users/10/tags/java/top-answers',
      '/users/11/tags/c%23/top-answers',
      '/users/{ids}/tags/{tags}/top-answers',
    ],
  ])('shares a method cooldown across parameters of %s', (a, b, method) => {
    for (const path of [a, b])
      expect(
        stackExchangeMethod(`https://api.stackexchange.com/2.3${path}?site=stackoverflow`),
      ).toBe(method);
  });
  it('reports a backoff past the deadline as throttled on both response surfaces', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response(120));
    initStackExchangeService({} as AppConfig, {} as StorageService);
    await runToolContract(stackexchangeListSites, {});
    const result = runToolContract(stackexchangeListSites, {});
    await vi.advanceTimersByTimeAsync(50_001);
    const output = await result;
    expect(output.isError).toBe(true);
    expect(output.structuredContent).toMatchObject({
      error: { data: { reason: 'throttled' } },
    });
    expect(output.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('throttled'),
        }),
      ]),
    );
    getStackExchangeService().dispose();
  });

  it('disposal rejects queued work without dispatching it', async () => {
    vi.useFakeTimers();
    // Both calls wait on the method backoff until disposal or caller cancellation.
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response(20));
    const service = makeService();
    await service.getSites(createMockContext());
    const controller = new AbortController();
    const active = service
      .getSites(createMockContext({ signal: controller.signal }))
      .catch((error) => error);
    const queued = service.getSites(createMockContext()).catch((error) => error);
    service.dispose();
    expect(await queued).toMatchObject({ code: -32011 });
    controller.abort();
    await active;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('honors an upstream backoff before the next request', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(2))
      .mockImplementation(async () => response());
    const service = makeService();
    await service.getSites(createMockContext());
    const next = service.getSites(createMockContext());
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('cancels a request while waiting for upstream backoff', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(20))
      .mockImplementation(async () => response());
    const service = makeService();
    await service.getSites(createMockContext());
    const controller = new AbortController();
    let settled = false;
    const next = service.getSites(createMockContext({ signal: controller.signal })).catch(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    await next;
  });

  it('bounds a long upstream backoff by the operation deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(120))
      .mockImplementation(async () => response());
    const service = makeService();
    await service.getSites(createMockContext());
    let failure: unknown;
    const next = service.getSites(createMockContext()).catch((error) => {
      failure = error;
    });
    await vi.advanceTimersByTimeAsync(50_001);
    expect(failure).toMatchObject({ data: { reason: 'throttled' } });
    await next;
  });

  it('keeps concurrent callers behind a newly received backoff and cancels queued work', async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response(120));
    const service = makeService();
    const controller = new AbortController();
    const first = service.getSites(createMockContext());
    const waiting = service
      .getSites(createMockContext({ signal: controller.signal }))
      .catch((error) => error);
    const queued = service
      .getSites(createMockContext({ signal: controller.signal }))
      .catch((error) => error);
    await first;
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    controller.abort();
    await Promise.all([waiting, queued]);
    expect(fetch).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('stops before fetching answer tags when the catalog cannot resolve the profile site', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({ error_name: 'bad_parameter', error_id: 400, error_message: 'site' }),
            { status: 400 },
          ),
      )
      .mockImplementationOnce(async () => response());
    await expect(
      makeService().getUser({ userId: 1, site: 'invalid' }, createMockContext()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_site' } });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/2.3/users/1',
      '/2.3/sites',
    ]);
  });

  it('does not dispatch sibling requests after a terminal parameter error', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        Response.json(
          { error_name: 'bad_parameter', error_id: 400, error_message: 'ids' },
          { status: 400 },
        ),
      );
    await expect(
      makeService().getUser({ userId: 1, site: 'stackoverflow' }, createMockContext()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_parameter' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Throttle classification and deadline-checked waits (#30, #33)
// ---------------------------------------------------------------------------

/** OPERATION_DEADLINE_MS — every call must settle inside it. */
const DEADLINE_MS = 50_000;

/** SE's method-error envelope; every method error arrives on HTTP 400. */
const seEnvelope = (errorName: string, errorId: number, errorMessage: string) =>
  new Response(
    JSON.stringify({ error_id: errorId, error_message: errorMessage, error_name: errorName }),
    { status: 400 },
  );

/** A bare HTTP 429, optionally naming its wait in `Retry-After`. */
const tooManyRequests = (retryAfter?: string) =>
  new Response('', {
    status: 429,
    ...(retryAfter ? { headers: { 'Retry-After': retryAfter } } : {}),
  });

const THROTTLE_MESSAGE = 'too many requests from this IP, more requests available in 83980 seconds';

/** A fetch spy that rejects every request a test did not stub, so each one is counted. */
const stubFetch = () =>
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch'));

/** A request that never answers until its signal aborts — holds the pacer's one slot. */
const hangUntilAborted = async (_input: unknown, init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** Track a call's outcome and the fake-clock instant it settled at. */
const track = <T>(promise: Promise<T>) => {
  const outcome: { error?: McpError; settledAt?: number; value?: T } = {};
  const done = promise.then(
    (value) => {
      outcome.value = value;
      outcome.settledAt = Date.now();
    },
    (error: McpError) => {
      outcome.error = error;
      outcome.settledAt = Date.now();
    },
  );
  return { done, outcome };
};

describe('optional tag verification', () => {
  const opts = { site: 'stackoverflow', query: '', tags: ['js'] };
  it.each(['lookup', 'canonical page'])(
    'releases dispatch after two seconds including the %s body',
    async (stage) => {
      vi.useFakeTimers();
      const service = makeService();
      const caller = new AbortController();
      const fetch = stubFetch().mockResolvedValueOnce(response());
      if (stage === 'canonical page')
        fetch.mockImplementationOnce(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500));
          return Response.json({
            items: [{ name: 'javascript' }],
            has_more: false,
            quota_remaining: 99,
            quota_max: 300,
          });
        });
      const aborted = vi.fn();
      fetch
        .mockImplementationOnce(
          async (_, init) =>
            new Response(
              new ReadableStream({
                start(controller) {
                  init?.signal?.addEventListener(
                    'abort',
                    () => {
                      aborted();
                      controller.error(init.signal?.reason);
                    },
                    { once: true },
                  );
                },
              }),
            ),
        )
        .mockResolvedValueOnce(response());
      const ctx = createMockContext({ signal: caller.signal });
      const first = track(service.searchQuestions(opts, ctx));
      await vi.advanceTimersByTimeAsync(1999);
      const next = track(service.getSites(ctx));
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(next.outcome.settledAt).toBeUndefined();
        expect(aborted).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(aborted).toHaveBeenCalledOnce();
        expect(first.outcome.value).toMatchObject({
          questions: [],
          quotaRemaining: stage === 'lookup' ? 100 : 99,
          tagNotice: expect.stringContaining('Could not verify'),
        });
        expect(next.outcome.value?.sites).toEqual([]);
      } finally {
        caller.abort();
        await Promise.all([first.done, next.done]);
        service.dispose();
      }
    },
  );

  it('propagates caller cancellation during a tag lookup', async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const fetch = stubFetch()
      .mockResolvedValueOnce(response())
      .mockImplementationOnce(hangUntilAborted);
    const call = track(
      makeService().searchQuestions(opts, createMockContext({ signal: caller.signal })),
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    caller.abort();
    await call.done;
    expect(call.outcome.error?.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('preserves the stated delay and the global throttle after a diagnostic 429', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(tooManyRequests('90'));
    const service = makeService();
    const first = await service.searchQuestions(opts, createMockContext());
    expect(first.tagNotice).toContain('Retry in 90 seconds');
    await expect(service.getSites(createMockContext())).rejects.toMatchObject({
      data: { reason: 'throttled', retryAfter: 90 },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('throttle classification and deadline-checked waits', () => {
  it.each([
    ['HTTP 429', () => tooManyRequests('120')],
    ['throttle_violation', () => seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE)],
  ])('keeps %s global across separately queued methods', async (_label, answer) => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementationOnce(async () => answer());
    const service = makeService();
    const search = track(
      service.searchQuestions({ query: 'q', site: 'stackoverflow' }, createMockContext()),
    );
    const sites = track(service.getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sites.outcome.error?.data?.reason).toBe('throttled');
    await Promise.all([search.done, sites.done]);
  });

  it('lets another tool dispatch after a long method backoff and exposes the wait on both surfaces', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch()
      .mockImplementationOnce(async () => response(120))
      .mockImplementationOnce(async () => response());
    initStackExchangeService({} as AppConfig, {} as StorageService);
    const search = await runToolContract(stackexchangeSearchQuestions, { query: 'first' });
    expect(search.isError).not.toBe(true);
    const blocked = await runToolContract(stackexchangeSearchQuestions, {
      query: 'different',
      site: 'superuser',
      page: 2,
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.structuredContent).toMatchObject({
      error: {
        message: expect.stringContaining('/search/advanced'),
        data: { reason: 'throttled', retryAfter: 120, recovery: { hint: expect.any(String) } },
      },
    });
    expect(blocked.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('retry in 120 seconds') }),
      ]),
    );
    const sites = await runToolContract(stackexchangeListSites, {});
    expect(sites.isError).not.toBe(true);
    expect(sites.structuredContent).toMatchObject({ sites: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
    getStackExchangeService().dispose();
  });

  it('takes already queued same-method requests out of the slot during a short backoff', async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<Response>();
    const fetch = stubFetch()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => response());
    const service = makeService();
    const search = track(
      service.searchQuestions({ query: 'first', site: 'stackoverflow' }, createMockContext()),
    );
    const same = track(
      service.searchQuestions({ query: 'next', site: 'superuser' }, createMockContext()),
    );
    const sites = track(service.getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    first.resolve(response(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(sites.outcome.value?.sites).toEqual([]);
    expect(same.outcome.settledAt).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([search.done, same.done, sites.done]);
    expect(same.outcome.value?.questions).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('shares a tag method window across encoded names and pagination', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch()
      .mockImplementationOnce(async () => response(120))
      .mockImplementationOnce(async () => response());
    const service = makeService();
    // A later page needs no first-page tag verification.
    await service.getTagFaq({ tag: 'c#', site: 'stackoverflow', page: 3 }, createMockContext());
    await expect(
      service.getTagFaq({ tag: 'c++', site: 'stackoverflow', page: 2 }, createMockContext()),
    ).rejects.toMatchObject({ data: { reason: 'throttled', retryAfter: 120 } });
    await expect(service.getSites(createMockContext())).resolves.toMatchObject({ sites: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['/posts/70974264;11227809/revisions', '/posts/123/revisions', '/questions/123'],
    ['/tags/c%23/top-answerers/month', '/tags/c%2B%2B/top-answerers/all_time', '/tags/c%23/faq'],
  ] as const)(
    'shares the %s backoff across parameters but not methods',
    async (first, same, other) => {
      vi.useFakeTimers();
      const fetch = stubFetch()
        .mockImplementationOnce(async () => response(120))
        .mockImplementation(async () => response());
      const service = makeService();
      const page = (path: string, site: string) =>
        service.getPage({ path, site, pageSize: 10, page: 1 }, createMockContext());
      await page(first, 'stackoverflow');
      await expect(page(same, 'superuser')).rejects.toMatchObject({
        data: { reason: 'throttled', retryAfter: 120 },
      });
      await expect(page(other, 'stackoverflow')).resolves.toMatchObject({ items: [] });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it('shares the answer comments window across different batches without blocking earlier thread requests', async () => {
    vi.useFakeTimers();
    const reply = (items: object[]) =>
      new Response(
        JSON.stringify({ items, has_more: false, quota_remaining: 100, quota_max: 300 }),
      );
    const question = (id: number) =>
      reply([{ question_id: id, title: 'Question', score: 0, tags: [], answer_count: 2 }]);
    const answers = (ids: number[]) =>
      reply(ids.map((answer_id) => ({ answer_id, score: 0, is_accepted: false })));
    const fetch = stubFetch()
      .mockImplementationOnce(async () => question(1))
      .mockImplementationOnce(async () => answers([10, 11]))
      .mockImplementationOnce(async () => response())
      .mockImplementationOnce(async () => response(120))
      .mockImplementationOnce(async () => question(2))
      .mockImplementationOnce(async () => answers([20, 21]))
      .mockImplementationOnce(async () => response());
    const service = makeService();
    const getThread = (questionId: number) =>
      service.getThread(
        { questionId, site: 'stackoverflow', includeComments: true },
        createMockContext(),
      );

    await expect(getThread(1)).resolves.toMatchObject({ thread: { questionId: 1, comments: [] } });
    await expect(getThread(2)).rejects.toMatchObject({
      message: expect.stringContaining('/answers/{ids}/comments'),
      data: { reason: 'throttled', retryAfter: 120 },
    });
    const paths = fetch.mock.calls.map(([input]) => new URL(String(input)).pathname);
    expect(paths).toEqual([
      '/2.3/questions/1',
      '/2.3/questions/1/answers',
      '/2.3/questions/1/comments',
      '/2.3/answers/10;11/comments',
      '/2.3/questions/2',
      '/2.3/questions/2/answers',
      '/2.3/questions/2/comments',
    ]);
  });
  it.each([
    [
      'a throttle_violation envelope',
      () => seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE),
      JsonRpcErrorCode.RateLimited,
      { reason: 'throttled', retryAfter: 83_980 },
      1,
    ],
    [
      'a throttle_violation without a message interval using the header',
      () => {
        const response = seEnvelope('throttle_violation', 502, 'slow down');
        response.headers.set('Retry-After', '75');
        return response;
      },
      JsonRpcErrorCode.RateLimited,
      { reason: 'throttled', retryAfter: 75 },
      1,
    ],
    [
      'a throttle_violation with a more specific message interval',
      () => {
        const response = seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE);
        response.headers.set('Retry-After', '75');
        return response;
      },
      JsonRpcErrorCode.RateLimited,
      { reason: 'throttled', retryAfter: 83_980 },
      1,
    ],
    [
      'an HTTP 429 naming its wait in Retry-After',
      () => tooManyRequests('45'),
      JsonRpcErrorCode.RateLimited,
      { reason: 'throttled', retryAfter: 45 },
      1,
    ],
    [
      'an HTTP 429 naming its wait as a Retry-After date',
      // HTTP-dates carry whole seconds, so the wait reads back as 45 after rounding up.
      () => tooManyRequests(new Date(Date.now() + 45_000).toUTCString()),
      JsonRpcErrorCode.RateLimited,
      { reason: 'throttled', retryAfter: 45 },
      1,
    ],
    [
      'a temporarily_unavailable envelope',
      () => seEnvelope('temporarily_unavailable', 503, 'simulated'),
      JsonRpcErrorCode.ServiceUnavailable,
      { reason: 'upstream_unavailable' },
      4,
    ],
    [
      'an internal_error envelope',
      () => seEnvelope('internal_error', 500, 'simulated'),
      JsonRpcErrorCode.ServiceUnavailable,
      { reason: 'upstream_unavailable' },
      4,
    ],
  ])('classifies %s', async (_label, answer, code, data, requests) => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementation(async () => answer());
    const call = track(makeService().getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(20_000);
    await call.done;
    expect(call.outcome.error?.code).toBe(code);
    expect(call.outcome.error?.data).toMatchObject(data);
    expect(fetch).toHaveBeenCalledTimes(requests);
  });

  it('fills an unstated throttle wait from the cooldown gate and keeps the reason through the retry rewrap', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementation(async () =>
      seEnvelope('throttle_violation', 502, 'simulated'),
    );
    const call = track(makeService().getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(20_000);
    await call.done;
    // Four attempts: the gate doubles 1s → 2s → 4s → 8s, and each wait is the
    // gate the rate limit just closed.
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(call.outcome.error?.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(call.outcome.error?.data).toMatchObject({
      reason: 'throttled',
      retryAfter: 8,
      retryAttempts: 4,
    });
    expect(call.outcome.error?.message).toContain('failed after 4 attempts');
  });

  it('puts the throttle wait in the message, where format()-only clients read it', async () => {
    stubFetch().mockImplementation(async () =>
      seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE),
    );
    const call = track(makeService().getSites(createMockContext()));
    await call.done;
    expect(call.outcome.error?.message).toContain('83980 seconds');
  });

  it.each([
    ['a bare HTTP 429', () => tooManyRequests()],
    ['a temporarily_unavailable envelope', () => seEnvelope('temporarily_unavailable', 503, 'x')],
    ['an internal_error envelope', () => seEnvelope('internal_error', 500, 'x')],
    ['an HTTP 408', () => new Response('', { status: 408 })],
  ])('retries %s and succeeds within one call', async (_label, answer) => {
    vi.useFakeTimers();
    const fetch = stubFetch()
      .mockImplementationOnce(async () => answer())
      .mockImplementationOnce(async () => response());
    const call = track(makeService().getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(2_000);
    await call.done;
    expect(call.outcome.error).toBeUndefined();
    expect(call.outcome.value?.sites).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refuses the next call without a request once a throttle names its wait', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementationOnce(async () =>
      seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE),
    );
    const service = makeService();
    await track(service.getSites(createMockContext())).done;
    const next = track(service.getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(0);
    await next.done;
    expect(next.outcome.error?.data?.reason).toBe('throttled');
    const retryAfter = next.outcome.error?.data?.retryAfter as number;
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(83_980);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fails at once on a backoff that outlasts the deadline, sending no request', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementationOnce(async () => response(120));
    const service = makeService();
    await service.getSites(createMockContext());
    const next = track(service.getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.outcome.settledAt).toBeDefined();
    expect(next.outcome.error?.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(next.outcome.error?.data?.reason).toBe('throttled');
    const retryAfter = next.outcome.error?.data?.retryAfter as number;
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(120);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports throttled, not the deadline, when the budget runs out behind repeated 429s', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementation(async () => tooManyRequests('20'));
    const startedAt = Date.now();
    const call = track(makeService().getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    await call.done;
    // 0s, 20s, 40s — the third 429's 20s wait no longer fits the 10s left.
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(call.outcome.error?.data).toMatchObject({ reason: 'throttled', retryAfter: 20 });
    expect(call.outcome.settledAt! - startedAt).toBeLessThan(DEADLINE_MS);
  });

  it.each([
    [
      'getTagFaq',
      (s: StackExchangeService) => s.getTagFaq({ tag: 'python', site: 'so' }, createMockContext()),
    ],
    [
      'searchQuestions',
      (s: StackExchangeService) =>
        s.searchQuestions({ query: 'q', site: 'so' }, createMockContext()),
    ],
    ['getSites', (s: StackExchangeService) => s.getSites(createMockContext())],
    [
      'getUser',
      (s: StackExchangeService) => s.getUser({ userId: 1, site: 'so' }, createMockContext()),
    ],
    [
      'getThread',
      (s: StackExchangeService) => s.getThread({ questionId: 1, site: 'so' }, createMockContext()),
    ],
  ])('%s sends no request after one reports a spent quota', async (_name, call) => {
    vi.useFakeTimers();
    // Stack Exchange answers a request sent against a spent quota with a
    // throttle_violation, so only the first request reports quota_remaining: 0.
    const fetch = stubFetch()
      .mockImplementation(async () => seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE))
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  question_id: 1,
                  user_id: 1,
                  title: 't',
                  link: 'l',
                  display_name: 'u',
                  reputation: 1,
                },
              ],
              has_more: false,
              quota_remaining: 0,
              quota_max: 300,
            }),
          ),
      );
    const pending = track<unknown>(call(makeService()));
    await vi.advanceTimersByTimeAsync(20_000);
    await pending.done;
    expect(pending.outcome.error?.data).toMatchObject({
      reason: 'quota_exceeded',
      retryable: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('settles three concurrent callers on a bare 429 as throttled or shed, inside the deadline', async () => {
    vi.useFakeTimers();
    stubFetch().mockImplementation(async () => tooManyRequests());
    const service = makeService();
    const startedAt = Date.now();
    const calls = [1, 2, 3].map(() =>
      track(service.searchQuestions({ query: 'q', site: 'so' }, createMockContext())),
    );
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    await Promise.all(calls.map((c) => c.done));
    for (const { outcome } of calls) {
      expect(['throttled', 'pacer_shed']).toContain(outcome.error?.data?.reason);
      expect(typeof outcome.error?.data?.retryAfter).toBe('number');
      expect(outcome.settledAt! - startedAt).toBeLessThan(DEADLINE_MS);
    }
  });

  it('fails callers queued behind a long throttle at once, sending nothing for them', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch().mockImplementationOnce(async () =>
      seEnvelope('throttle_violation', 502, THROTTLE_MESSAGE),
    );
    const service = makeService();
    const startedAt = Date.now();
    const calls = [0, 1, 2, 3].map((i) =>
      track(service.searchQuestions({ query: `q${i}`, site: 'so' }, createMockContext())),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    for (const { outcome } of calls) {
      expect(outcome.settledAt! - startedAt).toBeLessThanOrEqual(1_000);
      expect(outcome.error?.data).toMatchObject({ reason: 'throttled' });
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(calls.map(({ done }) => done));
  });

  it('sheds a caller queued behind a held slot before the deadline, never dispatching it', async () => {
    vi.useFakeTimers();
    const fetch = stubFetch()
      .mockImplementationOnce(async () => response(40))
      .mockImplementationOnce(hangUntilAborted);
    const service = makeService();
    await service.getSites(createMockContext());
    const startedAt = Date.now();
    // Both calls rejoin the queue after the 40s backoff. The first hangs in the slot.
    const holder = track(service.getSites(createMockContext()));
    const target = track(service.getSites(createMockContext()));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);
    await Promise.all([holder.done, target.done]);
    expect(target.outcome.error?.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(target.outcome.error?.data?.reason).toBe('pacer_shed');
    expect(typeof target.outcome.error?.data?.retryAfter).toBe('number');
    expect(target.outcome.settledAt! - startedAt).toBeLessThan(DEADLINE_MS);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never relabels a caller abort during a 429 retry wait as throttled', async () => {
    vi.useFakeTimers();
    stubFetch().mockImplementation(async () => tooManyRequests());
    const controller = new AbortController();
    const call = track(makeService().getSites(createMockContext({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await call.done;
    expect((call.outcome.error as unknown as Error).name).toBe('AbortError');
    expect(call.outcome.error?.data?.reason).toBeUndefined();
  });

  it('never relabels a caller abort during an upstream backoff as throttled', async () => {
    vi.useFakeTimers();
    stubFetch().mockImplementationOnce(async () => response(20));
    const service = makeService();
    await service.getSites(createMockContext());
    const controller = new AbortController();
    const call = track(service.getSites(createMockContext({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await call.done;
    expect((call.outcome.error as unknown as Error).name).toBe('AbortError');
    expect(call.outcome.error?.data?.reason).toBeUndefined();
  });
});
