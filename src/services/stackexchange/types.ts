/**
 * @fileoverview Stack Exchange API v2.3 response types for raw upstream payloads.
 * All optional fields reflect real upstream sparsity — fields may be absent entirely.
 * @module services/stackexchange/types
 */

/** Wrapper around every SE API response. */
export interface SeWrapper<T> {
  /** Seconds to wait before the next request — honor when present. */
  backoff?: number;
  has_more: boolean;
  items: T[];
  quota_max: number;
  quota_remaining: number;
  total?: number;
}

/** SE API error envelope — SE answers every method error with HTTP 400. */
export interface SeError {
  error_id: number;
  error_message: string;
  error_name: string;
}

/** A missing edit, lock, ownership or license field establishes no history. */
interface SePostMetadata {
  community_owned_date?: number;
  content_license?: string;
  last_edit_date?: number;
  locked_date?: number;
}

/** A Stack Exchange question (raw upstream). */
export interface SeQuestion extends SePostMetadata {
  accepted_answer_id?: number;
  answer_count: number;
  /** Present only when filter=withbody is used. */
  body?: string;
  /**
   * Markdown source of the post, HTML-entity-encoded. Present only under a
   * custom filter that names it — the search route's SE_SEARCH_FILTER does.
   */
  body_markdown?: string;
  closed_date?: number;
  closed_details?: {
    original_questions?: {
      question_id: number;
      title: string;
      answer_count: number;
      accepted_answer_id?: number;
    }[];
  };
  closed_reason?: string;
  creation_date?: number;
  /** Excerpt from search results (search endpoint only). */
  excerpt?: string;
  is_answered: boolean;
  last_activity_date?: number;
  link: string;
  migrated_to?: {
    on_date?: number;
    question_id?: number;
    other_site?: { api_site_parameter?: string; site_url?: string };
  };
  owner?: SeShallowUser;
  question_id: number;
  score: number;
  tags: string[];
  title: string;
  view_count?: number;
}

/** A Stack Exchange answer (raw upstream). */
export interface SeAnswer extends SePostMetadata {
  answer_id: number;
  /** Present only when filter=withbody is used. */
  body?: string;
  creation_date?: number;
  is_accepted: boolean;
  last_activity_date?: number;
  owner?: SeShallowUser;
  question_id: number;
  score: number;
}

/**
 * A Stack Exchange comment (raw upstream).
 *
 * Unlike a question or an answer, the comment type carries no `body_markdown`
 * under any filter — `body` (entity-encoded HTML, present only under
 * `filter=withbody`) is the only body form SE offers, so it needs the same
 * `normalizeHtml` pass a post body gets. `post_id` is what ties a comment back
 * to its parent: `/answers/{ids}/comments` answers with ONE combined list
 * across every requested ID, so request order says nothing about ownership.
 */
export interface SeComment {
  /** Present only when filter=withbody is used. */
  body?: string;
  comment_id: number;
  content_license?: string;
  creation_date?: number;
  owner?: SeShallowUser;
  /** The question or answer this comment hangs off — the only grouping key. */
  post_id: number;
  score: number;
}

/** Shallow user object embedded in questions/answers. */
export interface SeShallowUser {
  display_name?: string;
  link?: string;
  reputation?: number;
  user_id?: number;
  user_type?: string;
}

/** Full user profile (raw upstream). */
export interface SeUser {
  about_me?: string;
  accept_rate?: number;
  answer_count?: number;
  badge_counts?: {
    bronze?: number;
    silver?: number;
    gold?: number;
  };
  creation_date?: number;
  display_name: string;
  last_access_date?: number;
  link: string;
  location?: string;
  profile_image?: string;
  question_count?: number;
  reputation: number;
  user_id: number;
  user_type?: string;
  view_count?: number;
  website_url?: string;
}

/** Top tag entry for a user (raw upstream). */
export interface SeTopTag {
  answer_count?: number;
  answer_score?: number;
  question_count?: number;
  question_score?: number;
  tag_name: string;
}
