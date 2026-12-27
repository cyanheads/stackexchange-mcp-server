/**
 * @fileoverview Parse Stack Exchange revision events, including edits without a body.
 * @module services/stackexchange/post-revision
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { decodeHtmlEntities, normalizeHtml } from './html-normalizer.js';

const revision = z.object({
  post_id: z.int().positive(),
  post_type: z.string(),
  revision_type: z.string(),
  creation_date: z.int().min(0).max(8_640_000_000_000),
  revision_number: z.int().optional(),
  user: z
    .object({
      user_id: z.int().optional(),
      display_name: z.string().optional(),
      link: z.string().optional(),
    })
    .optional(),
  title: z.string().optional(),
  last_title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  last_tags: z.array(z.string()).optional(),
  is_rollback: z.boolean().optional(),
  comment: z.string().optional(),
  body: z.string().optional(),
  content_license: z.string().optional(),
});

/** Leave absent editor and content fields unknown, even on numbered edits. */
export function parsePostRevision(value: unknown, includeBodies: boolean, siteUrl: string) {
  const parsed = revision.safeParse(value);
  if (!parsed.success) {
    throw serviceUnavailable(
      'Stack Exchange returned an invalid revision record.',
      {
        reason: 'upstream_unavailable',
      },
      { cause: parsed.error },
    );
  }
  const row = parsed.data;
  return {
    postId: row.post_id,
    postType: row.post_type,
    revisionType: row.revision_type,
    creationDate: new Date(row.creation_date * 1000).toISOString(),
    ...(row.revision_number !== undefined && { revisionNumber: row.revision_number }),
    ...(row.user?.user_id !== undefined && { editorUserId: row.user.user_id }),
    ...(row.user?.display_name !== undefined && {
      editorName: decodeHtmlEntities(row.user.display_name),
    }),
    ...(row.user?.link !== undefined && { editorLink: row.user.link }),
    ...(row.title !== undefined && { title: decodeHtmlEntities(row.title) }),
    ...(row.last_title !== undefined && { previousTitle: decodeHtmlEntities(row.last_title) }),
    ...(row.tags !== undefined && { tags: row.tags }),
    ...(row.last_tags !== undefined && { previousTags: row.last_tags }),
    ...(row.is_rollback && { isRollback: true as const }),
    ...(row.comment !== undefined && { comment: normalizeHtml(row.comment, siteUrl) }),
    ...(includeBodies &&
      row.body !== undefined && { bodyMarkdown: normalizeHtml(row.body, siteUrl) }),
    ...(row.content_license !== undefined && { contentLicense: row.content_license }),
  };
}
