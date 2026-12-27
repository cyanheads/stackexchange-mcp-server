# stackexchange-mcp-server — Design

## MCP Surface

### Tools

All tools declare `readOnlyHint`, `idempotentHint` and `openWorldHint`. The content tools share the `site` input, defaulting to `stackoverflow` when no site or URL host identifies one.

| Tool | Inputs besides site | Result |
|:--|:--|:--|
| `stackexchange_search_questions` | `query`, `tags`, `acceptedOnly`, `unansweredOnly`, `minScore`, `sort`, `page`, `pageSize` | Ranked questions with optional excerpts and applied sort |
| `stackexchange_get_thread` | `questionIdOrUrl`, `includeComments`, `maxAnswers`, `answersPage`, `commentsPage` | Question, answers, optional comments and duplicate targets |
| `stackexchange_get_answers` | `answerIdsOrUrls` | Answer bodies in input order, missing and deferred IDs |
| `stackexchange_get_post_revisions` | `postIdOrUrl`, `includeBodies`, `page`, `pageSize` | Edits and vote events across up to 100 posts |
| `stackexchange_get_tag_faq` | `tag`, `page`, `pageSize` | Frequently asked questions in Stack Exchange’s order |
| `stackexchange_get_top_answerers` | `tag`, `period`, `page`, `pageSize` | Up to 20 answerers by score |
| `stackexchange_find_users` | `name` | Up to 10 candidates in reputation order |
| `stackexchange_get_user` | `userId`, `tag`, `answersLimit` | Profile, top answer tags and optional tagged answer summaries |
| `stackexchange_list_sites` | `filter`, `offset`, `limit` (no site input) | Filtered catalog page with match count and optional next offset |

### Tool Error Contracts

Branch on `data.reason` and read `data.recovery.hint` for declared failures. Schema rejections can occur before the handler runs.

| reason | code | when | retryable |
|:-------|:-----|:-----|:----------|
| `invalid_site` | `ValidationError` | Malformed site URL or unresolved site | Use `stackexchange_list_sites` to discover valid values |
| `invalid_parameter` | `ValidationError` | SE rejects a request parameter and names the bare field (`pagesize`, `tagged`) | No — correct the named parameter |
| `invalid_api_key` | `ConfigurationError` | SE does not recognize the key the server is configured with | No — no tool input fixes it; an operator corrects `STACKEXCHANGE_API_KEY` |
| `throttled` | `RateLimited` | SE throttles this server's IP — a `throttle_violation` envelope or a bare HTTP 429 — or a `backoff` window outlasts the call's deadline | After `retryAfter` seconds (also in the message). Retried within the call while the wait fits its deadline and is 30 s or less; an IP throttle lasting hours can indicate the IP's daily quota is spent |
| `pacer_shed` | `RateLimited` | The framework pacer sheds a call whose queue wait would outlast its deadline | After `retryAfter` seconds (also in the message) |
| `upstream_unavailable` | `ServiceUnavailable` | SE answers a `temporarily_unavailable` (503) or `internal_error` (500) envelope, or a body that is not the expected JSON envelope | Yes — retried like a 5xx within the call; past that SE is degraded, retry in a few minutes |

An HTTP 400 can carry different API errors. Classify them by `error_name` and message shape. The envelope’s `error_id` is independent of the HTTP status.

`retryAfter` reports whole seconds. A delay in the `throttle_violation` message takes precedence over the `Retry-After` header. The framework converts both header forms to seconds. Without a stated delay, the shared pacer supplies its cooldown.

All tools declare `quota_exceeded` (`RateLimited`, `data.retryable: false`) for exhausted quota. The daily quota resets at midnight UTC. A cached catalog can still report zero remaining requests.

| Tool (without prefix) | Reason | Code | When |
|:--|:--|:--|:--|
| Search, FAQ, thread, revisions, top answerers | `paging_depth_limit` | `Forbidden` | Stack Exchange refuses a keyless page beyond 25 |
| `search_questions` | `invalid_query`, `conflicting_filters` | `ValidationError` | A nonblank query lacks a letter or digit, or unanswered browsing includes text or requires acceptance |
| `get_thread` | `question_not_found` | `NotFound` | Question unavailable or bare ID matched neither a question nor an answer |
| `get_thread` | `invalid_id_or_url` | `ValidationError` | Unrecognized reference or refused ID |
| `get_thread` | `answer_not_found` | `NotFound` | A short answer link names an unavailable answer |
| `get_tag_faq`, `get_top_answerers`, `get_user` | `invalid_tag` | `ValidationError` | Invalid tag input such as a blank name or dot segment |
| `get_post_revisions`, `get_answers` | `invalid_post`, `invalid_answer` respectively | `ValidationError` | Malformed reference or ID outside 1–2147483647 |
| `get_post_revisions`, `get_answers` | `mixed_sites` | `ValidationError` | Conflicting URL hosts or a different site for bare IDs |
| `get_user` | `user_not_found` | `NotFound` | Empty profile response |
| `get_user` | `invalid_user_id` | `ValidationError` | User ID above 2147483647 |
| `list_sites` | `invalid_filter` | `ValidationError` | A nonblank filter contains no searchable letters or numbers |

