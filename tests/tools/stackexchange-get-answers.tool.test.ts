/**
 * @fileoverview Batch answer lookups through the service and both tool surfaces.
 * @module tests/tools/stackexchange-get-answers
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stackexchangeGetAnswers as tool } from '@/mcp-server/tools/definitions/stackexchange-get-answers.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => vi.restoreAllMocks());

const page = (items: unknown[], has_more = false) =>
  Response.json({ items, has_more, quota_remaining: 247, quota_max: 300 });
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

const row = {
  answer_id: 70974264,
  question_id: 70968749,
  title: 'A &amp; B',
  link: 'https://stackoverflow.com/questions/70968749/slug/70974264#70974264',
  score: 30,
  is_accepted: true,
  last_activity_date: 1720515319,
  last_edit_date: 1720515319,
  creation_date: 1643903302,
  content_license: 'CC BY-SA 4.0',
  owner: { display_name: 'A &amp; B', user_id: 6717054, reputation: 15729 },
  body: '<p>Use <code>replace</code>.</p>',
};

it('reads unique answers in input order, preserves sparse authors and separates question IDs', async () => {
  const sparse = {
    ...row,
    answer_id: 64161629,
    question_id: 1732348,
    is_accepted: false,
    owner: { display_name: 'user13843220' },
    link: 'https://stackoverflow.com/a/64161629',
    last_edit_date: undefined,
    content_license: undefined,
  };
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([row, sparse]));
  const result = await runToolContract(tool, {
    answerIdsOrUrls: [
      64161629,
      '/a/70974264/22',
      '070974264',
      70968749,
      row.link,
      '/questions/1/title#answer-64161629',
    ],
    site: 'stackoverflow',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.pathname).toBe('/2.3/answers/64161629;70974264;70968749');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    site: 'stackoverflow.com',
    pagesize: '100',
    filter: '!)cN)B)B5rJi5kvLl5pKw5R)4jh321X0b-uuOvUsIZblzq',
  });
  expect(result.structuredContent).toMatchObject({
    answers: [
      { answerId: 64161629, questionId: 1732348, authorName: 'user13843220', isAccepted: false },
      {
        answerId: 70974264,
        questionId: 70968749,
        link: row.link,
        score: 30,
        isAccepted: true,
        authorName: 'A & B',
        authorUserId: 6717054,
        authorReputation: 15729,
        questionTitle: 'A & B',
        contentLicense: 'CC BY-SA 4.0',
        lastEditDate: '2024-07-09T08:55:19.000Z',
        lastActivityDate: '2024-07-09T08:55:19.000Z',
        bodyMarkdown: 'Use `replace`.',
      },
    ],
    notFoundIds: [70968749],
    deferredIds: [],
    attribution: expect.stringContaining('Stack Exchange'),
    quotaRemaining: 247,
    quotaMax: 300,
    notice: expect.stringContaining('stackexchange_get_thread'),
  });
  for (const field of ['authorUserId', 'authorReputation', 'lastEditDate', 'contentLicense'])
    expect(result.structuredContent).not.toHaveProperty(`answers.0.${field}`);
  const output = text(result);
  expect(output).toMatch(/64161629[\s\S]*70974264/);
  for (const value of [
    '1732348',
    '70968749',
    'user13843220',
    'A & B',
    '6717054',
    '15729',
    'CC BY-SA 4.0',
    '2024-07-09T08:55:19.000Z',
    'Use `replace`.',
    'Stack Exchange',
    'stackexchange_get_thread',
    '247',
    '300',
    row.link,
    'false',
    'true',
  ])
    expect(output).toContain(value);
});

it('defers overflow after deduplication and never infers absence on incomplete pages', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => i + 1);
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([], true));
  const result = await runToolContract(tool, { answerIdsOrUrls: [1, ...ids, 101, 102, 101] });
  expect(new URL(String(fetch.mock.calls[0]?.[0])).pathname).toBe(`/2.3/answers/${ids.join(';')}`);
  expect(result.structuredContent).toMatchObject({
    answers: [],
    notFoundIds: [],
    deferredIds: [101, 102],
    notice: expect.stringContaining('incomplete'),
  });
  expect(text(result)).toContain('101, 102');
  expect(text(result)).toContain('incomplete');
});

it('reports missing IDs on complete pages and discloses conflicting URL sites', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([]));
  const result = await runToolContract(tool, {
    answerIdsOrUrls: ['unix.stackexchange.com/a/2147483647', '//unix.stackexchange.com/a/1'],
    site: 'superuser',
  });
  expect(result.structuredContent).toMatchObject({
    answers: [],
    notFoundIds: [2147483647, 1],
    deferredIds: [],
    notice: expect.stringContaining('unix.stackexchange.com'),
  });
  expect(text(result)).toContain('2147483647, 1');
  expect(text(result)).toContain('superuser');
});

it.each([
  { refs: [], reason: 'invalid_arguments' },
  ...[
    '',
    0,
    -1,
    2147483648,
    '/q/1/2',
    '/posts/2/revisions',
    '/questions/1/slug',
    '/questions/1/t/1#1',
    '/questions/1/t/0',
    '/a/1/b',
    '/a/2147483648',
    '/questions/1/t#comment9_1',
  ].map((ref) => ({
    refs: [...Array.from({ length: 101 }, (_, i) => i + 1), ref],
    reason: 'invalid_answer',
  })),
  { refs: ['unix.stackexchange.com/a/2', 'superuser.com/a/3'], reason: 'mixed_sites' },
  { refs: ['unix.stackexchange.com/a/2', 7], reason: 'mixed_sites' },
])('rejects $reason before any request', async ({ refs, reason }) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const result = await runToolContract(tool, { answerIdsOrUrls: refs, site: 'superuser' });
  expect(fetch).not.toHaveBeenCalled();
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.any(String) } } },
  });
  expect(text(result)).toContain(reason);
});

it('reports malformed records as unavailable', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([{ answer_id: 1 }]));
  const result = await runToolContract(tool, { answerIdsOrUrls: [1] });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_unavailable' } },
  });
  expect(text(result)).toContain('upstream_unavailable');
});
