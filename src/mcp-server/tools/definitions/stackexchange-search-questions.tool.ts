/**
 * @fileoverview Tool to search questions across a Stack Exchange site.
 * @module mcp-server/tools/definitions/stackexchange-search-questions
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { questionRow, questionStats } from '../question-stats.js';

export const stackexchangeSearchQuestions = tool('stackexchange_search_questions', {
  title: 'Search Stack Exchange Questions',
  description:
    'Search a Stack Exchange site for ranked questions with title, score, answer count, isAnswered, tags, ask and last-activity dates, and a short body excerpt. Rows include viewCount and acceptedAnswerId when available. Pass questionId to stackexchange_get_thread for the full question and paged answers. Use page to continue past pageSize and stackexchange_list_sites to discover site values such as "stackoverflow", "superuser" or "unix".',
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    query: z
      .string()
      .describe(
        'Full-text search query (e.g. "python async generator send value"). Pass an empty string to browse with the selected sort and filters.',
      ),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Stack Exchange site to search — the apiSiteParameter (e.g. "stackoverflow", "superuser", "serverfault") or the site\'s domain (e.g. "serverfault.com"). Blank or omitted defaults to "stackoverflow". A unique main site display name (e.g. "Ask Ubuntu") also works, ignoring case and whitespace differences. Call stackexchange_list_sites to discover valid values.',
      ),
    tags: z
      .array(z.string().describe('A single tag to filter by (e.g. "python", "async").'))
      .optional()
      .describe(
        'Filter results by tag. Surrounding whitespace is trimmed and blank entries are ignored.',
      ),
    acceptedOnly: z
      .boolean()
      .optional()
      .describe('When true, return only questions that have an accepted answer.'),
    minScore: z
      .number()
      .int()
      .optional()
      .describe(
        'Minimum question score — excludes questions with lower scores. Setting minScore orders results by score (votes), which may differ from the requested sort.',
      ),
    sort: z
      .enum(['relevance', 'votes', 'activity', 'newest'])
      .default('relevance')
      .describe(
        'Result ordering: "relevance" (default, best match), "votes" (highest score first), ' +
          '"activity" (most recently active), "newest" (most recently created).',
      ),
    pageSize: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(10)
      .describe('Number of results to return (1–30, default 10).'),
    page: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe(
        'Page of results to return, 1-based (default 1). Page 2 with pageSize 10 returns results 11–20. ' +
          'Each page costs one API quota unit on a recognized site (300/day without a key). Resolving a rejected display name adds requests. ' +
          'Without STACKEXCHANGE_API_KEY, Stack Exchange refuses any page above 25.',
      ),
  }),
  output: z.object({
    questions: z
      .array(
        questionRow
          .extend({
            excerpt: z
              .string()
              .optional()
              .describe(
                'Opening prose of the question body, trimmed to roughly 300 characters and ending in "…" when cut. ' +
                  'Code blocks and markdown structure are omitted; absent when the question body is nothing but code.',
              ),
          })
          .describe(
            'A Stack Exchange question with score, answer count, tags, dates, and optional excerpt.',
          ),
      )
      .describe('Questions matching the supplied criteria, ordered by the applied sort.'),
    page: z
      .number()
      .int()
      .describe('The 1-based page these results came from — 1 when the input omitted page.'),
    attribution: z
      .string()
      .describe(
        'Content license notice. Stack Exchange content is licensed under CC BY-SA 4.0 and requires attribution.',
      ),
  }),
  enrichment: {
    site: z
      .string()
      .optional()
      .describe('Effective apiSiteParameter when a display name was resolved.'),
    quotaRemaining: z.number().describe('Remaining API quota calls for the current day.'),
    quotaMax: z
      .number()
      .describe('Maximum API quota calls per day (300 keyless, ~10,000 with API key).'),
    truncated: z.boolean().optional().describe('True when results were capped at pageSize.'),
    shown: z.number().optional().describe('Number of results returned.'),
    cap: z.number().optional().describe('The pageSize cap applied to this request.'),
    notice: z
      .string()
      .optional()
      .describe('Actionable guidance when results are empty or filtered.'),
    appliedSort: z
      .enum(['relevance', 'votes', 'activity', 'newest'])
      .describe('Sort Stack Exchange applied to these results.'),
    sortOverrideReason: z
      .string()
      .optional()
      .describe('Present only when appliedSort differs from the requested sort; says why.'),
  },
  enrichmentTrailer: {
    site: { label: 'Site' },
    notice: { render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`) },
    quotaRemaining: { label: 'Quota Remaining' },
    quotaMax: { label: 'Quota Max' },
    appliedSort: { label: 'Sort' },
    sortOverrideReason: {
      render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`),
    },
  },

  errors: [
    {
      reason: 'invalid_site',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The provided site value is not a valid Stack Exchange network site identifier.',
      recovery:
        'Call stackexchange_list_sites and retry with an apiSiteParameter or domain. A display name must match exactly one main site, ignoring case and whitespace differences.',
    },
    {
      reason: 'invalid_parameter',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Stack Exchange rejected a request parameter and named the field rather than reporting a bad site.',
      recovery:
        'Correct the parameter named in the error message — tags must be exact tag names and pageSize must be 1–30.',
    },
    {
      reason: 'quota_exceeded',
      thrownBy: 'service',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The Stack Exchange API quota_remaining has reached 0.',
      retryable: false,
      recovery:
        'Quota resets at midnight UTC; set STACKEXCHANGE_API_KEY to lift the limit to 10,000 per day.',
    },
    {
      reason: 'throttled',
      thrownBy: 'service',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Stack Exchange returned an IP throttle, or the backoff for this API method exceeds the remaining time.',
      recovery:
        'Wait the retryAfter seconds shown before retrying. A method backoff applies to that method across sites. HTTP 429 and throttle_violation apply to every method. An IP throttle lasting hours can indicate exhausted daily quota. A registered STACKEXCHANGE_API_KEY raises the default allowance to 10,000 requests per day.',
    },
    {
      reason: 'pacer_shed',
      thrownBy: 'service',
      code: JsonRpcErrorCode.RateLimited,
      when: "The call would wait in this server's queue to Stack Exchange longer than its time budget allows.",
      recovery: 'Wait the retryAfter seconds shown before retrying the queued request.',
    },
    {
      reason: 'paging_depth_limit',
      thrownBy: 'service',
      code: JsonRpcErrorCode.Forbidden,
      when: 'Stack Exchange refused the requested page because paging above page 25 needs a key.',
      recovery:
        'Retry with page 25 or lower, or set STACKEXCHANGE_API_KEY to reach pages beyond 25.',
    },
    {
      reason: 'invalid_api_key',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'Stack Exchange does not recognize the API key this server is configured with.',
      recovery:
        'No tool input can fix this — ask the operator to correct STACKEXCHANGE_API_KEY in the server environment.',
    },
    {
      reason: 'upstream_unavailable',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Stack Exchange reported itself temporarily unavailable or failing internally, or answered with a body that is not the expected JSON envelope.',
      recovery:
        'Retry in a few minutes — Stack Exchange is degraded and no change to the input helps.',
    },
  ],

  async handler(input, ctx) {
    const svc = getStackExchangeService();
    const query = input.query.trim();
    const tags = input.tags?.map((tag) => tag.trim()).filter(Boolean);
    const {
      questions,
      quotaRemaining,
      quotaMax,
      hasMore,
      appliedSort,
      siteUsed: site,
      siteNotice,
    } = await svc.searchQuestions(
      {
        query,
        site: input.site.trim() || 'stackoverflow',
        ...(tags?.length ? { tags } : {}),
        ...(input.acceptedOnly !== undefined ? { acceptedOnly: input.acceptedOnly } : {}),
        ...(input.minScore !== undefined ? { minScore: input.minScore } : {}),
        sort: input.sort,
        pageSize: input.pageSize,
        page: input.page,
      },
      ctx,
    );

    // minScore is the only override: Stack Exchange's `min` bounds the active
    // sort field, and votes is its only score sort.
    ctx.enrich({
      ...(siteNotice && { site }),
      quotaRemaining,
      quotaMax,
      appliedSort,
      ...(appliedSort !== input.sort
        ? {
            sortOverrideReason: `minScore filters on score, which Stack Exchange applies only under the votes sort, so results are ordered by votes instead of "${input.sort}".`,
          }
        : {}),
    });

    const browseNotice = [
      siteNotice,
      !query && !tags?.length ? 'No query or tag filter was applied.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    // Truncation and the browse notice share the same enrichment field.
    if (questions.length >= input.pageSize && hasMore) {
      ctx.enrich.truncated({
        shown: questions.length,
        cap: input.pageSize,
        guidance: `${browseNotice ? `${browseNotice} ` : ''}Showing page ${input.page}; Stack Exchange has more results. Request page ${input.page + 1} with the same query and pageSize to continue — one API quota unit per page${siteNotice ? ` with site "${site}"` : ''}.`,
      });
    } else if (questions.length === 0) {
      const scope = query ? ` for "${query}"` : tags?.length ? ' for the tagged questions' : '';
      const emptyNotice =
        input.page > 1
          ? `Page ${input.page} is past the end of the results${scope} on ${site}. Request a lower page.`
          : query
            ? `No questions matched "${query}" on ${site}. Try broader terms, different tags, or a different site.`
            : `No questions found on ${site}. Try different tags or a different site.`;
      ctx.enrich.notice(browseNotice ? `${browseNotice} ${emptyNotice}` : emptyNotice);
    } else if (browseNotice) {
      ctx.enrich.notice(browseNotice);
    }

    ctx.log.info('Searched SE questions', {
      query,
      site,
      page: input.page,
      count: questions.length,
    });

    return {
      questions,
      page: input.page,
      attribution:
        'Stack Exchange Network — content licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)',
    };
  },

  format: (result) => {
    if (result.questions.length === 0) {
      return [{ type: 'text', text: `No questions found (page ${result.page}).` }];
    }
    const lines: string[] = [`**Page ${result.page}**\n`];
    for (const q of result.questions) {
      lines.push(`## ${escapeMarkdownInline(q.title)}`);
      lines.push(questionStats(q));
      lines.push(`**Tags:** ${escapeMarkdownInline(q.tags.join(', '))}`);
      lines.push(`**Link:** ${markdownLink(q.link, q.link)}`);
      if (q.excerpt) lines.push(`\n${escapeMarkdownInline(q.excerpt)}`);
      lines.push('');
    }
    lines.push(`---\n*${result.attribution}*`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
