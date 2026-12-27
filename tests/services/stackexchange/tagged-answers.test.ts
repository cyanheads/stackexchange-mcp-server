/**
 * @fileoverview Check user answer membership and quota at the HTTP boundary.
 * @module tests/services/stackexchange/tagged-answers
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stackexchangeGetUser as tool } from '@/mcp-server/tools/definitions/stackexchange-get-user.tool.js';
import {
  getStackExchangeService,
  initStackExchangeService,
} from '@/services/stackexchange/stackexchange-service.js';

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => vi.restoreAllMocks());

const page = (items: unknown[], quota_remaining: number, has_more = false) =>
  Response.json({ items, has_more, quota_remaining, quota_max: 300 });
const profile = (remaining = 22) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      page(
        [
          {
            user_id: 7,
            display_name: 'Ada',
            link: 'https://stackoverflow.com/users/7',
            reputation: 8,
          },
        ],
        23,
      ),
    )
    .mockResolvedValueOnce(page([], remaining));
const read = (tag?: string) =>
  getStackExchangeService().getUser(
    { userId: 7, site: 'stackoverflow', ...(tag && { tag }) },
    createMockContext(),
  );
const row = {
  answer_id: 10,
  question_id: 8,
  title: 'A &amp; B',
  score: 4,
  is_accepted: false,
  creation_date: 1643903302,
  link: 'https://stackoverflow.com/a/10',
  tags: ['javascript'],
};

it('keeps the two-request profile without a tag', async () => {
  const fetch = profile();
  const result = await read();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ user: { topTags: [] }, quotaRemaining: 22 });
  expect(result).not.toHaveProperty('answers');
});

it('confirms aliases before selecting matches and reports the final quota', async () => {
  const fetch = profile()
    .mockResolvedValueOnce(page([row], 21))
    .mockResolvedValueOnce(page([{ name: 'javascript' }], 20));
  expect(await read('js')).toMatchObject({
    answers: { matches: [{ answerId: 10, questionTitle: 'A & B' }], canonicalTag: 'javascript' },
    quotaRemaining: 20,
  });
  expect(new URL(String(fetch.mock.calls[3]?.[0])).pathname).toBe('/2.3/tags/js/info');
});

it.each([[], [{ ...row, tags: ['unrelated'] }]].map((items) => ({ items })))(
  'reads the canonical ranking when a synonym has no matching rows',
  async ({ items }) => {
    const fetch = profile()
      .mockResolvedValueOnce(page(items, 21))
      .mockResolvedValueOnce(page([{ name: 'javascript' }], 20))
      .mockResolvedValueOnce(page([row], 19));
    const result = await runToolContract(tool, { userId: 7, tag: 'js' });
    expect(result.structuredContent).toMatchObject({
      topAnswers: [{ answerId: 10 }],
      quotaRemaining: 19,
    });
    expect(text(result)).toContain('javascript');
    expect(new URL(String(fetch.mock.calls[4]?.[0])).pathname).toBe(
      '/2.3/users/7/tags/javascript/top-answers',
    );
  },
);

it('keeps an empty ranking for a confirmed tag without reading it twice', async () => {
  const fetch = profile()
    .mockResolvedValueOnce(page([], 21))
    .mockResolvedValueOnce(page([{ name: 'javascript' }], 20));
  const result = await runToolContract(tool, { userId: 7, tag: 'javascript' });
  expect(result.structuredContent).toMatchObject({ topAnswers: [], quotaRemaining: 20 });
  expect(text(result)).toContain('javascript');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('checks quota before fetching the tagged answers', async () => {
  const fetch = profile(0);
  await expect(read('js')).rejects.toMatchObject({ data: { reason: 'quota_exceeded' } });
  expect(fetch).toHaveBeenCalledTimes(2);
});

const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

it('filters before slicing, includes sparse rows in uncertainty and encodes punctuation', async () => {
  const fetch = profile().mockResolvedValueOnce(
    page(
      [
        row,
        { ...row, tags: undefined },
        { ...row, answer_id: 11, tags: ['c++'], last_edit_date: 1720515319 },
        { ...row, answer_id: 12, tags: ['c++'] },
      ],
      21,
    ),
  );
  const result = await runToolContract(tool, {
    userId: 7,
    tag: ' C++ ',
    answersLimit: 1,
    site: 'https://stackoverflow.com/',
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  const url = new URL(String(fetch.mock.calls[2]?.[0]));
  expect(url.pathname).toBe('/2.3/users/7/tags/c%2B%2B/top-answers');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    site: 'stackoverflow.com',
    filter: '!)tBOBbsy5ub318rjIfuj6*S',
    pagesize: '30',
    sort: 'votes',
    order: 'desc',
  });
  expect(result.structuredContent).toMatchObject({
    hasMore: true,
    topAnswers: [
      {
        answerId: 11,
        questionId: 8,
        score: 4,
        questionTitle: 'A & B',
        link: row.link,
        isAccepted: false,
        creationDate: '2022-02-03T15:48:22.000Z',
        lastEditDate: '2024-07-09T08:55:19.000Z',
      },
    ],
    quotaRemaining: 21,
    notice: expect.stringContaining('answersLimit to 2'),
  });
  for (const value of [
    'unknown',
    'A & B',
    'answer 11',
    'question 8',
    'score 4',
    row.link,
    'false',
    '2024-07-09T08:55:19.000Z',
    'answersLimit to 2',
    '21',
    'true',
  ])
    expect(text(result)).toContain(value);
});

it('does not infer absence if an answer lacks tags', async () => {
  profile().mockResolvedValueOnce(page([{ ...row, tags: undefined }], 21));
  const result = await runToolContract(tool, { userId: 7, tag: 'c#' });
  expect(result.structuredContent).not.toHaveProperty('topAnswers');
  expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining('unknown') });
  expect(text(result)).toContain('unknown');
});

it('discloses the cap and ignores unrelated answers for an unrecognised tag', async () => {
  profile()
    .mockResolvedValueOnce(page([row], 21))
    .mockResolvedValueOnce(page([], 20));
  const result = await runToolContract(tool, { userId: 7, tag: 'nosuchtag', answersLimit: 31 });
  expect(result.structuredContent).toMatchObject({
    hasMore: false,
    topAnswers: [],
    quotaRemaining: 20,
    notice: expect.stringContaining('from 31 to 30'),
  });
  expect(text(result)).toContain('user 7');
  expect(text(result)).toContain('nosuchtag');
  expect(text(result)).not.toContain('A & B');
});

it('keeps the default ten verified matches and allows the full thirty', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...row, answer_id: i + 1 }));
  profile().mockResolvedValueOnce(page(rows, 21));
  const result = await runToolContract(tool, { userId: 7, tag: 'javascript' });
  expect(result.structuredContent).toHaveProperty('topAnswers.length', 10);
  expect(text(result)).toContain('answersLimit to 30');
  profile().mockResolvedValueOnce(page(rows, 21));
  const full = await runToolContract(tool, { userId: 7, tag: 'javascript', answersLimit: 30 });
  expect(full.structuredContent).toHaveProperty('topAnswers.length', 30);
  expect(full.structuredContent).not.toHaveProperty('notice');
  expect(text(full)).toContain('answer 30');
});

it.each([
  { tag: '', reason: 'invalid_tag' },
  { tag: 'x', answersLimit: 0, reason: 'invalid_arguments' },
])('returns $reason and recovery before fetching', async ({ reason, ...args }) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const result = await runToolContract(tool, { userId: 7, ...args });
  expect(fetch).not.toHaveBeenCalled();
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.any(String) } } },
  });
  expect(text(result)).toContain(reason);
});
