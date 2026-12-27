/**
 * @fileoverview Question statistics shared by search and tag FAQ rows.
 * @module mcp-server/tools/question-stats
 */
import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { appendClosureStats, closureFields } from './question-closure.js';

/** An upvoted answer can satisfy isAnswered without an accepted answer. */
export const questionRow = z.object({
  ...closureFields,
  contentLicense: z.string().optional().describe('License reported for this question.'),
  viewCount: z
    .number()
    .int()
    .optional()
    .describe('Question views when reported by Stack Exchange.'),
  acceptedAnswerId: z
    .number()
    .int()
    .optional()
    .describe('ID of the accepted answer when reported. Pass it to stackexchange_get_answers.'),
  questionId: z
    .number()
    .int()
    .describe('Question ID — pass to stackexchange_get_thread to fetch the full thread.'),
  title: z.string().describe('Question title.'),
  link: z.string().describe('Direct URL to the question.'),
  score: z.number().int().describe('Question score (upvotes minus downvotes).'),
  answerCount: z.number().int().describe('Total number of answers.'),
  isAnswered: z
    .boolean()
    .describe(
      'True when the question has an accepted answer or at least one positively-scored answer.',
    ),
  tags: z
    .array(z.string().describe('A tag applied to this question.'))
    .describe('Tags applied to this question.'),
  creationDate: z
    .string()
    .optional()
    .describe(
      'ISO 8601 timestamp of when the question was asked — use it to judge whether the advice is still current.',
    ),
  lastActivityDate: z
    .string()
    .optional()
    .describe(
      'ISO 8601 timestamp of the most recent activity on the question (edit, answer, or comment).',
    ),
});

/** Render sparse measurements only when present, including zero views. */
export function questionStats(q: z.infer<typeof questionRow>): string {
  const stats = [
    `**ID:** ${q.questionId}`,
    `**Score:** ${q.score}`,
    `**Answers:** ${q.answerCount}`,
    `**Answered:** ${q.isAnswered ? 'Yes' : 'No'}`,
  ];
  if (q.viewCount !== undefined) stats.push(`**Views:** ${q.viewCount}`);
  if (q.acceptedAnswerId !== undefined) stats.push(`**Accepted Answer ID:** ${q.acceptedAnswerId}`);
  if (q.creationDate) stats.push(`**Asked:** ${q.creationDate}`);
  if (q.lastActivityDate) stats.push(`**Active:** ${q.lastActivityDate}`);
  appendClosureStats(stats, q);
  if (q.contentLicense !== undefined)
    stats.push(`**License:** ${escapeMarkdownInline(q.contentLicense)}`);
  return stats.join(' | ');
}
