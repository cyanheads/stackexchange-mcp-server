---
name: stackexchange-guide
description: Find, read, and cite Stack Overflow and other Stack Exchange answers with the stackexchange_* tools — resolving site and IDs from URLs, search syntax for error messages and tags, choosing which answer to trust, tracing edits, finding top answerers, vetting an author, and budgeting the daily API quota. Use when answering from Stack Exchange content, quoting an answer, or checking who wrote one.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use the read-only Stack Exchange API for community answers, troubleshooting and discussion. Check current documentation for behavior newer than the answers you find. Search one site at a time.

## Identifiers

Carry the site with every post and user ID. The same number can identify an unrelated record on another site.

| Identifier | Where to get it |
|:--|:--|
| Site | `apiSiteParameter` or `siteUrl` from `stackexchange_list_sites`. A domain works too. An HTTP(S) site URL contributes only its hostname. |
| Question | `questionId` from search, tag FAQs, answer rows or a thread’s `duplicateOf` entries. Question links use `/questions/` or `/q/`. |
| Answer | `acceptedAnswerId` on a question or `answerId` from a thread or profile’s `topAnswers`. A Share link uses `/a/`. |
| User | `authorUserId` on a question, answer or comment, `editorUserId` on a revision, or `userId` from a ranking or name search. A network `accountId` cannot identify a site profile. |
| Tag | A question’s `tags` or a user’s `topTags`. Reuse the canonical tag in a synonym notice on later pages. |

## Gates

- **Choose the site before sending bare IDs.** The default is `stackoverflow`. Pass a full post URL without `site` to use its host. If Stack Exchange rejects a proxy host, supply the original site explicitly. Check `siteConflict` on a thread or the notice on a batch for the site used.
- **Keep one domain per answer or revision batch.** When mixing URLs with IDs, omit `site` or use the matching host or parameter. For `mixed_sites`, split by domain or use bare IDs with one verified site.
- **Resolve uncertain names.** A rejected site name must match one main site exactly after case and whitespace normalization. On `invalid_site`, search `stackexchange_list_sites` by name, parameter or audience, including non-Latin words. Add `meta` for discussion sites. Follow `nextOffset` with the same filter. A partial catalog cannot establish absence.
- **Verify identities.** Even one result from `stackexchange_find_users` can be a substring match. Compare profile links before choosing. Names can change or repeat. Narrow a long list with more of the name.
- **Compare scores and dates.** `isAnswered` can be true without acceptance. The accepted answer appears first when present, even if another answer scored higher. Check `lastEditDate` independently of `lastActivityDate`. Look for corrections in comments when advice predates the relevant version. Treat omitted edit, lock and community ownership dates as unknown.
- **Check the destination.** Open `duplicateOf[].questionId` on the same site. For a migration, open `migratedTo.link` on the other site. A closure reason alone cannot identify the destination.
- **Credit contributors.** Name the author when available, link the post and retain its reported `contentLicense`. Licenses can differ between a question, answers, comments and revisions. Credit editors for changes you quote.

## Core chain

For an error message, strip paths, variable names and line numbers. Search with `stackexchange_search_questions` and the relevant language or framework tag. Open a promising `questionId` with `stackexchange_get_thread` on the same site. Compare the accepted and highest-scoring answers before quoting either.

For a known topic, try `stackexchange_get_tag_faq` first. Stack Exchange chooses the order, so compare scores before opening threads.

## Workflows

### Search syntax

