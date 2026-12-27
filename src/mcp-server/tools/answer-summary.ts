/**
 * @fileoverview Shared answer summary for batch lookups and user rankings.
 * @module mcp-server/tools/answer-summary
 */
import { z } from '@cyanheads/mcp-ts-core';
import { markdownLink } from '@cyanheads/mcp-ts-core/utils';

/** An answer and the question it belongs to, without a body. */
export const answerSummary = z.object({
  answerId: z.int().describe('Site answer ID for stackexchange_get_answers.'),
  questionId: z.int().describe('Parent question ID.'),
  questionTitle: z.string().describe('Parent question title.'),
  link: z.string().describe('Answer permalink for stackexchange_get_thread.'),
  score: z.int().describe('Net votes on the answer.'),
  isAccepted: z.boolean().describe('Whether the asker accepted this answer.'),
  creationDate: z.string().describe('ISO 8601 UTC posting time.'),
  lastEditDate: z.string().optional().describe('ISO 8601 UTC edit time, when available.'),
});

/** Keep both IDs visible even for shortened answer links. */
export function formatAnswerSummary(row: z.infer<typeof answerSummary>) {
  return `${markdownLink(row.questionTitle, row.link)} · question ${row.questionId} · answer ${row.answerId} · score ${row.score} · accepted: ${row.isAccepted} · posted ${row.creationDate}${row.lastEditDate ? ` · edited ${row.lastEditDate}` : ''}`;
}
