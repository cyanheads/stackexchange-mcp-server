/**
 * @fileoverview Fetch answer bodies from one site in first-seen order.
 * @module mcp-server/tools/definitions/stackexchange-get-answers
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { parseAnswers } from '@/services/stackexchange/answer-row.js';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { answerSummary, formatAnswerSummary } from '../answer-summary.js';
import { POST_ATTRIBUTION } from '../attribution.js';
import { postBatch } from '../revision-target.js';

const batchSize = 100;

/** Read one answer batch without fetching parent threads. */
export const stackexchangeGetAnswers = tool('stackexchange_get_answers', {
  title: 'Get Stack Exchange Answers',
  description:
    'Read the first 100 distinct answers on one site in input order, including bodies, authors and question titles. Pass acceptedAnswerId values from search or FAQ results. Use stackexchange_get_thread for question IDs and surrounding discussion.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    answerIdsOrUrls: z
      .array(
        z
          .union([
            z.int().describe('Numeric answer ID.'),
            z.string().describe('Decimal answer ID or answer link.'),
          ])
          .describe('One answer reference.'),
      )
      .min(1)
      .describe(
        'Answer IDs (1–2147483647), /a/{id} share links or full answer permalinks from one domain. Extra distinct IDs are deferred.',
      ),
    site: z
      .string()
      .optional()
      .describe(
        'Site for bare IDs, as apiSiteParameter, domain, HTTP(S) URL or unique main site name. Defaults to the answer URL host or stackoverflow. When mixing IDs and URLs, omit site or use the same domain or canonical parameter.',
      ),
  }),
  output: z.object({
    answers: z
      .array(
        answerSummary
          .extend({
            authorName: z.string().optional().describe('Author display name when provided.'),
            authorUserId: z
              .int()
              .optional()
              .describe('Site user ID for stackexchange_get_user when available.'),
            authorReputation: z.int().optional().describe('Author reputation when available.'),
            lastActivityDate: z.string().describe('ISO 8601 UTC time of the last activity.'),
            contentLicense: z.string().optional().describe('License reported for this answer.'),
            bodyMarkdown: z.string().describe('Answer body normalized to Markdown.'),
          })
          .describe('An answer with its parent question and author details.'),
      )
      .describe('Available answers in first-seen order.'),
    notFoundIds: z
      .array(z.int().describe('Unreturned ID.'))
      .describe('Requested IDs absent from a complete response. Some may identify questions.'),
    deferredIds: z
      .array(z.int().describe('Deferred ID.'))
      .describe('Distinct IDs beyond the first 100, in input order.'),
    attribution: z.string().describe('Source and license guidance.'),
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
      reason: 'invalid_answer',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A reference is malformed or identifies only a question.',
      recovery:
        'Use answer IDs from 1 to 2147483647 or answer links. For questions use stackexchange_get_thread.',
    },
    {
      reason: 'mixed_sites',
      code: JsonRpcErrorCode.ValidationError,
      when: 'URLs use different domains or conflict with the site for bare IDs.',
      recovery: 'Use one domain per call. For aliases, use bare answer IDs with one explicit site.',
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
    const targets = postBatch(input.answerIdsOrUrls, 'answer', input.site);
    if (targets.error === 'invalid') throw ctx.fail('invalid_answer', targets.message);
    if (targets.error === 'mixed_sites') throw ctx.fail('mixed_sites', targets.message);
    const distinct = [...targets.ids];
    const requested = distinct.slice(0, batchSize);
    const deferredIds = distinct.slice(batchSize);
    const response = await getStackExchangeService().getPage<unknown>(
      {
        path: `/answers/${requested.join(';')}`,
        ...targets.selection,
        page: undefined,
        pageSize: batchSize,
        // withbody plus answer.title and answer.link
        filter: '!)cN)B)B5rJi5kvLl5pKw5R)4jh321X0b-uuOvUsIZblzq',
      },
      ctx,
    );
    const { siteUsed, siteNotice, quotaRemaining, quotaMax } = response;
    const notices = targets.notices(siteUsed, siteNotice);
    const byId = new Map(parseAnswers(response.items).map((row) => [row.answerId, row]));
    const answers = [];
    const absent: number[] = [];
    for (const id of requested) {
      const row = byId.get(id);
      if (row) answers.push(row);
      else absent.push(id);
    }
    const notFoundIds = response.hasMore === false ? absent : [];
    if (notFoundIds.length)
      notices.push('Check the site and IDs. For question IDs use stackexchange_get_thread.');
    else if (absent.length)
      notices.push(
        `Stack Exchange returned an incomplete page. Retry these unconfirmed IDs separately: ${absent.join(', ')}.`,
      );
    if (deferredIds.length)
      notices.push(`Request deferredIds in another call with site "${siteUsed}".`);
    ctx.enrich({ quotaRemaining, quotaMax, ...(notices.length && { notice: notices.join(' ') }) });
    return { answers, notFoundIds, deferredIds, attribution: POST_ATTRIBUTION };
  },
  format(result) {
    const lines: string[] = [];
    for (const row of result.answers) {
      lines.push(`### ${formatAnswerSummary(row)}`);
      if (row.authorName !== undefined)
        lines.push(`Author: ${escapeMarkdownInline(row.authorName)}`);
      if (row.authorUserId !== undefined) lines.push(`Author ID: ${row.authorUserId}`);
      if (row.authorReputation !== undefined) lines.push(`Reputation: ${row.authorReputation}`);
      lines.push(`Last activity: ${row.lastActivityDate}`);
      if (row.contentLicense !== undefined)
        lines.push(`License: ${escapeMarkdownInline(row.contentLicense)}`);
      lines.push(row.bodyMarkdown);
    }
    if (result.notFoundIds.length)
      lines.push(`Answers not found: ${result.notFoundIds.join(', ')}`);
    if (result.deferredIds.length) lines.push(`Deferred IDs: ${result.deferredIds.join(', ')}`);
    lines.push(result.attribution);
    return [{ type: 'text', text: lines.join('\n\n') }];
  },
});
