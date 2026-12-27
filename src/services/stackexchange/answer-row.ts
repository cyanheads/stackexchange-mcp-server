/**
 * @fileoverview Parse the Stack Exchange answer fields shared by user rankings and batch lookups.
 * @module services/stackexchange/answer-row
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { decodeHtmlEntities, normalizeHtml } from './html-normalizer.js';

const timestamp = z.int().min(0).max(8_640_000_000_000);
const summary = z.object({
  answer_id: z.int().positive(),
  question_id: z.int().positive(),
  title: z.string(),
  link: z.string(),
  score: z.int(),
  is_accepted: z.boolean(),
  creation_date: timestamp,
  last_edit_date: timestamp.optional(),
});
const tagged = summary.extend({ tags: z.array(z.string()).optional() });
const full = summary.extend({
  body: z.string(),
  last_activity_date: timestamp,
  content_license: z.string().optional(),
  owner: z
    .object({
      display_name: z.string().optional(),
      user_id: z.int().optional(),
      reputation: z.int().optional(),
    })
    .optional(),
});

function answerSummary(row: z.infer<typeof summary>) {
  return {
    answerId: row.answer_id,
    questionId: row.question_id,
    questionTitle: decodeHtmlEntities(row.title),
    link: row.link,
    score: row.score,
    isAccepted: row.is_accepted,
    creationDate: new Date(row.creation_date * 1000).toISOString(),
    ...(row.last_edit_date !== undefined && {
      lastEditDate: new Date(row.last_edit_date * 1000).toISOString(),
    }),
  };
}

function parseRows<T>(schema: z.ZodType<T>, items: unknown) {
  const parsed = z.array(schema).safeParse(items);
  if (!parsed.success) {
    throw serviceUnavailable(
      'Stack Exchange returned invalid answer data.',
      {
        reason: 'upstream_unavailable',
      },
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

/** Tags can be absent even when the answer summary is otherwise complete. */
export function parseTaggedAnswers(items: unknown) {
  return parseRows(tagged, items);
}

/** Never pass through unrelated answers on a tag the API silently ignored. */
export function selectTaggedAnswers(
  rows: z.infer<typeof tagged>[],
  tag: string,
  canonicalTag?: string,
) {
  return {
    matches: rows.filter((row) => row.tags?.includes(canonicalTag ?? tag)).map(answerSummary),
    unknownCount: rows.filter((row) => !row.tags?.length).length,
    ...(canonicalTag && canonicalTag !== tag && { canonicalTag }),
  };
}

/** Owner fields are independent. Deleted profiles can still have attribution text. */
export function parseAnswers(items: unknown) {
  return parseRows(full, items).map((row) => ({
    ...answerSummary(row),
    lastActivityDate: new Date(row.last_activity_date * 1000).toISOString(),
    bodyMarkdown: normalizeHtml(row.body, row.link),
    ...(row.content_license !== undefined && { contentLicense: row.content_license }),
    ...(row.owner?.display_name !== undefined && {
      authorName: decodeHtmlEntities(row.owner.display_name),
    }),
    ...(row.owner?.user_id !== undefined && { authorUserId: row.owner.user_id }),
    ...(row.owner?.reputation !== undefined && { authorReputation: row.owner.reputation }),
  }));
}
