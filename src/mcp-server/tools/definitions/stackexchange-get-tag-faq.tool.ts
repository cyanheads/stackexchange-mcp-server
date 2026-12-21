/**
 * @fileoverview Tool to fetch a tag's frequently asked questions (tag FAQ), in Stack Exchange's order.
 * @module mcp-server/tools/definitions/stackexchange-get-tag-faq
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { questionRow, questionStats } from '../question-stats.js';

export const stackexchangeGetTagFaq = tool('stackexchange_get_tag_faq', {
  title: 'Get Stack Exchange Tag FAQ',
  description:
    'Fetch the frequently asked questions for a tag on a Stack Exchange site — Stack Exchange\'s own "frequently asked" selection, returned in its order, not ranked by score; compare the scores yourself. Returns a question list without bodies; use stackexchange_get_thread to read the full body and answers for any result. Results past the pageSize cap are reachable with the `page` parameter. Use this tool to find the questions a community keeps coming back to on a topic (e.g. tag "javascript" on stackoverflow). Use stackexchange_search_questions for free-text search rather than tag-based browsing.',
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    tag: z
      .string()
      .describe(
        'Exact tag name after trimming whitespace, e.g. "python" or ".net". Empty names, "." and ".." are invalid.',
      ),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Stack Exchange site — the apiSiteParameter (e.g. "stackoverflow", "superuser") or the site\'s domain (e.g. "superuser.com"). Blank or omitted defaults to "stackoverflow". A unique main site display name (e.g. "Ask Ubuntu") also works, ignoring case and whitespace differences. Call stackexchange_list_sites to discover valid values.',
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
        questionRow.describe(
          'A Stack Exchange FAQ question with score, answer count, tags, and dates.',
        ),
      )
      .describe(
        "The frequently asked questions for the specified tag, in Stack Exchange's order — not sorted by score.",
      ),
    tag: z.string().describe('Tag name used for this FAQ lookup.'),
    site: z.string().describe('Effective Stack Exchange site used for this lookup.'),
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
  },
  enrichmentTrailer: {
    notice: { render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`) },
    quotaRemaining: { label: 'Quota Remaining' },
    quotaMax: { label: 'Quota Max' },
  },

  errors: [
    {
      reason: 'invalid_tag',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The trimmed tag is empty, "." or "..".',
      recovery:
        'Pass a tag name such as "python" or ".net" instead of a blank, "." or "..", or use stackexchange_search_questions to browse.',
    },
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
        'Correct the parameter named in the error message — tag must be an exact tag name and pageSize must be 1–30.',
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
    const tag = input.tag.trim();
    if (!tag || tag === '.' || tag === '..')
      throw ctx.fail('invalid_tag', 'A valid tag name is required.');

    const svc = getStackExchangeService();
    const {
      questions,
      quotaRemaining,
      quotaMax,
      hasMore,
      siteUsed: site,
      siteNotice,
    } = await svc.getTagFaq(
      {
        tag,
        site: input.site.trim() || 'stackoverflow',
        pageSize: input.pageSize,
        page: input.page,
      },
      ctx,
    );

    ctx.enrich({ quotaRemaining, quotaMax });

    // The two notices are mutually exclusive — a filled page cannot be an empty
    // one — and `truncated()` writes `notice` last-wins, so the branch is what
    // keeps one from overwriting the other.
    if (questions.length >= input.pageSize && hasMore) {
      ctx.enrich.truncated({
        shown: questions.length,
        cap: input.pageSize,
        guidance: `${siteNotice ? `${siteNotice} ` : ''}Showing page ${input.page}; Stack Exchange has more results. Request page ${input.page + 1} with the same tag and pageSize to continue — one API quota unit per page${siteNotice ? ` with site "${site}"` : ''}.`,
      });
    } else if (questions.length === 0) {
      const emptyNotice =
        input.page > 1
          ? `Page ${input.page} is past the end of the FAQ for tag "${tag}" on ${site}. Request a lower page.`
          : `No FAQ questions found for tag "${tag}" on ${site}. Verify the tag name or try a different site.`;
      ctx.enrich.notice(siteNotice ? `${siteNotice} ${emptyNotice}` : emptyNotice);
    } else if (siteNotice) {
      ctx.enrich.notice(siteNotice);
    }

    ctx.log.info('Fetched SE tag FAQ', {
      tag,
      site,
      page: input.page,
      count: questions.length,
    });

    return {
      questions,
      tag,
      site,
      page: input.page,
      attribution:
        'Stack Exchange Network — content licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)',
    };
  },

  format: (result) => {
    const lines: string[] = [
      `## Tag FAQ: ${escapeMarkdownInline(result.tag)} on ${escapeMarkdownInline(result.site)} — page ${result.page}\n`,
    ];
    if (result.questions.length === 0) {
      lines.push('No FAQ questions found for this tag.');
      lines.push('');
      lines.push(`---\n*${result.attribution}*`);
      return [{ type: 'text', text: lines.join('\n') }];
    }
    for (const q of result.questions) {
      lines.push(`### ${escapeMarkdownInline(q.title)}`);
      lines.push(questionStats(q));
      lines.push(`**Tags:** ${escapeMarkdownInline(q.tags.join(', '))}`);
      lines.push(`**Link:** ${markdownLink(q.link, q.link)}`);
      lines.push('');
    }
    lines.push(`---\n*${result.attribution}*`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
