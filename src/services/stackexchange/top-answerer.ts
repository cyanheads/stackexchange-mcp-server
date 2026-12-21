/**
 * @fileoverview Normalize a tag ranking without dropping users whose profiles are unavailable.
 * @module services/stackexchange/top-answerer
 */

import { decodeHtmlEntities } from './html-normalizer.js';
import type { SeShallowUser } from './types.js';

/** Stack Exchange tag_score with the default shallow_user fields. */
export interface SeTopAnswerer {
  post_count?: number;
  score?: number;
  user?: SeShallowUser & {
    accept_rate?: number;
    account_id?: number;
    profile_image?: string;
  };
}

/** Keep site and network IDs distinct. Deleted users may have neither. */
export function normalizeTopAnswerer({ user, post_count, score }: SeTopAnswerer) {
  return {
    ...(post_count != null && { answerCount: post_count }),
    ...(score != null && { answerScore: score }),
    ...(user?.user_id != null && { userId: user.user_id }),
    ...(user?.account_id != null && { accountId: user.account_id }),
    ...(user?.display_name != null && { displayName: decodeHtmlEntities(user.display_name) }),
    ...(user?.link != null && { link: user.link }),
    ...(user?.profile_image != null && { profileImage: user.profile_image }),
    ...(user?.user_type != null && { userType: user.user_type }),
    ...(user?.reputation != null && { reputation: user.reputation }),
    ...(user?.accept_rate != null && { acceptRate: user.accept_rate }),
  };
}
