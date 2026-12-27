/**
 * @fileoverview Read Stack Exchange's ranked answerers for a tag.
 * @module mcp-server/tools/definitions/stackexchange-get-top-answerers
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownImage, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { normalizeTopAnswerer, type SeTopAnswerer } from '@/services/stackexchange/top-answerer.js';
import { POST_ATTRIBUTION } from '../attribution.js';
import { clampPageSize } from '../page-size.js';
import { normalizeSite } from '../site-input.js';

const period = z.enum(['all_time', 'month']);

/** Results follow the upstream ranking, including its order within ties. */
export const stackexchangeGetTopAnswerers = tool('stackexchange_get_top_answerers', {
  title: 'Get Stack Exchange Top Answerers',
  description:
    'Find the top 20 answerers for one tag by answer score, with answer counts and available profiles. Choose all_time or month (last 30 days). Pass userId and the same site to stackexchange_get_user for a profile. Include the same tag to see their top answers.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    tag: z
      .string()
      .describe(
        'Exact tag name, such as python-polars, c++ or c#. Whitespace is trimmed. An empty first page costs extra tag checks and a retry for synonyms.',
      ),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Site apiSiteParameter, domain, HTTP(S) site URL or unique main-site display name. Blank defaults to stackoverflow.',
      ),
    period: period.default('all_time').describe('Ranking period. Use month for the last 30 days.'),
    page: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe('One-based page within the top 20. Keep pageSize fixed across calls.'),
    pageSize: z
      .number()
      .int()
      .min(1)
      .default(10)
      .describe(
        'Answerers per page (default 10). Values above 20 are reduced to 20 with a notice.',
      ),
  }),
  output: z.object({
    tag: z.string().describe('Tag used for the ranking.'),
    site: z.string().describe('Site used for the ranking.'),
    period: period.describe('Ranking period. Month covers the last 30 days.'),
    page: z.number().int().describe('One-based page requested.'),
    pageSize: z.number().int().describe('Applied number of rows per page.'),
    hasMore: z.boolean().describe('Whether Stack Exchange has another page for this ranking.'),
    answerers: z
      .array(
        z
          .object({
            userId: z
              .number()
              .int()
              .optional()
              .describe('Site user ID for stackexchange_get_user, when available.'),
            displayName: z.string().optional().describe('User display name.'),
            answerCount: z
              .number()
              .int()
              .optional()
              .describe('Answers for this tag in the selected period.'),
            answerScore: z
              .number()
              .int()
              .optional()
              .describe('Combined answer score for this tag in the selected period.'),
            link: z.string().optional().describe('Site profile URL.'),
            reputation: z.number().int().optional().describe('Reputation on this site.'),
            userType: z.string().optional().describe('Stack Exchange user type.'),
            accountId: z
              .number()
              .int()
              .optional()
              .describe('Network account ID, distinct from the site user ID.'),
            profileImage: z.string().optional().describe('Profile image URL.'),
            acceptRate: z
              .number()
              .int()
              .optional()
              .describe('User acceptance rate as a percentage, when published.'),
          })
          .describe('A ranked answerer with available site and network profile fields.'),
      )
      .describe('Answerers in Stack Exchange score order.'),
    attribution: z
      .string()
      .describe('Contributor credit and guidance on licensing individual posts.'),
  }),
  enrichment: {
    quotaRemaining: z.number().describe('Remaining daily API quota.'),
    quotaMax: z.number().describe('Maximum daily API quota.'),
    notice: z.string().optional().describe('Site resolution and paging guidance.'),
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
      when: 'The supplied tag is blank or a URL dot segment.',
      recovery:
        'Pass a tag name such as "python", or use stackexchange_search_questions to browse.',
    },
    {
      reason: 'invalid_site',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The provided site value is not a valid Stack Exchange network site identifier.',
      recovery:
        'Call stackexchange_list_sites and retry with an apiSiteParameter, domain or HTTP(S) site URL. A display name must match exactly one main site, ignoring case and whitespace differences.',
    },
    {
      reason: 'invalid_parameter',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Stack Exchange rejected a request parameter and named the field rather than reporting a bad site.',
      recovery:
        'Correct the parameter named in the error message — tag must be an exact tag name and pageSize must be a positive integer.',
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
    const { page, period } = input;
    const { size: pageSize, notice: sizeNotice } = clampPageSize(input.pageSize, 20);
    const {
      items,
      siteUsed,
      siteNotice,
      tagNotice,
      appliedTags,
      hasMore,
      quotaRemaining,
      quotaMax,
    } = await getStackExchangeService().getPage<SeTopAnswerer>(
      {
        tagPath: (name) => `/tags/${encodeURIComponent(name)}/top-answerers/${period}`,
        tags: [tag],
        site: normalizeSite(input.site) ?? 'stackoverflow',
        page,
        pageSize,
      },
      ctx,
    );

    const notices = siteNotice ? [siteNotice] : [];
    if (sizeNotice) notices.push(sizeNotice);
    if (tagNotice) notices.push(tagNotice);
    if (!items.length && !hasMore) {
      notices.push(
        page > 1
          ? `Page ${page} is past the end of this ranking. Request a lower page.`
          : 'No answerers found. Check the tag, site and ranking period.',
      );
    } else if (hasMore) {
      notices.push(
        `Request page ${page + 1} with the same tag, site, period and pageSize to continue.`,
      );
    }
    ctx.enrich({ quotaRemaining, quotaMax, ...(notices.length && { notice: notices.join(' ') }) });
    return {
      tag: appliedTags?.[0] ?? tag,
      site: siteUsed,
      period,
      page,
      pageSize,
      hasMore,
      answerers: items.map(normalizeTopAnswerer),
      attribution: POST_ATTRIBUTION,
    };
  },
  format: (result) => {
    const lines = [
      `## Top answerers for ${escapeMarkdownInline(result.tag)} on ${escapeMarkdownInline(result.site)}`,
      `Period: ${result.period} | Page: ${result.page} | Page size: ${result.pageSize} | More: ${result.hasMore}`,
    ];
    for (const [index, row] of result.answerers.entries()) {
      const rank = (result.page - 1) * result.pageSize + index + 1;
      const fields = [`**Rank ${rank}**`];
      if (row.displayName !== undefined) fields.push(escapeMarkdownInline(row.displayName));
      if (row.answerScore !== undefined) fields.push(`Score: ${row.answerScore}`);
      if (row.answerCount !== undefined) fields.push(`Answers: ${row.answerCount}`);
      if (row.userId !== undefined) fields.push(`User ID: ${row.userId}`);
      if (row.userType !== undefined) fields.push(`Type: ${escapeMarkdownInline(row.userType)}`);
      if (row.reputation !== undefined) fields.push(`Reputation: ${row.reputation}`);
      if (row.accountId !== undefined) fields.push(`Account ID: ${row.accountId}`);
      if (row.acceptRate !== undefined) fields.push(`Accept rate: ${row.acceptRate}%`);
      if (row.link !== undefined) fields.push(markdownLink('Profile', row.link));
      if (row.profileImage !== undefined) fields.push(markdownImage('Avatar', row.profileImage));
      lines.push('', fields.join(' | '));
    }
    lines.push('', `*${result.attribution}*`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
