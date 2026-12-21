/**
 * @fileoverview Resolve Stack Exchange post links for thread and revision lookups.
 * @module mcp-server/tools/post-reference
 */
import type { ThreadTarget } from '@/services/stackexchange/stackexchange-service.js';

/** The first `/questions/{id}` anywhere in the input. */
const QUESTION_REF = /\/questions\/(\d+)/;
const SHARE_REF = /\/([qa])\/(\d+)(?=$|[/#?\s<>)\]"'`])/;
const LONG_ANSWER_REF = /^\/[^/\s?#<>()[\]"'`]+\/(\d+)(?=$|[/#?\s<>)\]"'`])/;

/**
 * The authority directly in front of that reference — after `//`, or, when no
 * scheme was written, after the start of the text, whitespace, `<`, `(`, `[` or
 * a quote. Anchored at the end, so wrapped forms (`<https://…>`, an archive URL
 * around a question URL, `see unix.stackexchange.com/questions/…`) yield the
 * host the question path belongs to. The capture excludes every delimiter, so
 * each candidate start scans only to the next one: linear in the input.
 */
const AUTHORITY_BEFORE = /(?:^|\/\/|[\s<(["'`])([^\s/?#<>()[\]"'`]+)$/;

/**
 * A hostname lowercased, without a leading `www.` or the trailing dot of a
 * fully qualified name — Stack Exchange answers `stackoverflow.com.` with
 * "No site found".
 */
export const bareHost = (hostname: string): string =>
  hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');

/**
 * Read the post target and the authority immediately before its path. Keep
 * the legacy /questions/ match first for wrapped URLs and hostless paths.
 */
export function parseQuestionIdOrUrl(input: string): (ThreadTarget & { host?: string }) | null {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return { questionId: parseInt(trimmed, 10) };

  const question = QUESTION_REF.exec(trimmed);
  const ref = question ?? SHARE_REF.exec(trimmed);
  if (!ref) return null;
  const authority = AUTHORITY_BEFORE.exec(trimmed.slice(0, ref.index))?.[1];
  const hostname = authority ? URL.parse(`https://${authority}`)?.hostname : undefined;
  const host = hostname === undefined ? undefined : bareHost(hostname);
  // Two non-empty labels at least, so `.` and `..` stay relative-path segments.
  const location = host && /[^.]\.[^.]/.test(host) ? { host } : {};
  if (!question) {
    const id = Number(ref[2]);
    return ref[1] === 'a' ? { ...location, answerId: id } : { ...location, questionId: id };
  }
  const questionId = Number(question[1]);
  const answerId = Number(LONG_ANSWER_REF.exec(trimmed.slice(ref.index + ref[0].length))?.[1]);
  return {
    ...location,
    questionId,
    ...(Number.isSafeInteger(answerId) && answerId > 0 && answerId !== questionId
      ? { answerId }
      : {}),
  };
}

/**
 * The `api_site_parameter` of a site's canonical host: the subdomain on
 * stackexchange.com (`unix.meta.stackexchange.com` → `unix.meta`), the host
 * less `.com` elsewhere (`ru.stackoverflow.com` → `ru.stackoverflow`), and
 * mathoverflow.net's hosts as they are. Holds for every site in `/2.3/sites`.
 */
export function siteParameterOf(host: string): string {
  if (host.endsWith('.stackexchange.com')) return host.slice(0, -'.stackexchange.com'.length);
  return host.endsWith('.com') ? host.slice(0, -'.com'.length) : host;
}
