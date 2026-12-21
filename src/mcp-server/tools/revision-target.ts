/**
 * @fileoverview Resolve a single numeric post ID, permalink or Share URL.
 * @module mcp-server/tools/revision-target
 */
import { parseQuestionIdOrUrl } from './post-reference.js';

// Unlike a thread lookup, a malformed answer suffix must never select the question instead.
const POST_PATH =
  /^\/(?:questions\/(\d+)(?:\/[^/]+(?:\/(\d+))?)?|[qa]\/(\d+)(?:\/\d+)?|posts\/(\d+)\/revisions)\/?$/;
const ANSWER_FRAGMENT = /^#(?:answer-)?(\d+)$/;

function validId(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
}

/** A long answer path wins over its fragment. Share links may also end in a sharer's ID. */
export function revisionTarget(input: string | number): { id: number; host?: string } | null {
  const text = String(input).trim();
  if (/^\d+$/.test(text)) return validId(Number(text)) ? { id: Number(text) } : null;
  if (/[\s\\]/.test(text)) return null;
  const relative = text.startsWith('/') && !text.startsWith('//');
  const url = relative
    ? URL.parse(text, 'https://relative.invalid')
    : URL.parse(text.includes('://') ? text : `https://${text.replace(/^\/\//, '')}`);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    return null;
  const match = POST_PATH.exec(url.pathname);
  if (!match || !validId(Number(match[1] ?? match[3] ?? match[4]))) return null;
  const path = match[4] ? `/q/${match[4]}` : url.pathname;
  const ref = parseQuestionIdOrUrl(relative ? path : `https://${url.hostname}${path}`);
  if (!ref || (!relative && !ref.host)) return null;
  if (match[2] && ref.answerId !== Number(match[2])) return null;
  const fragment = match[1] && ANSWER_FRAGMENT.exec(url.hash)?.[1];
  const id = ref.answerId ?? (fragment ? Number(fragment) : ref.questionId);
  return id !== undefined && validId(id) ? { id, ...(ref.host && { host: ref.host }) } : null;
}
