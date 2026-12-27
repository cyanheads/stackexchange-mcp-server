/**
 * @fileoverview Closure and question statistics on tools that return questions.
 * @module tests/tools/question-closure.contract
 */
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeGetTagFaq } from '@/mcp-server/tools/definitions/stackexchange-get-tag-faq.tool.js';
import { stackexchangeGetThread } from '@/mcp-server/tools/definitions/stackexchange-get-thread.tool.js';
import { stackexchangeSearchQuestions } from '@/mcp-server/tools/definitions/stackexchange-search-questions.tool.js';
import { initStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

const question = {
  question_id: 3975376,
  title: 'Copying an object',
  link: 'https://stackoverflow.com/q/3975376',
  score: 5,
  tags: ['python'],
  answer_count: 0,
  is_answered: false,
  body: '<p>Question body.</p>',
};

function serveQuestion(fields: Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    Response.json({
      items: String(input).includes('/answers?') ? [] : [{ ...question, ...fields }],
      has_more: false,
      quota_remaining: 250,
      quota_max: 300,
    }),
  );
}

beforeEach(() => initStackExchangeService({} as AppConfig, {} as StorageService));
afterEach(() => vi.restoreAllMocks());

describe.each([
  ['search', () => runToolContract(stackexchangeSearchQuestions, { query: 'copy' })],
  ['FAQ', () => runToolContract(stackexchangeGetTagFaq, { tag: 'python' })],
] as const)('%s question statistics', (_name, call) => {
  it.each([0, 125])(
    'reports %i views and the accepted answer without another request',
    async (views) => {
      const fetch = serveQuestion({
        is_answered: true,
        answer_count: 1,
        accepted_answer_id: 79996837,
        view_count: views,
      });
      const result = await call();
      expect(result.structuredContent).toMatchObject({
        questions: [{ isAnswered: true, acceptedAnswerId: 79996837, viewCount: views }],
      });
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      expect(text).toContain(`**Views:** ${views}`);
      expect(text).toContain('**Accepted Answer ID:** 79996837');
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps an answered question distinct from an accepted answer', async () => {
    const fetch = serveQuestion({ is_answered: true, answer_count: 1 });
    const result = await call();
    expect(result.structuredContent).toMatchObject({ questions: [{ isAnswered: true }] });
    expect(result.structuredContent).not.toHaveProperty('questions.0.acceptedAnswerId');
    expect(result.structuredContent).not.toHaveProperty('questions.0.viewCount');
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('**Answered:** Yes');
    expect(text).not.toMatch(/Views:|Accepted Answer ID:/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('question closure on the wire', () => {
  it.each([
    ['search', () => runToolContract(stackexchangeSearchQuestions, { query: 'moved' })],
    ['FAQ', () => runToolContract(stackexchangeGetTagFaq, { tag: 'migration' })],
    ['thread', () => runToolContract(stackexchangeGetThread, { questionIdOrUrl: '3975376' })],
  ] as const)(
    'reports licenses and migration destinations on both %s surfaces',
    async (surface, call) => {
      const fetch = serveQuestion({
        content_license: 'CC BY-SA 3.0',
        migrated_to: {
          question_id: 1942409,
          on_date: 1679868108,
          other_site: { api_site_parameter: 'superuser', site_url: 'https://superuser.com' },
        },
      });
      const result = await call();
      const expected = {
        contentLicense: 'CC BY-SA 3.0',
        migratedTo: {
          questionId: 1942409,
          site: 'superuser',
          date: '2023-03-26T22:01:48.000Z',
          link: 'https://superuser.com/q/1942409',
        },
      };
      expect(result.structuredContent).toMatchObject(
        surface === 'thread' ? expected : { questions: [expected] },
      );
      expect(result.structuredContent).toHaveProperty(
        'attribution',
        expect.stringContaining('contributors'),
      );
      if (surface === 'thread')
        expect(result.structuredContent).toHaveProperty(
          'notice',
          expect.stringMatching(/superuser.*1942409/),
        );
      const text = JSON.stringify(result.content);
      for (const field of [
        'CC BY-SA 3.0',
        '2023-03-26T22:01:48.000Z',
        'https://superuser.com/q/1942409',
        'contributors',
      ])
        expect(text).toContain(field);
      expect(text).not.toContain('CC BY-SA 4.0');
      expect(fetch).toHaveBeenCalledTimes(surface === 'thread' ? 2 : 1);
    },
  );

  it.each([70974264, '70974264', ' 0070974264 '])(
    'resolves a bare answer %s once and preserves metadata on its thread',
    async (questionIdOrUrl) => {
      const answer = {
        answer_id: 70974264,
        question_id: 70968749,
        score: 2,
        is_accepted: true,
        body: '<p>Answer</p>',
        content_license: 'CC BY-SA 2.5',
        community_owned_date: 1679868108,
      };
      const comment = {
        comment_id: 230,
        owner: { user_id: 17 },
        content_license: 'CC BY-SA 4.0',
        score: 1,
        body: 'Hi',
      };
      const replies = [
        [],
        [answer],
        [
          {
            ...question,
            question_id: 70968749,
            accepted_answer_id: 70974264,
            answer_count: 1,
            last_edit_date: 1679868108,
            locked_date: 1679868109,
          },
        ],
        [],
        [{ ...comment, post_id: 70968749 }],
        [{ ...comment, post_id: 70974264 }],
      ];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        Response.json({
          items: replies.shift(),
          quota_remaining: 52,
          quota_max: 300,
          has_more: false,
        }),
      );
      const result = await runToolContract(stackexchangeGetThread, {
        questionIdOrUrl,
        includeComments: true,
      });
      expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
        '/2.3/questions/70974264',
        '/2.3/answers/70974264',
        '/2.3/questions/70968749',
        '/2.3/questions/70968749/answers',
        '/2.3/questions/70968749/comments',
        '/2.3/answers/70974264/comments',
      ]);
      const comments = [{ authorUserId: 17, contentLicense: 'CC BY-SA 4.0' }];
      expect(result.structuredContent).toMatchObject({
        questionId: 70968749,
        notice: expect.stringMatching(/70974264.*70968749/),
        lastEditDate: '2023-03-26T22:01:48.000Z',
        lockedDate: '2023-03-26T22:01:49.000Z',
        comments,
        answers: [
          {
            answerId: 70974264,
            comments,
            contentLicense: 'CC BY-SA 2.5',
            communityOwnedDate: '2023-03-26T22:01:48.000Z',
          },
        ],
      });
      expect(result.structuredContent).not.toHaveProperty('contentLicense');
      expect(result.structuredContent).not.toHaveProperty('migratedTo');
      const text = JSON.stringify(result.content);
      for (const field of [
        '70974264',
        '70968749',
        'user_id: 17',
        'CC BY-SA 4.0',
        'CC BY-SA 2.5',
        '2023-03-26T22:01:49.000Z',
        '2023-03-26T22:01:48.000Z',
      ])
        expect(text).toContain(field);
    },
  );

  it.each([
    ['123', 2],
    ['/q/123', 1],
    ['/questions/123/title', 1],
  ])('limits answer recovery on %s to bare IDs', async (questionIdOrUrl, count) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        Response.json({ items: [], quota_remaining: 52, quota_max: 300, has_more: false }),
      );
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl });
    expect(fetch).toHaveBeenCalledTimes(count);
    expect(result.structuredContent).toHaveProperty('error.data.reason', 'question_not_found');
    expect(JSON.stringify(result.content)).toContain('answer ID');
  });
  it('keeps the body and omits closure fields on an open thread', async () => {
    const fetch = serveQuestion({});
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '3975376' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ bodyMarkdown: 'Question body.' });
    for (const key of ['closedReason', 'closedDate', 'duplicateOf']) {
      expect(result.structuredContent).not.toHaveProperty(key);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['search', () => runToolContract(stackexchangeSearchQuestions, { query: 'copy' })],
    ['FAQ', () => runToolContract(stackexchangeGetTagFaq, { tag: 'python' })],
    ['thread', () => runToolContract(stackexchangeGetThread, { questionIdOrUrl: '3975376' })],
  ] as const)('reports a nonduplicate closure on both %s surfaces', async (surface, call) => {
    serveQuestion({ closed_reason: 'Needs details', closed_date: 1679868108 });
    const result = await call();
    expect(result.isError).toBeFalsy();
    const expected = { closedReason: 'Needs details', closedDate: '2023-03-26T22:01:48.000Z' };
    expect(result.structuredContent).toMatchObject(
      surface === 'thread' ? expected : { questions: [expected] },
    );
    const text = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).toContain('Needs details');
    expect(text).toContain('2023-03-26T22:01:48.000Z');
    expect(result.structuredContent).not.toHaveProperty('duplicateOf');
  });

  it('preserves every original in order and its optional accepted answer without another request', async () => {
    const fetch = serveQuestion({
      closed_reason: 'Duplicate',
      closed_details: {
        original_questions: [
          {
            question_id: 184710,
            title: 'Copy &amp; reference',
            answer_count: 31,
            accepted_answer_id: 184745,
          },
          { question_id: 2438938, title: 'Copy on assignment?', answer_count: 0 },
        ],
      },
    });
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '3975376' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toHaveProperty('duplicateOf', [
      { questionId: 184710, title: 'Copy & reference', answerCount: 31, acceptedAnswerId: 184745 },
      { questionId: 2438938, title: 'Copy on assignment?', answerCount: 0 },
    ]);
    expect(result.structuredContent).not.toHaveProperty('closedDate');
    const text = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    for (const value of [
      '184710',
      'Copy & reference',
      '31',
      '184745',
      '2438938',
      'Copy on assignment',
    ])
      expect(text).toContain(value);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
