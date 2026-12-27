/**
 * @fileoverview Revision history through the real service, including pagination and sparse edits.
 * @module tests/tools/stackexchange-get-post-revisions
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stackexchangeGetPostRevisions as tool } from '@/mcp-server/tools/definitions/stackexchange-get-post-revisions.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => vi.restoreAllMocks());

const answer = {
  post_id: 70974264,
  post_type: 'answer',
  revision_number: 3,
  revision_type: 'single_user',
  creation_date: 1720515319,
  user: {
    user_id: 19355181,
    display_name: 'jqurious',
    link: 'https://stackoverflow.com/users/19355181/jqurious',
  },
  comment: 'Update deprecated methods.',
  body: '<p>Use <code>replace</code>.</p>',
  content_license: 'CC BY-SA 4.0',
};
const vote = {
  post_id: 11227809,
  post_type: 'question',
  revision_type: 'vote_based',
  creation_date: 1642732676,
};
const page = (items: unknown[], has_more = false, quota_remaining = 247) =>
  Response.json({ items, has_more, quota_remaining, quota_max: 300 });

type Result = Awaited<ReturnType<typeof runToolContract>>;
const text = (result: Result) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

function expectFailure(result: Result, reason: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
  expect(text(result)).toContain(`reason ${reason}`);
  if (reason === 'invalid_arguments') return;
  const hint = tool.errors?.find((e) => e.reason === reason)?.recovery;
  expect(hint).toBeTruthy();
  expect(result.structuredContent).toHaveProperty('error.data.recovery.hint', hint);
  expect(text(result)).toContain(`Recovery: ${hint}`);
}

it.each([false, true])(
  'maps sparse revision metadata independently with includeBodies=%s',
  async (includeBodies) => {
    const edit = { ...vote, revision_type: 'single_user', post_id: 70968749 };
    const rollback = { ...edit, post_id: 1732348, is_rollback: true };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      page([
        {
          ...edit,
          revision_number: 4,
          last_title: 'A &amp; B',
          title: 'C &amp; D',
          last_tags: ['python', 'python-polars'],
          tags: ['python', 'dataframe', 'python-polars'],
          is_rollback: false,
        },
        { ...edit, revision_number: 1, tags: ['python-polars'] },
        { ...rollback, revision_number: 11 },
        { ...rollback, revision_number: 7, last_tags: ['regex', 'html'], tags: ['regex'] },
        { ...edit, last_tags: [], last_title: '&amp;lt;' },
        { ...vote, comment: 'rollback' },
      ]),
    );
    const result = await runToolContract(tool, {
      postIdOrUrl: [70968749, 1732348, 11227809],
      includeBodies,
    });
    const { revisions } = tool.output.parse(result.structuredContent);
    expect(revisions).toMatchObject([
      {
        previousTitle: 'A & B',
        title: 'C & D',
        previousTags: ['python', 'python-polars'],
        tags: ['python', 'dataframe', 'python-polars'],
      },
      { tags: ['python-polars'] },
      { isRollback: true },
      { isRollback: true, previousTags: ['regex', 'html'], tags: ['regex'] },
      { previousTags: [], previousTitle: '&lt;' },
      { comment: 'rollback' },
    ]);
    expect(revisions[0]).not.toHaveProperty('isRollback');
    expect(revisions[1]).not.toHaveProperty('previousTags');
    expect(revisions[2]).not.toHaveProperty('tags');
    expect(revisions[4]).not.toHaveProperty('title');
    expect(revisions[5]).not.toHaveProperty('isRollback');
    const output = text(result);
    expect(output).toContain('Previous title: A & B\n\nTitle: C & D');
    expect(output).toContain(
      'Previous tags: python, python-polars\n\nTags: python, dataframe, python-polars',
    );
    expect(output).toContain('Previous tags: regex, html\n\nTags: regex');
    expect(output.match(/Rollback: true/g)).toHaveLength(2);
  },
);

it('uses the resolved site for links in comments and revision bodies', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    page([
      {
        ...answer,
        comment: '<a href="/q/2">see</a> <kbd>`</kbd>',
        body: '<blockquote><pre>  x\n y</pre></blockquote><img src="/img/a" alt="chart">',
      },
    ]),
  );
  const result = await runToolContract(tool, {
    postIdOrUrl: 70974264,
    site: 'unix.meta',
    includeBodies: true,
  });
  const comment = '[see](https://unix.meta.stackexchange.com/q/2) `` ` ``';
  const bodyMarkdown =
    '> ```\n>   x\n>  y\n> ```\n\n![chart](https://unix.meta.stackexchange.com/img/a)';
  expect(result.structuredContent).toMatchObject({ revisions: [{ comment, bodyMarkdown }] });
  expect(text(result)).toContain(comment);
  expect(text(result)).toContain(bodyMarkdown);
});

it('keeps interleaved events and ties in API order, including vote events and title-only edits', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    page(
      [
        {
          ...vote,
          creation_date: 1775626532,
          revision_type: 'single_user',
          revision_number: 76,
          title: 'Q&amp;A',
          user: { display_name: 'A &amp; B' },
        },
        answer,
        { ...vote, user: { user_id: -1 }, comment: '<b>Bounty Ended</b>' },
        vote,
      ],
      true,
    ),
  );
  const result = await runToolContract(tool, {
    postIdOrUrl: [
      'https://stackoverflow.com/q/11227809/99',
      'https://www.stackoverflow.com./questions/70968749/title/70974264#70974264',
      99,
    ],
    includeBodies: true,
    page: 2,
    pageSize: 4,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.pathname).toBe('/2.3/posts/11227809;70974264;99/revisions');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    page: '2',
    pagesize: '4',
    site: 'stackoverflow.com',
    filter: 'withbody',
  });
  expect(result.structuredContent).toMatchObject({
    site: 'stackoverflow.com',
    page: 2,
    pageSize: 4,
    hasMore: true,
    quotaRemaining: 247,
    quotaMax: 300,
    notice: expect.stringContaining('absent from this page: 99'),
    revisions: [
      { postId: 11227809, title: 'Q&A', revisionNumber: 76, editorName: 'A & B' },
      {
        postId: 70974264,
        revisionNumber: 3,
        revisionType: 'single_user',
        creationDate: '2024-07-09T08:55:19.000Z',
        editorName: 'jqurious',
        editorUserId: 19355181,
        editorLink: answer.user.link,
        comment: 'Update deprecated methods.',
        bodyMarkdown: 'Use `replace`.',
        contentLicense: 'CC BY-SA 4.0',
      },
      {
        postId: 11227809,
        revisionType: 'vote_based',
        editorUserId: -1,
        comment: '**Bounty Ended**',
      },
      { postId: 11227809, revisionType: 'vote_based' },
    ],
  });
  expect(result.structuredContent).not.toHaveProperty('revisions.0.bodyMarkdown');
  expect(result.structuredContent).toHaveProperty('revisions.3', {
    postId: 11227809,
    postType: 'question',
    revisionType: 'vote_based',
    creationDate: '2022-01-21T02:37:56.000Z',
  });
  const output = text(result);
  for (const field of [
    'stackoverflow.com',
    'page 2',
    'page size 4',
    'hasMore: true',
    'Q&A',
    'A & B',
    '2024-07-09T08:55:19.000Z',
    'jqurious',
    answer.user.link,
    '19355181',
    'Update deprecated methods.',
    'Use `replace`.',
    'CC BY-SA 4.0',
    'Editor ID: -1',
    '**Bounty Ended**',
    'absent from this page: 99',
    'Request page 3',
    'Stack Exchange Network',
    '247',
    '300',
  ]) {
    expect(output).toContain(field);
  }
  expect(output).toMatch(
    /question 11227809.*revision 76[\s\S]+answer 70974264.*revision 3[\s\S]+vote_based[\s\S]+vote_based/,
  );
  expect(output).not.toContain('undefined');
});

it('handles Share, fragment and history links, ignoring referrers, comments and duplicate IDs', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([answer]));
  const result = await runToolContract(tool, {
    postIdOrUrl: [
      'https://stackoverflow.com/a/70974264/54',
      'stackoverflow.com/q/123?x=1',
      '/questions/222/title#333',
      '/questions/444/title#comment88_444',
      '//stackoverflow.com/posts/555/revisions',
      ' 123 ',
      70974264,
    ],
    site: 'stackoverflow',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.pathname).toBe('/2.3/posts/70974264;123;333;444;555/revisions');
  expect(url.searchParams.has('filter')).toBe(false);
  expect(result.structuredContent).toMatchObject({
    page: 1,
    pageSize: 10,
    hasMore: false,
    notice: expect.stringContaining('No revisions returned for post IDs 123, 333, 444, 555'),
  });
  expect(result.structuredContent).not.toHaveProperty('revisions.0.bodyMarkdown');
  expect(text(result)).not.toContain('replace');
  expect(text(result)).toContain('No revisions returned for post IDs 123, 333, 444, 555');
});

it('sends all 100 IDs in one request, with blank site defaulting to Stack Overflow', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([]));
  const postIdOrUrl = Array.from({ length: 100 }, (_, i) => i + 1);
  const result = await runToolContract(tool, { postIdOrUrl, site: '  ', pageSize: 30 });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.pathname).toBe(`/2.3/posts/${postIdOrUrl.join(';')}/revisions`);
  expect(url.searchParams.get('site')).toBe('stackoverflow');
  expect(result.structuredContent).toMatchObject({
    revisions: [],
    notice: expect.stringContaining('Verify the IDs and site'),
  });
  expect(text(result)).toContain('Verify the IDs and site');
});

it('uses URL authority over an explicit site and reports an empty later page without inferring missing history', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([]));
  const result = await runToolContract(tool, {
    postIdOrUrl: 'https://arqade.com/q/31',
    site: 'gaming',
    page: 4,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.structuredContent).toMatchObject({
    site: 'arqade.com',
    page: 4,
    revisions: [],
    notice: expect.stringContaining('No revisions on page 4'),
  });
  expect(text(result)).toContain('Used URL host arqade.com');
  expect(text(result)).toContain('Try a lower page');
  expect(text(result)).not.toContain('Verify the IDs');
});

it('combines URL fallback, display-name recovery and empty history on both surfaces', async () => {
  const refused = () =>
    Response.json(
      {
        error_name: 'bad_parameter',
        error_message: 'No site found',
        error_id: 400,
      },
      { status: 400 },
    );
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(
      page([
        {
          name: 'Ask Ubuntu',
          api_site_parameter: 'askubuntu',
          site_type: 'main_site',
          site_url: 'https://askubuntu.com',
        },
      ]),
    )
    .mockResolvedValueOnce(page([]));
  const result = await runToolContract(tool, {
    postIdOrUrl: 'https://unknown.example/a/3',
    site: 'Ask Ubuntu',
  });
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('site'))).toEqual([
    'unknown.example',
    'Ask Ubuntu',
    null,
    'askubuntu',
  ]);
  expect(result.structuredContent).toMatchObject({ site: 'askubuntu', revisions: [] });
  for (const part of ['unknown.example', 'Ask Ubuntu', 'askubuntu', 'No revisions returned']) {
    expect(result.structuredContent).toHaveProperty('notice', expect.stringContaining(part));
    expect(text(result)).toContain(part);
  }
});

it.each([
  ' ',
  '0',
  '-3',
  '1.5',
  '2e4',
  '2147483648',
  '/questions/12abc',
  '/questions/1/title/0',
  '/questions/1/title/2bad',
  '/a/12;3',
  '/q/9999999999999999',
  '/a/9\n/a/12',
  'https://invalid.example/?next=/q/1',
])('rejects malformed references before dispatch: %s', async (ref) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  expectFailure(await runToolContract(tool, { postIdOrUrl: [23, ref] }), 'invalid_post');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([31, 100, 101])(
  'combines post URLs and IDs on a matching site URL with size %i',
  async (pageSize) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page([answer, vote]));
    const result = await runToolContract(tool, {
      postIdOrUrl: ['https://stackoverflow.com/q/11227809', 70974264],
      site: 'https://stackoverflow.com/questions?private',
      page: 2,
      pageSize,
    });
    expect(fetch).toHaveBeenCalledOnce();
    const size = pageSize === 101 ? 100 : pageSize;
    const params = new URL(String(fetch.mock.calls[0]?.[0])).searchParams;
    expect(params.get('site')).toBe('stackoverflow.com');
    expect(params.get('pagesize')).toBe(String(size));
    expect(result.structuredContent).toMatchObject({ pageSize: size });
    expect(text(result)).toContain(`page size ${size}`);
    expect(JSON.stringify(result)).not.toContain('private');
    if (pageSize === 101) {
      expect(result.structuredContent).toHaveProperty(
        'notice',
        'Reduced pageSize from 101 to 100.',
      );
      expect(text(result)).toContain('Reduced pageSize from 101 to 100');
    } else {
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(text(result)).not.toContain('Reduced pageSize');
    }
  },
);

it.each([
  { postIdOrUrl: [] },
  { postIdOrUrl: Array(101).fill('1') },
  { postIdOrUrl: 1, page: 0 },
  { postIdOrUrl: 1, pageSize: 0 },
  { postIdOrUrl: 1, pageSize: 1.5 },
  { postIdOrUrl: -3 },
])('rejects invalid batch or page arguments', async (input) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  expectFailure(await runToolContract(tool, input), 'invalid_arguments');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { postIdOrUrl: ['https://stackoverflow.com/q/4', 'https://unix.stackexchange.com/a/12'] },
  { postIdOrUrl: [32, 'https://unix.stackexchange.com/a/12'], site: 'stackoverflow' },
  { postIdOrUrl: [32, 'https://unix.stackexchange.com/a/12'], site: 'https://stackoverflow.com/' },
])('rejects ambiguous or mixed sites before dispatch', async (input) => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  expectFailure(await runToolContract(tool, input), 'mixed_sites');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['quota_exceeded', () => page([], false, 0)],
  ['upstream_unavailable', () => page([{ post_id: 3 }])],
  ['upstream_unavailable', () => page([{ ...vote, last_tags: [4] }])],
  ['upstream_unavailable', () => page([{ ...vote, is_rollback: 'false' }])],
  [
    'invalid_parameter',
    () =>
      Response.json(
        { error_name: 'bad_parameter', error_message: 'ids', error_id: 400 },
        { status: 400 },
      ),
  ],
  [
    'invalid_site',
    () =>
      Response.json(
        {
          error_name: 'bad_parameter',
          error_message: 'No site found for name unknown.example',
          error_id: 400,
        },
        { status: 400 },
      ),
  ],
  [
    'paging_depth_limit',
    () =>
      Response.json(
        {
          error_name: 'access_denied',
          error_message: 'page above 25 requires access token or app key',
          error_id: 403,
        },
        { status: 400 },
      ),
  ],
] as const)('mirrors %s with recovery on both surfaces', async (reason, response) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
  expectFailure(
    await runToolContract(tool, { postIdOrUrl: 'https://unknown.example/a/3', page: 26 }),
    reason,
  );
});
