/**
 * @fileoverview Tool to search questions across a Stack Exchange site.
 * @module mcp-server/tools/definitions/stackexchange-search-questions
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { getStackExchangeService } from '@/services/stackexchange/stackexchange-service.js';
import { POST_ATTRIBUTION } from '../attribution.js';
import { clampPageSize } from '../page-size.js';
import { questionRow, questionStats } from '../question-stats.js';
import { normalizeSite } from '../site-input.js';

/** Stack Overflow's documented search forms. The API accepts free text, so only advise. */
function suspectOperator(term: string): boolean {
  const colon = term.indexOf(':');
  if (colon < 0) return false;
  const key = term.slice(0, colon).toLowerCase();
  const value = term.slice(colon + 1).toLowerCase();
  switch (key) {
    case 'is':
    case 'isanswered':
      return true;
    case 'closed':
    case 'hasaccepted':
      return !/^(?:yes|no|true|false|1|0)$/.test(value);
    case 'user':
      return !/^(?:me|mine|-?\d+)$/.test(value);
    case 'created':
    case 'lastactive':
    case 'views':
    case 'answers':
    case 'score': {
      if (!value || value === '..') return true;
      const range = value.split('..', 3);
      if (range.length > 2) return true;
      const date = key === 'created' || key === 'lastactive';
      return range.some((part) => {
        if (!part) return false;
        if (date)
          return !/^(?:\d+[ymd]|\d{4}(?:-(?:0?[1-9]|1[012])(?:-(?:0?[1-9]|[12]\d|3[01]))?)?)$/.test(
            part,
          );
        return !/^[+-]?\d+(?:-[+-]?\d+)?$/.test(part);
      });
    }
    default:
      return false;
  }
}

