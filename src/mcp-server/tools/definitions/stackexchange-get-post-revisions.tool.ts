/**
 * @fileoverview Read a page of revisions across Stack Exchange questions and answers.
 * @module mcp-server/tools/definitions/stackexchange-get-post-revisions
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { siteOrigin } from '@/services/stackexchange/html-normalizer.js';
import { parsePostRevision } from '@/services/stackexchange/post-revision.js';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { clampPageSize } from '../page-size.js';
import { postBatch } from '../revision-target.js';

const link = z.string().describe('Numeric post ID or Stack Exchange URL.');
const id = z.int().positive().describe('Numeric question or answer ID.');
const batch = z
  .array(z.union([link, id]).describe('Post ID or URL.'))
  .min(1)
  .max(100)
  .describe('Posts from one site.');

/** Read one combined page, retaining the API's order even when event timestamps tie. */
export const stackexchangeGetPostRevisions = tool('stackexchange_get_post_revisions', {
  title: 'Get Stack Exchange Post Revisions',
  description:
    'Trace edits and vote events for questions and answers on one Stack Exchange site, newest first. Use post IDs from stackexchange_get_thread or paste post links. To compare versions, set includeBodies and follow earlier body-bearing rows for the same postId across pages.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    postIdOrUrl: z
      .union([link, id, batch])
      .describe(
        'One post ID or URL, or a list of 1–100. Accepts /q/, /a/, /questions/ and /posts/{id}/revisions links. Use a single domain per batch.',
      ),
    site: z
      .string()
      .optional()
      .describe(
        'Site for bare IDs, as an apiSiteParameter, domain, HTTP(S) site URL or unique main site name. Defaults to the URL host or stackoverflow. When mixing IDs and URLs, omit site or use the same domain or canonical parameter.',
      ),
    includeBodies: z
      .boolean()
      .default(false)
      .describe(
        'Include Markdown when a revision carries a body. Title edits and vote events can lack one.',
      ),
    page: z
      .int()
      .positive()
      .default(1)
      .describe('1-based page in the combined history. Pages above 25 require an API key.'),
    pageSize: z
      .int()
      .min(1)
      .default(10)
      .describe(
        'Revisions per page across all posts (default 10). Values above 100 are reduced to 100 with a notice.',
      ),
  }),
  output: z.object({
    site: z.string().describe('Effective Stack Exchange site.'),
    page: z.int().describe('Page returned, starting at 1.'),
    pageSize: z.int().describe('Applied revisions per page.'),
    hasMore: z.boolean().describe('Whether another page is available.'),
    revisions: z
      .array(
        z
          .object({
            postId: z.int().describe('Question or answer ID for this event.'),
            postType: z.string().describe('Post type, such as question or answer.'),
            revisionType: z.string().describe('Event type, such as single_user or vote_based.'),
            creationDate: z.string().describe('ISO 8601 UTC timestamp of this event.'),
            revisionNumber: z
              .int()
              .optional()
              .describe('Revision number on this post when assigned.'),
            editorUserId: z.int().optional().describe('Site user ID of the editor or event actor.'),
            editorName: z
              .string()
              .optional()
              .describe('Display name of the editor or event actor.'),
            editorLink: z.string().optional().describe('Profile URL of the editor or event actor.'),
            comment: z
              .string()
              .optional()
              .describe('Edit summary or event description in Markdown.'),
            title: z.string().optional().describe('Question title supplied with this revision.'),
            previousTitle: z
              .string()
              .optional()
              .describe('Question title before the edit, when reported.'),
            tags: z
              .array(z.string().describe('Tag name.'))
              .optional()
              .describe('Question tags supplied with this revision, in API order.'),
            previousTags: z
              .array(z.string().describe('Tag name.'))
              .optional()
              .describe('Question tags before the edit, when reported.'),
            isRollback: z
              .literal(true)
              .optional()
              .describe('Present only when Stack Exchange identifies a rollback.'),
            bodyMarkdown: z
              .string()
              .optional()
              .describe(
                'Body at this revision normalized from HTML, when requested and available.',
              ),
            contentLicense: z
              .string()
              .optional()
              .describe('Content license reported for this revision.'),
          })
          .describe('An edit or vote event.'),
      )
      .describe('Revision events across all requested posts in upstream order, newest first.'),
    attribution: z.string().describe('Source and license attribution guidance.'),
  }),
  enrichment: {
    quotaRemaining: z.number().describe('Remaining daily API calls.'),
    quotaMax: z.number().describe('Daily API call limit.'),
    notice: z
      .string()
      .optional()
      .describe('Site resolution, posts absent from this page and pagination guidance.'),
  },
  enrichmentTrailer: {
    notice: { render: (value) => (value === undefined ? '' : `> ${escapeMarkdownInline(value)}`) },
    quotaRemaining: { label: 'Quota Remaining' },
    quotaMax: { label: 'Quota Max' },
  },
  errors: [
    {
      reason: 'invalid_post',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A reference has no valid question or answer ID.',
      recovery:
        'Use a positive post ID up to 2147483647 or a Stack Exchange question or answer URL.',
    },
    {
      reason: 'mixed_sites',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The batch mixes URL hosts or assigns bare IDs to a different site.',
      recovery: 'Use one domain per call. For aliases, use bare post IDs with one explicit site.',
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
      when: 'Stack Exchange rejected a request parameter other than the site.',
      recovery: 'Correct the parameter named in the error message and retry with valid post IDs.',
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
      when: 'Stack Exchange does not recognize the configured API key.',
      recovery: 'Ask the operator to correct STACKEXCHANGE_API_KEY in the server environment.',
    },
    {
      reason: 'upstream_unavailable',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Stack Exchange reported a temporary failure or returned malformed revision data.',
      recovery: 'Retry in a few minutes when Stack Exchange is available.',
    },
  ],
  async handler(input, ctx) {
    const { page, includeBodies } = input;
    const { size: pageSize, notice: sizeNotice } = clampPageSize(input.pageSize, 100);
    const refs = Array.isArray(input.postIdOrUrl) ? input.postIdOrUrl : [input.postIdOrUrl];
    const targets = postBatch(refs, 'post', input.site);
    if (targets.error === 'invalid') throw ctx.fail('invalid_post', targets.message);
    if (targets.error === 'mixed_sites') throw ctx.fail('mixed_sites', targets.message);
    const { ids } = targets;
    const response = await getStackExchangeService().getPage<unknown>(
      {
        path: `/posts/${[...ids].join(';')}/revisions`,
        ...targets.selection,
        page,
        pageSize,
        ...(includeBodies && { filter: 'withbody' }),
      },
      ctx,
    );
    const { siteUsed: site, siteNotice, hasMore, quotaRemaining, quotaMax } = response;
    const siteUrl = siteOrigin(site);
    const revisions = response.items.map((row) => parsePostRevision(row, includeBodies, siteUrl));
    const notices = targets.notices(site, siteNotice);
    if (sizeNotice) notices.unshift(sizeNotice);
    const absent = ids.difference(new Set(revisions.map((row) => row.postId)));
    if (!revisions.length && page > 1) {
      notices.push(`No revisions on page ${page}. Try a lower page.`);
    }
    if (absent.size) {
      notices.push(
        !hasMore && page === 1
          ? `No revisions returned for post IDs ${[...absent].join(', ')}. Verify the IDs and site.`
          : `Post IDs absent from this page: ${[...absent].join(', ')}. Check other pages for their history.`,
      );
    }
    if (hasMore)
      notices.push(`Request page ${page + 1} with the same posts and pageSize to continue.`);
    ctx.enrich({ quotaRemaining, quotaMax, ...(notices.length && { notice: notices.join(' ') }) });
    return {
      site,
      page,
      pageSize,
      hasMore,
      revisions,
      attribution:
        'Stack Exchange Network — credit contributors and follow the license on each revision.',
    };
  },
  format: (result) => {
    const lines = [
      `## Revisions on ${escapeMarkdownInline(result.site)} · page ${result.page} · page size ${result.pageSize} · hasMore: ${result.hasMore}`,
    ];
    for (const row of result.revisions) {
      lines.push(
        `### ${escapeMarkdownInline(row.postType)} ${row.postId} · ${escapeMarkdownInline(row.revisionType)}${row.revisionNumber !== undefined ? ` · revision ${row.revisionNumber}` : ''} · ${row.creationDate}`,
      );
      if (row.editorLink !== undefined)
        lines.push(`Editor: ${markdownLink(row.editorName ?? row.editorLink, row.editorLink)}`);
      else if (row.editorName !== undefined)
        lines.push(`Editor: ${escapeMarkdownInline(row.editorName)}`);
      if (row.editorUserId !== undefined) lines.push(`Editor ID: ${row.editorUserId}`);
      if (row.contentLicense !== undefined)
        lines.push(`License: ${escapeMarkdownInline(row.contentLicense)}`);
      if (row.isRollback) lines.push(`Rollback: ${row.isRollback}`);
      if (row.previousTitle !== undefined)
        lines.push(`Previous title: ${escapeMarkdownInline(row.previousTitle)}`);
      if (row.title !== undefined) lines.push(`Title: ${escapeMarkdownInline(row.title)}`);
      if (row.previousTags !== undefined)
        lines.push(
          `Previous tags: ${row.previousTags.map(escapeMarkdownInline).join(', ') || '[]'}`,
        );
      if (row.tags !== undefined)
        lines.push(`Tags: ${row.tags.map(escapeMarkdownInline).join(', ') || '[]'}`);
      if (row.comment !== undefined) lines.push(row.comment);
      if (row.bodyMarkdown !== undefined) lines.push(row.bodyMarkdown);
    }
    lines.push(result.attribution);
    return [{ type: 'text', text: lines.join('\n\n') }];
  },
});
