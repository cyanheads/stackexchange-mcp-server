/**
 * @fileoverview Register the Stack Exchange tools served over both transports.
 * @module mcp-server/tools/definitions/index
 */

import { stackexchangeFindUsers } from './stackexchange-find-users.tool.js';
import { stackexchangeGetAnswers } from './stackexchange-get-answers.tool.js';
import { stackexchangeGetPostRevisions } from './stackexchange-get-post-revisions.tool.js';
import { stackexchangeGetTagFaq } from './stackexchange-get-tag-faq.tool.js';
import { stackexchangeGetThread } from './stackexchange-get-thread.tool.js';
import { stackexchangeGetTopAnswerers } from './stackexchange-get-top-answerers.tool.js';
import { stackexchangeGetUser } from './stackexchange-get-user.tool.js';
import { stackexchangeListSites } from './stackexchange-list-sites.tool.js';
import { stackexchangeSearchQuestions } from './stackexchange-search-questions.tool.js';

export const allToolDefinitions = [
  stackexchangeListSites,
  stackexchangeSearchQuestions,
  stackexchangeGetTagFaq,
  stackexchangeGetUser,
  stackexchangeGetThread,
  stackexchangeGetPostRevisions,
  stackexchangeGetTopAnswerers,
  stackexchangeGetAnswers,
  stackexchangeFindUsers,
];