Stack Exchange [advanced search](https://api.stackexchange.com/docs/advanced-search) returns questions. Its free-text matching is undocumented. Try these [search operators](https://stackoverflow.com/help/searching) and verify the returned rows. The API may ignore terms, including malformed operators and unquoted `is:` or `isanswered:`.

| Goal | Example query |
|:--|:--|
| Match a phrase | `"exact phrase"` |
| Include or exclude a tag | `[tag]` or `-[tag]` |
| Find questions with zero answers | `answers:0` |
| Exclude accepted answers or closed questions | `hasaccepted:no` or `closed:no` |
| Set a minimum score or view count | `score:20` or `views:1000` |
| Find questions by a site user | `user:ID` with the site’s numeric user ID |
| Restrict creation dates | `created:2024-01-01..2024-02-01` or `created:3m..` |

Pass `query: ""` to browse. For `invalid_query`, replace symbols alone with descriptive words or use a tag filter. Explicit `tags` entries must all match. For either-or, run a search per tag. On an empty first page check notices for unknown tags or synonym replacements.

For questions the site considers unanswered, try `{"query":"","tags":["rust-tokio"],"unansweredOnly":true}`. These can already have answers. Remove search text and `acceptedOnly: true` to resolve `conflicting_filters`. Relevance becomes activity order here.

A `minScore` of zero or any other value forces vote order. In ordinary search try `score:N` to keep the requested sort. Read `appliedSort` and `sortOverrideReason` before changing the search. Search and FAQ `totalMatches` is optional. Follow paging notices even when the count is absent.

### Read answers and edits

For several accepted answers, pass `acceptedAnswerId` values together to `stackexchange_get_answers`. It reads the first 100 distinct answers in input order. Send `deferredIds` separately with the same site. Retry unconfirmed IDs from incomplete pages. For `notFoundIds`, verify the site and try `stackexchange_get_thread` if the IDs might be questions.

A thread checks a bare ID as a question, then as an answer on a miss. Prefer `/a/` for a known answer. Follow `nextAnswersPage` as `answersPage` with `maxAnswers` fixed. Deduplicate by `answerId` because linked and accepted answers can appear outside their vote-ranked page.

With `includeComments`, pass either `nextQuestionCommentsPage` or `nextAnswerCommentsPage` as `commentsPage`. Keep the original link, answer page and size fixed. A partial page cannot establish that an answer has no comments.

For code changes, pass the answer link to `stackexchange_get_post_revisions` with `includeBodies`. Compare successive `bodyMarkdown` values for the same `postId`, skipping events without bodies. Check `previousTitle`, `previousTags` and `isRollback` when supplied. Follow `hasMore` with the same posts and page size before concluding a post has no revisions.

### Find answers by author

Use `stackexchange_get_top_answerers` for a tag’s top 20 users by answer score over the last 30 days (`month`) or all time. Compare answer counts separately. Pass a `userId` and the same site and tag to `stackexchange_get_user`.

Stack Exchange can return unrelated answers for an unknown tag. Only verified matches appear in `topAnswers`. An empty list means no matches among the checked rows. If tags are missing, membership is unknown and the list can be absent. Increase `answersLimit` when `hasMore` is true. Open an answer link with `stackexchange_get_thread` for context.

### Budget requests and recover

The daily IP quota is about 300 without a key. A registered `STACKEXCHANGE_API_KEY` raises it to about 10,000 and permits API pages beyond 25. Check `quotaRemaining` and `quotaMax`. Costs assume a recognized site and no transient retries. A rejected display name adds a catalog walk unless cached, then a retry on a unique match.

| Call | Upstream requests |
|:--|:--|
| Search, FAQ or top answerers | 1 per page. An empty first page with explicit tags can add tag lookups and one retry for confirmed synonyms. |
| Revisions, answer batch or name search | 1 per page or batch |
| Thread | 2 for a question and answers page. Add 1 for a short answer link or 2 for a bare answer ID. Off-page accepted and linked answers can each add a lookup. Comments add a question request and one per answer batch. |
| Profile | 2 for profile and top tags. Add 1 for tagged answers. A tag check and a retry with the canonical name can add 2 more. |
| Site discovery | 1 per upstream catalog page of up to 1,000 sites. The shared one-hour cache costs zero on a hit and reports the server’s last observed quota across methods. |

Search, FAQ, revisions and thread answers default to 10 rows per page and cap at 100. Top answerers cap at 20 and profile answers at 30. Site discovery defaults to 25 and caps at 1,000. Larger sizes are reduced with a notice.

Read `data.reason` and `data.recovery.hint` on tool errors. For `throttled` or `pacer_shed`, wait `retryAfter` seconds. A method backoff applies to that method across sites. HTTP 429 and `throttle_violation` apply to every method. An IP throttle lasting hours can indicate exhausted daily quota. On `quota_exceeded`, wait for the midnight UTC reset.