function operatorNotice(query: string) {
  let quoted = false;
  const terms = new Set<string>();
  for (const [term] of query.matchAll(/\S+/gu)) {
    if (term.includes('"')) {
      for (const char of term) if (char === '"') quoted = !quoted;
    } else if (!quoted && suspectOperator(term)) terms.add(term);
  }
  return terms.size
    ? `Stack Exchange may ignore these terms: ${[...terms].join(', ')}.`
    : undefined;
}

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
        'Search questions using text or try Stack Exchange operators such as "exact phrase", [tag], -[tag], answers:0 (zero answers), hasaccepted:no, closed:no, score:20 or views:1000 (minimum), user:ID, created:3m.. or created:2024-01-01..2024-02-01. Matching is undocumented and some terms may be ignored. Use an empty string to browse with filters. Otherwise include a letter or number.',
      ),
    site: z
      .string()
      .default('stackoverflow')
      .describe(
        'Stack Exchange site to search — the apiSiteParameter (e.g. "stackoverflow", "superuser", "serverfault"), HTTP(S) site URL or domain (e.g. "serverfault.com"). Blank or omitted defaults to "stackoverflow". A unique main site display name (e.g. "Ask Ubuntu") also works, ignoring case and whitespace differences. Call stackexchange_list_sites to discover valid values.',
      ),
    tags: z
      .array(z.string().describe('A single tag to filter by (e.g. "python", "async").'))
      .optional()
      .describe(
        'One tag per entry. Results must match all supplied tags. Surrounding whitespace is trimmed and blank entries are ignored.',
      ),
    acceptedOnly: z
      .boolean()
      .optional()
      .describe('When true, return only questions that have an accepted answer.'),
    unansweredOnly: z
      .boolean()
      .default(false)
      .describe(
        'List questions Stack Exchange considers unanswered, including some with answers. Requires a blank query and no acceptedOnly filter. Relevance falls back to activity.',
      ),
    minScore: z
      .number()
      .int()
      .optional()
      .describe(
        'Minimum question score — excludes questions with lower scores. Setting minScore orders results by score (votes), which may differ from the requested sort. Try score:N in query for a minimum without changing sort.',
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
      .default(10)
      .describe(
        'Results per page (default 10). Values above 100 are reduced to 100 with a notice.',
      ),
    page: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe(
        'Page of results to return, 1-based (default 1). Page 2 with pageSize 10 returns results 11–20. ' +
          'One request per page (300/day without a key), plus display name resolution and tag checks on empty first pages. ' +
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
      .describe('Contributor credit and guidance on licensing individual posts.'),
  }),
  enrichment: {
    totalMatches: z
      .int()
      .nonnegative()
      .optional()
      .describe('Matching questions reported by Stack Exchange across pages, when supplied.'),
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
    notice: z.string().optional().describe('Site, page size, paging or empty-result guidance.'),
    appliedSort: z
      .enum(['relevance', 'votes', 'activity', 'newest'])
      .describe('Sort Stack Exchange applied to these results.'),
    sortOverrideReason: z
      .string()
      .optional()
      .describe('Present only when appliedSort differs from the requested sort; says why.'),
  },
  enrichmentTrailer: {
    totalMatches: { label: 'Total matches' },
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
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A nonblank query contains no letters or numbers.',
      recovery: 'Describe the symbols in words or pass an empty query and filter by tag.',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'unansweredOnly is combined with search text or acceptedOnly.',
      recovery: 'Use a blank query and omit acceptedOnly, or disable unansweredOnly.',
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
        'Correct the parameter named in the error message — tags must be exact tag names and pageSize must be a positive integer.',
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
    const { size: pageSize, notice: sizeNotice } = clampPageSize(input.pageSize, 100);
    const query = input.query.trim();
    if (input.unansweredOnly && (query || input.acceptedOnly))
      throw ctx.fail(
        'conflicting_filters',
        'unansweredOnly requires a blank query and cannot be combined with acceptedOnly.',
      );
    if (query && !/[\p{L}\p{N}]/u.test(query))
      throw ctx.fail('invalid_query', 'Stack Exchange cannot search for symbols alone.');
    const tags = input.tags?.map((tag) => tag.trim()).filter(Boolean);
    const {
      questions,
      totalMatches,
      tagNotice,
      quotaRemaining,
      quotaMax,
      hasMore,
      appliedSort,
      siteUsed: site,
      siteNotice,
    } = await svc.searchQuestions(
      {
        query,
        ...(input.unansweredOnly && { unansweredOnly: true }),
        site: normalizeSite(input.site) ?? 'stackoverflow',
        ...(tags?.length ? { tags } : {}),
        ...(input.acceptedOnly !== undefined ? { acceptedOnly: input.acceptedOnly } : {}),
        ...(input.minScore !== undefined ? { minScore: input.minScore } : {}),
        sort: input.sort,
        pageSize,
        page: input.page,
      },
      ctx,
    );

    ctx.enrich({
      ...(totalMatches !== undefined && { totalMatches }),
      ...(siteNotice && { site }),
      quotaRemaining,
      quotaMax,
      appliedSort,
      ...(appliedSort !== input.sort
        ? {
            sortOverrideReason:
              appliedSort === 'activity'
                ? 'Unanswered questions have no relevance order, so results are ordered by activity.'
                : `minScore filters on score, which Stack Exchange applies only under the votes sort, so results are ordered by votes instead of "${input.sort}".`,
          }
        : {}),
    });

    const browseNotice = [
      sizeNotice,
      tagNotice,
      operatorNotice(query),
      siteNotice,
      !query && !tags?.length ? 'No query or tag filter was applied.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    // Truncation and the browse notice share the same enrichment field.
    if (hasMore) {
      const guidance = `${browseNotice ? `${browseNotice} ` : ''}Showing page ${input.page}${totalMatches === undefined ? '' : ` (${totalMatches} total matches)`}; Stack Exchange has more results. Request page ${input.page + 1} with the same query and pageSize to continue — one API quota unit per page${siteNotice ? ` with site "${site}"` : ''}.`;
      if (questions.length >= pageSize)
        ctx.enrich.truncated({ shown: questions.length, cap: pageSize, guidance });
      else ctx.enrich.notice(guidance);
    } else if (questions.length === 0 && !tagNotice) {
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
      attribution: POST_ATTRIBUTION,
    };
  },

  format: (result) => {
    const lines = [
      result.questions.length
        ? `**Page ${result.page}**\n`
        : `No questions found (page ${result.page}).\n`,
    ];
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
