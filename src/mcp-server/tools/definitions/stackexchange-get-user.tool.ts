/**
 * @fileoverview Tool to fetch a Stack Exchange user profile by ID.
 * @module mcp-server/tools/definitions/stackexchange-get-user
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';

/**
 * Largest user ID Stack Exchange accepts. IDs are 32-bit signed integers —
 * anything above is rejected upstream as a `bad_parameter` naming `ids`, which
 * says nothing about which of this tool's inputs was wrong.
 */
const MAX_USER_ID = 2_147_483_647;

export const stackexchangeGetUser = tool('stackexchange_get_user', {
  title: 'Get Stack Exchange User Profile',
  description:
    'Fetch a Stack Exchange user profile by numeric user ID: reputation, badge counts, answer and question counts, ' +
    'account and last-access dates, and top tags by answer score. Useful for credibility context on an answer author — ' +
    'pass the authorUserId from any question or answer in stackexchange_get_thread output. ' +
    'Returns profile fields plus up to 10 top tags by answer score.',
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    userId: z
      .number()
      .int()
      .describe(
        'Numeric user ID (at most 2147483647) — use the authorUserId field from a question or answer in stackexchange_get_thread output.',
      ),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Stack Exchange site the user ID belongs to — the apiSiteParameter (e.g. "stackoverflow", "superuser") or the site\'s domain (e.g. "superuser.com"). User IDs are per-site, so pass the site of the thread the authorUserId came from. Blank or omitted defaults to "stackoverflow". A unique main site display name (e.g. "Ask Ubuntu") also works, ignoring case and whitespace differences. Call stackexchange_list_sites to discover valid values.',
      ),
  }),
  output: z.object({
    userId: z.number().int().describe('Numeric user ID on this Stack Exchange site.'),
    displayName: z.string().describe('Display name shown on the site.'),
    link: z.string().describe('Direct URL to the user profile.'),
    reputation: z.number().int().describe('User reputation score.'),
    badgeCounts: z
      .object({
        gold: z.number().int().optional().describe('Number of gold badges.'),
        silver: z.number().int().optional().describe('Number of silver badges.'),
        bronze: z.number().int().optional().describe('Number of bronze badges.'),
      })
      .optional()
      .describe('Badge counts when provided by the API.'),
    location: z.string().optional().describe('User-provided location string when available.'),
    websiteUrl: z.string().optional().describe('User-provided website URL when available.'),
    answerCount: z
      .number()
      .int()
      .optional()
      .describe('Total number of answers posted when provided by the API.'),
    questionCount: z
      .number()
      .int()
      .optional()
      .describe('Total number of questions posted when provided by the API.'),
    creationDate: z
      .string()
      .optional()
      .describe('ISO 8601 timestamp of when the account was created — the account age.'),
    lastAccessDate: z
      .string()
      .optional()
      .describe(
        'ISO 8601 timestamp of the last time the user accessed the site — a stale value means the author is unlikely to respond.',
      ),
    topTags: z
      .array(
        z
          .object({
            tagName: z.string().describe('Tag name.'),
            answerCount: z.number().int().optional().describe('Number of answers in this tag.'),
            answerScore: z.number().int().optional().describe('Total answer score in this tag.'),
          })
          .describe('A tag the user has answered in, with answer count and score.'),
      )
      .describe(
        'Top tags by answer score (up to 10). Empty when Stack Exchange returns no answer tags.',
      ),
  }),
  enrichment: {
    site: z
      .string()
      .optional()
      .describe('Effective apiSiteParameter when a display name was resolved.'),
    notice: z.string().optional().describe('Display name and the site selected for it.'),
    quotaRemaining: z.number().describe('Remaining API quota calls for the current day.'),
    quotaMax: z
      .number()
      .describe('Maximum API quota calls per day (300 keyless, ~10,000 with API key).'),
  },
  enrichmentTrailer: {
    site: { label: 'Site' },
    notice: { render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`) },
    quotaRemaining: { label: 'Quota Remaining' },
    quotaMax: { label: 'Quota Max' },
  },

  errors: [
    {
      reason: 'user_not_found',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The user lookup returns an empty result set — SE returns HTTP 200 with no items for unknown user IDs rather than 404.',
      recovery:
        'Verify the user ID or look up a valid ID from an answer via stackexchange_get_thread.',
    },
    {
      reason: 'invalid_user_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'userId is above 2147483647 — Stack Exchange user IDs are 32-bit signed integers.',
      recovery:
        'Pass a user ID no greater than 2147483647, such as an authorUserId from stackexchange_get_thread output.',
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
        'Correct the parameter named in the error message, then retry with a userId taken from a thread author field.',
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
    // Bounded here rather than on the schema: a schema rejection never reaches
    // the errors[] contract, so it would arrive as a generic InvalidParams with
    // no reason and no recovery hint.
    if (input.userId > MAX_USER_ID) {
      throw ctx.fail(
        'invalid_user_id',
        `userId ${input.userId} is out of range — Stack Exchange user IDs are 32-bit integers (max ${MAX_USER_ID}).`,
      );
    }

    const site = input.site.trim() || 'stackoverflow';
    const svc = getStackExchangeService();
    const { user, quotaRemaining, quotaMax, siteUsed, siteNotice } = await svc.getUser(
      { userId: input.userId, site },
      ctx,
    );

    ctx.enrich({
      quotaRemaining,
      quotaMax,
      ...(siteNotice && { site: siteUsed, notice: siteNotice }),
    });

    ctx.log.info('Fetched SE user', {
      userId: user.userId,
      displayName: user.displayName,
      site: siteUsed,
    });

    return user;
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(`## ${escapeMarkdownInline(result.displayName)}`);
    lines.push(`**User ID:** ${result.userId}`);
    lines.push(`**Reputation:** ${result.reputation.toLocaleString()}`);
    lines.push(`**Profile:** ${markdownLink(result.link, result.link)}`);

    if (result.badgeCounts) {
      const badges: string[] = [];
      if (result.badgeCounts.gold != null) badges.push(`🥇 ${result.badgeCounts.gold}`);
      if (result.badgeCounts.silver != null) badges.push(`🥈 ${result.badgeCounts.silver}`);
      if (result.badgeCounts.bronze != null) badges.push(`🥉 ${result.badgeCounts.bronze}`);
      if (badges.length > 0) lines.push(`**Badges:** ${badges.join('  ')}`);
    }

    if (result.location) lines.push(`**Location:** ${escapeMarkdownInline(result.location)}`);
    if (result.websiteUrl)
      lines.push(`**Website:** ${markdownLink(result.websiteUrl, result.websiteUrl)}`);
    if (result.creationDate) lines.push(`**Member since:** ${result.creationDate}`);
    if (result.lastAccessDate) lines.push(`**Last seen:** ${result.lastAccessDate}`);

    if (result.answerCount != null || result.questionCount != null) {
      const parts: string[] = [];
      if (result.answerCount != null) parts.push(`${result.answerCount} answers`);
      if (result.questionCount != null) parts.push(`${result.questionCount} questions`);
      lines.push(`**Posts:** ${parts.join(' · ')}`);
    }

    if (result.topTags.length > 0) {
      lines.push('\n### Top Tags');
      for (const t of result.topTags) {
        const parts: string[] = [escapeMarkdownInline(t.tagName)];
        if (t.answerScore != null) parts.push(`score: ${t.answerScore}`);
        if (t.answerCount != null) parts.push(`${t.answerCount} answers`);
        lines.push(`- ${parts.join(' · ')}`);
      }
    } else {
      lines.push('\n*No top tags by answer score.*');
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
