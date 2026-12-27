/**
 * @fileoverview Rendered table values on both tool response surfaces.
 * @module tests/tools/table-markdown.contract
 */
import { execFileSync } from 'node:child_process';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stackexchangeGetAnswers } from '@/mcp-server/tools/definitions/stackexchange-get-answers.tool.js';
import { stackexchangeGetPostRevisions } from '@/mcp-server/tools/definitions/stackexchange-get-post-revisions.tool.js';
import { stackexchangeGetThread } from '@/mcp-server/tools/definitions/stackexchange-get-thread.tool.js';
import { normalizeHtml } from '@/services/stackexchange/html-normalizer.js';
import {
  getStackExchangeService,
  initStackExchangeService,
} from '@/services/stackexchange/stackexchange-service.js';

/** Use Bun's independent Markdown renderer rather than reimplementing escape parsing. */
function renderAll(...markdown: string[]): string[] {
  const raw = execFileSync(
    'bun',
    [
      '-e',
      'console.write(JSON.stringify((await Bun.stdin.json()).map(text => Bun.markdown.html(text))))',
    ],
    {
      input: JSON.stringify(markdown),
      encoding: 'utf8',
    },
  );
  const pages: unknown = JSON.parse(raw);
  if (
    !Array.isArray(pages) ||
    pages.length !== markdown.length ||
    !pages.every((page) => typeof page === 'string')
  ) {
    throw new Error('Incomplete Markdown render.');
  }
  return pages;
}
const table = String.raw`<table><tr><th>A</th><th>B</th></tr><tr><td>x\|y</td><td>a\*b</td></tr></table>`;
const linkedKey = '<kbd><a href="/a(b)|c"><img src="/x&#124;y" alt="key"></a></kbd>';
const body = `<table><tr><th>A</th><th>B</th></tr><tr><td>${linkedKey}</td><td>keep</td></tr></table><ol start="10"><li>before<ul><li>child</li></ul>after</li></ol>`;
const comment = '<b>press</b><strong> here</strong>';
afterEach(() => vi.restoreAllMocks());

describe('table escaping', () => {
  it.each([
    ['<a href="/a|b">target</a>', '<a href="/a%7Cb">target</a>'],
    ['<img src="/a|b" alt="A|B">', '<img src="/a%7Cb" alt="A|B" />'],
  ])('keeps cells after %s', (value, expected) => {
    const html = `<table><tr><th>value</th><th>other</th></tr><tr><td>${value}</td><td>keep</td></tr></table>`;
    expect(renderAll(normalizeHtml(html))[0]).toContain(`<td>${expected}</td><td>keep</td>`);
  });

  it('renders the same linked keys and list structure in threads, answer batches and edits', async () => {
    initStackExchangeService({} as AppConfig, {} as StorageService);
    const answer = {
      answer_id: 2,
      question_id: 1,
      score: 1,
      is_accepted: false,
      body,
      link: 'https://stackoverflow.com/a/2',
      title: 'Keys',
      creation_date: 1,
      last_activity_date: 1,
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      let item: Record<string, unknown>;
      if (path.endsWith('/comments')) {
        item = {
          comment_id: 3,
          post_id: path.includes('/answers/') ? 2 : 1,
          body: comment,
          score: 0,
        };
      } else if (path.endsWith('/revisions')) {
        item = {
          post_id: 2,
          post_type: 'answer',
          revision_type: 'single_user',
          creation_date: 1,
          body,
          comment,
        };
      } else if (path.includes('/answers')) item = answer;
      else {
        item = {
          question_id: 1,
          title: 'Keys',
          link: 'https://stackoverflow.com/q/1',
          score: 1,
          tags: [],
          answer_count: 1,
          is_answered: true,
          body,
        };
      }
      return Response.json({
        items: [item],
        has_more: false,
        quota_remaining: 100,
        quota_max: 300,
      });
    });
    const thread = await runToolContract(stackexchangeGetThread, {
      questionIdOrUrl: '1',
      includeComments: true,
    });
    const batch = await runToolContract(stackexchangeGetAnswers, { answerIdsOrUrls: [2] });
    const edits = await runToolContract(stackexchangeGetPostRevisions, {
      postIdOrUrl: '2',
      includeBodies: true,
    });
    getStackExchangeService().dispose();
    const question = stackexchangeGetThread.output.parse(thread.structuredContent);
    const answers = stackexchangeGetAnswers.output.parse(batch.structuredContent);
    const revisions = stackexchangeGetPostRevisions.output.parse(edits.structuredContent);
    const markdown = [thread, batch, edits].map((result) =>
      result.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n'),
    );
    for (const html of renderAll(
      question.bodyMarkdown,
      question.answers[0]?.bodyMarkdown ?? '',
      answers.answers[0]?.bodyMarkdown ?? '',
      revisions.revisions[0]?.bodyMarkdown ?? '',
      ...markdown,
    )) {
      expect(html).toContain(
        '<a href="https://stackoverflow.com/a(b)%7Cc"><img src="https://stackoverflow.com/x%7Cy" alt="key" /></a></td><td>keep</td>',
      );
      expect(html).toMatch(/<li>child<\/li>\s*<\/ul>\s*<p>after<\/p>/);
    }
    for (const html of renderAll(
      question.comments?.[0]?.bodyMarkdown ?? '',
      question.answers[0]?.comments?.[0]?.bodyMarkdown ?? '',
      revisions.revisions[0]?.comment ?? '',
      markdown[0] ?? '',
      markdown[2] ?? '',
    ))
      expect(html).toContain('<strong>press here</strong>');
  });

  it('preserves literal backslashes and column boundaries when rendered', () => {
    expect(renderAll(normalizeHtml(table))[0]).toContain(
      String.raw`<tr><td>x\|y</td><td>a\*b</td></tr>`,
    );
  });

  it('preserves inline formatting, code and one-pass entity decoding', () => {
    const html =
      '<table><tr><th>A</th></tr><tr><td><strong>bold</strong> <a href="https://example.com">link</a> <code>a\\*b</code> &amp;lt;</td></tr></table>';
    const markdown = normalizeHtml(html);
    expect(markdown).toContain('**bold** [link](https://example.com) `a\\*b` &lt;');
    expect(renderAll(markdown)[0]).toContain(
      '<strong>bold</strong> <a href="https://example.com">link</a> <code>a\\*b</code> &lt;',
    );
  });

  it('carries correct rendered question and answer cells on both response surfaces', async () => {
    initStackExchangeService({} as AppConfig, {} as StorageService);
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify({
            items: String(input).includes('/answers')
              ? [{ answer_id: 2, question_id: 1, score: 1, is_accepted: false, body: table }]
              : [
                  {
                    question_id: 1,
                    title: 'Escaping',
                    link: 'https://stackoverflow.com/q/1',
                    score: 1,
                    tags: [],
                    answer_count: 1,
                    is_answered: true,
                    body: table,
                  },
                ],
            has_more: false,
            quota_remaining: 100,
            quota_max: 300,
          }),
        ),
    );
    const result = await runToolContract(stackexchangeGetThread, { questionIdOrUrl: '1' });
    expect(result.isError).toBeFalsy();
    const output = stackexchangeGetThread.output.parse(result.structuredContent);
    const text = result.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    for (const html of renderAll(
      output.bodyMarkdown,
      output.answers[0]?.bodyMarkdown ?? '',
      text,
    )) {
      expect(html).toContain(String.raw`<tr><td>x\|y</td><td>a\*b</td></tr>`);
    }
    getStackExchangeService().dispose();
  });
});
