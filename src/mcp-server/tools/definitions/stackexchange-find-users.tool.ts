/**
 * @fileoverview Discover site-specific user IDs by display name.
 * @module mcp-server/tools/definitions/stackexchange-find-users
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { decodeHtmlEntities } from '@/services/stackexchange/html-normalizer.js';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { normalizeSite } from '../site-input.js';

const users = z.array(
  z.object({
    user_id: z.int(),
    display_name: z.string(),
    reputation: z.int(),
    link: z.string(),
  }),
);

/** A display name is neither unique nor permanent, even on one site. */
export const stackexchangeFindUsers = tool('stackexchange_find_users', {
  title: 'Find Stack Exchange Users',
  description:
    'Find up to 10 users whose display names contain the supplied text, ranked by reputation. Names can repeat or change. Compare profile links, then pass the chosen userId and the same site to stackexchange_get_user.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    name: z
      .string()
      .trim()
      .min(1)
      .describe('A nonblank display name or part of one, such as Jon Skeet.'),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Site to search by apiSiteParameter, domain, HTTP(S) URL or unique main site name. Blank or omitted defaults to stackoverflow.',
      ),
  }),
  output: z.object({
    candidates: z
      .array(
        z
          .object({
            userId: z.int().describe('Site-specific ID for stackexchange_get_user.'),
            name: z.string().describe('Current display name on this site.'),
            reputation: z.int().describe('Reputation on this site.'),
            link: z.string().describe('Profile URL for this candidate.'),
          })
          .describe('One possible match.'),
      )
      .describe('Matching users in descending reputation order.'),
  }),
  enrichment: {
    quotaRemaining: z.number().describe('Remaining daily API calls.'),
    quotaMax: z.number().describe('Daily API call limit.'),
    notice: z.string().optional().describe('Site resolution and guidance on the returned results.'),
  },
  enrichmentTrailer: {
    notice: { render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`) },
    quotaRemaining: { label: 'Quota Remaining' },
    quotaMax: { label: 'Quota Max' },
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
      when: 'Stack Exchange rejected a request parameter other than the site.',
      recovery: 'Correct the parameter named in the error message and retry with valid input.',
    },
    {
      reason: 'quota_exceeded',
      thrownBy: 'service',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The Stack Exchange API quota_remaining has reached 0.',
      retryable: false,
      recovery:
        'Quota resets at midnight UTC. Set STACKEXCHANGE_API_KEY to lift the limit to 10,000 per day.',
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
      when: 'The queue wait exceeds the remaining time budget.',
      recovery: 'Wait the retryAfter seconds shown before retrying the queued request.',
    },
    {
      reason: 'invalid_api_key',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ConfigurationError,
      when: 'Stack Exchange does not recognize the configured API key.',
      recovery: 'Ask the operator to correct STACKEXCHANGE_API_KEY in the server environment.',
    },
    {
      reason: 'upstream_unavailable',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Stack Exchange reported a temporary failure or returned malformed data.',
      recovery: 'Retry in a few minutes when Stack Exchange is available.',
    },
  ],
  async handler(input, ctx) {
    const { items, hasMore, siteNotice, quotaRemaining, quotaMax } =
      await getStackExchangeService().getPage<unknown>(
        {
          site: normalizeSite(input.site) ?? 'stackoverflow',
          path: '/users',
          page: undefined,
          pageSize: 10,
          params: { inname: input.name, sort: 'reputation', order: 'desc' },
        },
        ctx,
      );
    const parsed = users.safeParse(items);
    if (!parsed.success)
      throw serviceUnavailable(
        'Stack Exchange returned invalid user data.',
        { reason: 'upstream_unavailable' },
        { cause: parsed.error },
      );
    const candidates = parsed.data.map((row) => ({
      userId: row.user_id,
      name: decodeHtmlEntities(row.display_name),
      reputation: row.reputation,
      link: row.link,
    }));
    const notices = siteNotice ? [siteNotice] : [];
    if (hasMore) notices.push('More users match. Try a longer name to narrow the results.');
    else if (!candidates.length)
      notices.push(
        'No matching users returned. Display names vary by site and can change. Try another spelling or site.',
      );
    ctx.enrich({ quotaRemaining, quotaMax, ...(notices.length && { notice: notices.join(' ') }) });
    return { candidates };
  },
  format({ candidates }) {
    const lines = candidates.map(
      (row) =>
        `- ${markdownLink(row.name, row.link)} · user ID ${row.userId} · reputation ${row.reputation}`,
    );
    return [{ type: 'text', text: lines.join('\n') || 'No candidates.' }];
  },
});
