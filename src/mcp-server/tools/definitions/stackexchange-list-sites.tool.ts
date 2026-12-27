/**
 * @fileoverview Tool to enumerate Stack Exchange network sites.
 * @module mcp-server/tools/definitions/stackexchange-list-sites
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { clampPageSize } from '../page-size.js';

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');
}

export const stackexchangeListSites = tool('stackexchange_list_sites', {
  title: 'List Stack Exchange Sites',
  description:
    'Discover Stack Exchange communities by name, apiSiteParameter or audience. Pass apiSiteParameter or siteUrl as site to other tools. Add the standalone word "meta" to include meta sites. Complete catalogs are cached for one hour and shared with display-name resolution.',
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    limit: z
      .int()
      .positive()
      .default(25)
      .describe('Sites to return after filtering. Values above 1000 are reduced to 1000.'),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Number of matching sites to skip. Continue with nextOffset.'),
    filter: z
      .string()
      .optional()
      .describe(
        'Case-insensitive filter. Every token must match the site name, apiSiteParameter, or audience. Include the standalone token "meta" to include meta sites, or pass "meta" alone to browse the complete catalog.',
      ),
  }),
  output: z.object({
    sites: z
      .array(
        z
          .object({
            name: z.string().describe('Human-readable site name (e.g. "Stack Overflow").'),
            apiSiteParameter: z
              .string()
              .describe(
                'Value to pass as the `site` parameter on all other stackexchange_* tools (e.g. "stackoverflow").',
              ),
            siteUrl: z.string().describe('Public URL of the site.'),
            siteType: z
              .string()
              .optional()
              .describe('Upstream site type when known (e.g. "main_site" or "meta_site").'),
            audience: z
              .string()
              .optional()
              .describe('Intended audience description when provided by the API.'),
          })
          .describe('A Stack Exchange network site entry.'),
      )
      .describe('Stack Exchange sites matching the filter and meta-site selection.'),
    totalCount: z.number().describe('Number of sites on this page.'),
    totalMatches: z
      .int()
      .describe(
        'Matching sites before paging. Covers fetched sites only if the catalog is partial.',
      ),
    nextOffset: z
      .int()
      .optional()
      .describe('Offset of the next page when more matches are available.'),
  }),
  enrichment: {
    quotaRemaining: z
      .number()
      .describe(
        'Last remaining quota reported to this server, including calls to other methods. Cached pages spend no quota.',
      ),
    quotaMax: z
      .number()
      .describe('Last reported daily allowance (300 keyless, ~10,000 with API key).'),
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
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A nonblank filter has no searchable letters or numbers.',
      recovery: 'Use a site name, apiSiteParameter or audience word, or omit the filter to browse.',
    },
    {
      reason: 'quota_exceeded',
      thrownBy: 'service',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The Stack Exchange API quota_remaining reached 0 during the site page walk.',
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
      reason: 'invalid_parameter',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Stack Exchange rejected a parameter of the /sites request and named the field.',
      recovery:
        'Retry once — this tool sends no caller-supplied parameter upstream, so no input change fixes it.',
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
    const tokens = normalize(input.filter ?? '')
      .split(/\s+/)
      .filter(Boolean);
    if (input.filter?.trim() && !tokens.length) {
      throw ctx.fail('invalid_filter', 'A site filter needs at least one letter or number.');
    }
    const { sites, quotaRemaining, quotaMax, truncated } =
      await getStackExchangeService().getSites(ctx);
    ctx.enrich({ quotaRemaining, quotaMax });
    const includeMeta = tokens.includes('meta');
    const terms = tokens.filter((token) => token !== 'meta');
    const matching = terms.length
      ? sites.filter((site) => {
          const searchable = normalize(
            `${site.name} ${site.apiSiteParameter} ${site.audience ?? ''}`,
          );
          return terms.every((term) => searchable.includes(term));
        })
      : sites;
    const filtered = includeMeta
      ? matching
      : matching.filter((site) => site.siteType !== 'meta_site');
    const omittedMeta = matching.length - filtered.length;

    const { size, notice } = clampPageSize(input.limit, 1000, 'limit');
    const page = filtered.slice(input.offset, input.offset + size);
    const end = input.offset + page.length;
    const notices = notice ? [notice] : [];
    if (end < filtered.length) {
      notices.push(
        `Showing ${input.offset + 1}–${end} of ${filtered.length} matches. Continue with offset ${end} and the same filter.`,
      );
    } else if (filtered.length && page.length === 0) {
      notices.push(
        `Offset ${input.offset} is past the last of ${filtered.length} matches. Use a smaller offset.`,
      );
    } else if (terms.length > 0 && matching.length === 0) {
      notices.push(
        `No fetched site matched "${input.filter}". Omit the filter to browse communities or use "meta" alone to include all site types.`,
      );
    }
    if (omittedMeta > 0) {
      notices.push(
        `Omitted ${omittedMeta} matching meta site${omittedMeta === 1 ? '' : 's'}. Include the "meta" token to see them.`,
      );
    }
    if (truncated) {
      notices.push(
        'This site list is partial — Stack Exchange still reported more sites when the page walk reached its limit. ' +
          'A site absent from these results may still exist; pass its apiSiteParameter directly to another stackexchange_* tool to check.',
      );
    }
    if (notices.length > 0) {
      ctx.enrich.notice(notices.join(' '));
    }

    ctx.log.info('Listed SE sites', {
      total: filtered.length,
      filtered: terms.length > 0,
      truncated,
    });
    return {
      sites: page,
      totalCount: page.length,
      totalMatches: filtered.length,
      ...(end < filtered.length && { nextOffset: end }),
    };
  },

  format: (result) => {
    const lines: string[] = [
      `**${result.totalCount} site${result.totalCount === 1 ? '' : 's'}** · Matches: ${result.totalMatches}`,
    ];
    if (result.nextOffset !== undefined) lines.push(`Next offset: ${result.nextOffset}`);
    if (!result.totalMatches) lines.push('No sites matched the filter in the returned catalog.');
    lines.push('');
    for (const s of result.sites) {
      lines.push(`## ${escapeMarkdownInline(s.name)}`);
      lines.push(`**api_site_parameter:** ${escapeMarkdownInline(s.apiSiteParameter)}`);
      lines.push(`**URL:** ${markdownLink(s.siteUrl, s.siteUrl)}`);
      if (s.audience) lines.push(`**Audience:** ${escapeMarkdownInline(s.audience)}`);
      if (s.siteType !== undefined)
        lines.push(`**Site type:** ${escapeMarkdownInline(s.siteType)}`);
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
