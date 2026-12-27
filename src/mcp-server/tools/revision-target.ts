/**
 * @fileoverview Resolve one site's post references for revisions and answer lookups.
 * @module mcp-server/tools/revision-target
 */
import { bareHost, parseQuestionIdOrUrl, siteParameterOf } from './post-reference.js';
import { normalizeSite } from './site-input.js';

// Unlike a thread lookup, a malformed answer suffix must never select the question instead.
const POST_PATH =
  /^\/(?:questions\/(\d+)(?:\/[^/]+(?:\/(\d+))?)?|[qa]\/(\d+)(?:\/\d+)?|posts\/(\d+)\/revisions)\/?$/;
const ANSWER_FRAGMENT = /^#(?:answer-)?(\d+)$/;

function validId(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
}

/** A long answer path wins over its fragment. Share links may also end in a sharer's ID. */
function revisionTarget(
  input: string | number,
  kind: 'post' | 'answer',
): { id: number; host?: string } | null {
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
  if (kind === 'answer' && !ref.answerId && (!fragment || Number(fragment) === ref.questionId))
    return null;
  const id = ref.answerId ?? (fragment ? Number(fragment) : ref.questionId);
  return id !== undefined && validId(id) ? { id, ...(ref.host && { host: ref.host }) } : null;
}

/** URL hosts take precedence, but bare IDs must refer to the same site. */
export function postBatch(
  refs: readonly (string | number)[],
  kind: 'answer' | 'post',
  site?: string,
) {
  const ids = new Set<number>();
  let host: string | undefined;
  let hasBareId = false;
  for (const [index, ref] of refs.entries()) {
    const target = revisionTarget(ref, kind);
    if (!target)
      return {
        error: 'invalid',
        message: `Invalid ${kind} reference at position ${index + 1}.`,
      } as const;
    if (host && target.host && target.host !== host) {
      return {
        error: 'mixed_sites',
        message: `${kind === 'post' ? 'Post' : 'Answer'} reference ${index + 1} names a different domain.`,
      } as const;
    }
    host ??= target.host;
    if (!target.host) hasBareId = true;
    ids.add(target.id);
  }
  const explicit = normalizeSite(site);
  const conflict = host && explicit && ![host, siteParameterOf(host)].includes(bareHost(explicit));
  if (conflict && hasBareId)
    return {
      error: 'mixed_sites',
      message: 'The site for bare IDs differs from the URL host.',
    } as const;
  return {
    ids,
    selection: {
      site: host ?? explicit ?? 'stackoverflow',
      ...(host && { siteFromUrl: true, ...(explicit && { fallbackSite: explicit }) }),
    },
    notices(siteUsed: string, siteNotice?: string) {
      const notices: string[] = [];
      if (host && siteUsed !== host)
        notices.push(
          `Stack Exchange did not recognize URL host ${host}. Used the supplied site instead.`,
        );
      else if (conflict) notices.push(`Used URL host ${host} instead of site "${explicit}".`);
      if (siteNotice) notices.push(siteNotice);
      return notices;
    },
  };
}
