/**
 * @fileoverview Normalize explicit site inputs before choosing or comparing sites.
 * @module mcp-server/tools/site-input
 */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { bareHost } from './post-reference.js';

/** Keep aliases intact for Stack Exchange. Never report a URL's credentials or query. */
export function normalizeSite(site?: string): string | undefined {
  const value = site?.trim();
  if (!value) return undefined;
  if (!/^(?:https?:|[a-z][a-z\d+.-]*:\/\/|\/\/)/i.test(value)) return value;
  const url = /^https?:\/\/[^/\\\s]/i.test(value) ? URL.parse(value) : null;
  const host = url && bareHost(url.hostname);
  if (!host || host === '.' || host === '..') {
    throw validationError('Pass a valid HTTP or HTTPS site URL with a hostname.', {
      reason: 'invalid_site',
    });
  }
  return host;
}
