/**
 * @fileoverview Exercise display-name search through the real service.
 * @module tests/tools/stackexchange-find-users
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stackexchangeFindUsers as tool } from '@/mcp-server/tools/definitions/stackexchange-find-users.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => vi.restoreAllMocks());

const page = (items: unknown[], has_more = false) =>
  Response.json({ items, has_more, quota_remaining: 247, quota_max: 300 });
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

const user = {
  user_id: 22656,
  display_name: 'Jon Skeet',
  reputation: 1530968,
  link: 'https://stackoverflow.com/users/22656/jon-skeet',
};
it('trims display names, keeps all candidates in order and decodes names', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    page(
      [
        user,
        {
          user_id: 4338144,
          display_name: 'Jon Skeet&#39;s mentor',
          reputation: 83,
          link: 'https://stackoverflow.com/users/4338144',
        },
      ],
      true,
    ),
  );
  const result = await runToolContract(tool, {
    name: '  Jon Skeet  ',
    site: 'https://stackoverflow.com/',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.pathname).toBe('/2.3/users');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    site: 'stackoverflow.com',
    sort: 'reputation',
    order: 'desc',
    inname: 'Jon Skeet',
    pagesize: '10',
  });
  expect(result.structuredContent).toMatchObject({
    candidates: [
      { name: 'Jon Skeet', userId: 22656, reputation: 1530968, link: user.link },
      { userId: 4338144, name: "Jon Skeet's mentor", reputation: 83 },
    ],
    quotaMax: 300,
    quotaRemaining: 247,
    notice: expect.stringContaining('longer name'),
  });
  for (const value of [
    'Jon Skeet',
    '22656',
    '1530968',
    user.link,
    '4338144',
    'mentor',
    '83',
    '247',
    '300',
    'longer name',
  ])
    expect(text(result)).toContain(value);
  expect(text(result)).not.toContain('&#39;');
});
it.each(['', '  \t '])('rejects a blank name before fetching (%j)', async (name) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const result = await runToolContract(tool, { name });
  expect(fetch).not.toHaveBeenCalled();
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
  expect(text(result)).toContain('invalid_arguments');
});
it('reports no matches without widening to all users', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([]));
  const result = await runToolContract(tool, { name: 'missing' });
  expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('site')).toBe('stackoverflow');
  expect(result.structuredContent).toMatchObject({
    candidates: [],
    notice: expect.stringContaining('vary by site'),
  });
  expect(text(result)).toContain('can change');
});
it('keeps one candidate as a list and detects a malformed user', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(page([user]))
    .mockResolvedValueOnce(page([{}]));
  const one = await runToolContract(tool, { name: 'Jon Skeet' });
  expect(one.structuredContent).toMatchObject({ candidates: [{ userId: 22656 }] });
  expect(one.structuredContent).not.toHaveProperty('notice');
  const bad = await runToolContract(tool, { name: 'Jon' });
  expect(bad.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_unavailable' } },
  });
  expect(text(bad)).toContain('upstream_unavailable');
});
