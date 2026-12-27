/**
 * @fileoverview Stack Exchange question closure fields shared by search, tag FAQs and threads.
 * @module mcp-server/tools/question-closure
 */
import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';

/** Optional on open questions and when Stack Exchange omits the value. */
export const closureFields = {
  migratedTo: z
    .object({
      site: z.string().describe('Destination apiSiteParameter.'),
      questionId: z.int().describe('Question ID on the destination site.'),
      link: z.string().describe('Question link on the destination site.'),
      date: z.string().describe('ISO 8601 migration time.'),
    })
    .optional()
    .describe('Where the question was moved. Use its link with stackexchange_get_thread.'),
  closedReason: z
    .string()
    .optional()
    .describe('Reason Stack Exchange gives for closing the question.'),
  closedDate: z.string().optional().describe('ISO 8601 timestamp when the question was closed.'),
};

/** Append reported closure details to the question's existing Markdown statistics. */
export function appendClosureStats(
  stats: string[],
  question: { [K in keyof typeof closureFields]?: z.infer<(typeof closureFields)[K]> },
): void {
  if (question.closedReason !== undefined)
    stats.push(`**Closed:** ${escapeMarkdownInline(question.closedReason)}`);
  if (question.closedDate !== undefined) stats.push(`**Closed on:** ${question.closedDate}`);
  if (question.migratedTo) {
    const { site, questionId, link, date } = question.migratedTo;
    stats.push(`**Moved to:** ${markdownLink(`${site} #${questionId}`, link)} on ${date}`);
  }
}