Check the upper bound on `userId` in the handler so out-of-range IDs can receive a recovery hint.

### Resources and prompts

No domain resources or prompts. The SDK exposes the [published guide](../skills/stackexchange-guide/SKILL.md) through the Skills extension and as a resource.

---

## Services

`stackexchange-service` reads the [Stack Exchange API v2.3](https://api.stackexchange.com/docs) at `https://api.stackexchange.com/2.3`. It owns filters, site and tag resolution, quota accounting and error classification. It requires no OAuth flow. Set `STACKEXCHANGE_API_KEY` to a [registered key](https://stackapps.com/apps/oauth/register) to raise the daily allowance from about 300 requests per IP to about 10,000.

Every upstream call shares one dispatch slot. The JSON wrapper's `backoff` holds one API method across IDs, arguments and sites. HTTP 429 and `throttle_violation` hold all methods, including requests already queued.

Queueing, method waits, IP cooldowns, retries and chained requests share a 50-second operation budget. A method waiting for backoff leaves the dispatch slot available. A wait that cannot fit before the deadline returns `throttled` with `retryAfter`. A queue wait that exhausts the budget returns `pacer_shed`. Caller cancellation propagates.

Failing early preserves the known wait for callers. Waiting until the deadline would produce `retry_deadline_exceeded` without a retry interval.

---

## Design decisions

### Site selection and discovery

Normalize HTTP(S) `site` URLs to hostnames first, dropping credentials, ports, paths, queries and fragments. A hostname is a Stack Exchange API parameter. The server never fetches a caller’s URL. Malformed site URLs fail locally.

A post URL supplies its own site. For a wrapped thread link, parse the authority immediately before the post path. Hostless paths and bare IDs use `site`. Send aliases such as `arqade.com` directly to the API so Stack Exchange can resolve them. If a URL host fails, retry with a different explicit site when supplied. Keep the chosen site through transient retries. The thread’s `siteConflict.resolvedBy` distinguishes `url_host` from `site`. Compare the supplied site with the URL host and the returned question’s canonical host and parameter to avoid reporting equivalent names as conflicts.

A rejected explicit site can match one main site by decoded display name, ignoring case and whitespace differences. Refuse ambiguous names and incomplete catalogs. Discovery and name resolution share a one-hour cache. Only complete, nonempty walks with all site types present qualify. Cached calls report the latest quota observed across methods, including zero.

Discovery requests up to 1,000 sites per API page and stops after 10 pages. A partial result covers fetched rows only. For local filtering, lowercase, normalize to NFKD, remove combining marks and split on nonletters and nonnumbers. Match all terms across name, parameter and audience. The standalone token `meta` includes discussion sites. Apply `offset` and `limit` (default 25, maximum 1,000) after filtering. Return page length as `totalCount`, all fetched matches as `totalMatches`, and `nextOffset` only when more remain.

### Search and tags

Use `/search/advanced` for ordinary queries, including blank browsing. Warn about suspect unquoted operators without rewriting the query. Stack Exchange’s free-text matching is undocumented. For `unansweredOnly` use `/questions/unanswered` with tags and no text or acceptance filter. Filtering individual search pages would hide later matches. The site can classify questions with answers as unanswered.

`newest` maps to API `creation`. Unanswered browsing substitutes `activity` for `relevance`. A supplied `minScore`, including zero, takes precedence and forces `votes` because the upstream minimum applies to the sort field. Report `appliedSort` in tool vocabulary and `sortOverrideReason` only on a change.

Search and FAQ filters request the wrapper total with the items. Preserve an explicit zero or a positive total past the last page. Omit `totalMatches` when the API omits it. Only `has_more` indicates continuation. Search, FAQ, revisions and vote-ranked answer pages default to 10 and cap at 100. Apply size reductions before requesting a page and include them in notices.

For empty first pages with explicit tags in search, FAQ or top answerers, check `/tags/{tags}/info` on the selected site. Batches can collapse synonyms, so check ambiguous names individually. Report unknown names without dropping filters. When all tags resolve and a synonym changes, retry once and use the final page’s total. Give the caller the canonical tags for paging.

The checks and retry share two seconds within the operation deadline. If any step fails, keep the original page and its total, disclose that verification was incomplete and report the latest complete quota reading, even if it reached zero. Caller cancellation still ends the request.

`/tags/{tag}/top-answerers/{period}` preserves Stack Exchange’s order, including ties. The ranking covers at most 20 users over `all_time` or `month` (last 30 days). Page size defaults to 10 and caps at 20.

### Post content

Search and FAQ rows, threads, individual answers, comments and revisions carry `contentLicense` when supplied. A single thread can contain multiple licenses. Keep attribution and contributor IDs independent of profile links. Thread questions and answers carry optional `lastEditDate`, `lockedDate` and `communityOwnedDate` independently of activity. Follow a reported `migratedTo` destination explicitly. Duplicate targets stay on the original site.

Search derives excerpts from Markdown source. For HTML bodies and comments, `html-normalizer` uses the `htmlparser2` tokenizer and `entities` to decode character references once. Resolve relative links and images against the post site. Preserve indentation and nested list and quote prefixes on code lines. Use delimiters longer than runs of backticks in the code. MathJax and site-specific rendering can differ from the web page.

---

## Workflow Analysis

Counts assume a recognized site and no retries. Resolving a rejected display name adds a catalog walk unless cached, then a retry on a unique match. Each catalog page during recovery gets two seconds from dispatch through body read so that an unrelated request can use the shared slot promptly. Explicit site discovery keeps the normal 30-second request timeout.

A question thread starts with two requests.

| # | Call | Purpose |
|:--|:-----|:--------|
| 1 | `GET /questions/{id}` with the thread filter | Question body, closure metadata and duplicate targets |
| 2 | `GET /questions/{id}/answers` with `withbody`, page, page size and vote sort | Selected page of answers |

A short `/a/` link first resolves the parent question. Only a bare ID gets a second interpretation after an empty question lookup. Try the answer on that site, reuse it and fetch its parent, disclosing both IDs. Two misses retain `question_not_found`.

Page 1 can add an off-page accepted answer. A linked answer can also appear outside the vote-ranked page. Show the accepted answer first when present and order the rest by score. With `includeComments`, read the question’s comment page and group answer comments by `post_id` across batches of at most 100 IDs. Each page carries up to 100 comments per batch. Keep `answersPage` and `maxAnswers` fixed while advancing `commentsPage`. No comments for a post on a partial page leaves its comment history unknown.

When a long answer URL already identifies the question, the server finishes the requested thread first. An optional lookup for an off-page linked answer and its comments shares a two-second budget within the call's deadline. If that budget or the quota runs out, the caller receives the thread with a notice identifying the missing content.

### Answer and revision batches

Validate all references before requesting one domain. Reject conflicting sites for bare IDs. `stackexchange_get_answers` deduplicates in first-seen order and fetches the first 100 distinct IDs in one `/answers/{ids}` request with bodies, titles and links. Return the remainder as `deferredIds`. An incomplete response leaves missing IDs unconfirmed. Only a complete response can populate `notFoundIds`.

One `/posts/{ids}/revisions` request returns a page of events in upstream order across posts. Keep `postId` on each event. A vote or title-only edit may omit the body even with `includeBodies`. Decode previous and current titles, preserve both tag lists in source order and emit `isRollback` only when true. Missing fields cannot be reconstructed from adjacent rows.

### Users

`stackexchange_find_users` queries `/users` with `inname`. Return candidates even for a single match because display names are mutable and nonunique. Use the chosen site user ID for profile lookup.

`stackexchange_get_user` reads `/users/{id}` followed by `/users/{id}/top-answer-tags` for up to 10 tags by answer score. An empty profile raises `user_not_found`. An empty tag list yields `topTags: []`.

An optional tag adds a request to `/users/{id}/tags/{tag}/top-answers` for 30 vote-ranked summaries. An unknown tag can produce unrelated answers, so check membership before applying `answersLimit` (default 10, maximum 30). An empty or unrelated ranking can add a tag lookup and one retry with the canonical name. Report missing tag data as unknown. If no matches are verified, omit `topAnswers` when membership is uncertain and return an empty array otherwise. Here `hasMore` means raising the limit would reveal additional verified matches in the fetched set.
