/**
 * @fileoverview Single Stack Exchange tag path segments.
 * @module services/stackexchange/tag
 */

/** Accept punctuation in real tags such as c++, c# and .net, but no lists or path navigation. */
export function validTag(tag: string): boolean {
  return (
    tag.length > 0 && tag !== '.' && tag !== '..' && tag.isWellFormed() && !/[\s;,/\\]/u.test(tag)
  );
}
