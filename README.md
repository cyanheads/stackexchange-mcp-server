<div align="center">
  <h1>@cyanheads/stackexchange-mcp-server</h1>
  <p><b>Search Stack Exchange questions and FAQs, read threads, answers and revisions as Markdown, and find users and their top answers. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.3.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/stackexchange-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/stackexchange-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/stackexchange-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/stackexchange-mcp-server/releases/latest/download/stackexchange-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22stackexchange-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fstackexchange-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://stackexchange.caseyjhand.com/mcp](https://stackexchange.caseyjhand.com/mcp)

</div>

---

## Overview

Search Stack Overflow or another Stack Exchange site. Read accepted answers in a batch, compare answers and comments in a thread, or trace a post’s edit history.

Use a site parameter (`askubuntu`), domain or HTTP(S) URL as `site`. The server keeps only the hostname from a site URL. Bare IDs default to Stack Overflow. If Stack Exchange rejects a display name, the server tries an exact main-site match, ignoring case and whitespace differences. Reuse the site parameter in the notice. Ambiguous names return `invalid_site` with the matching parameters.

### Tools

| Tool | Description |
|:---|:---|
| `stackexchange_search_questions` | Search by text and tags or browse unanswered questions |
| `stackexchange_get_thread` | Read a question with paged answers and optional comments |
| `stackexchange_get_answers` | Read answer bodies in a batch without fetching parent threads |
| `stackexchange_get_post_revisions` | Trace edits, rollbacks and vote events on questions and answers |
| `stackexchange_get_tag_faq` | Browse a tag’s frequently asked questions in Stack Exchange’s order |
| `stackexchange_get_top_answerers` | Find a tag’s top answerers by answer score |
| `stackexchange_find_users` | Find candidate profiles by display name |
| `stackexchange_get_user` | Read a profile, top tags and optionally the user’s top answers in one tag |
| `stackexchange_list_sites` | Find a community by name, site parameter or audience |

### Agent skill

The [Stack Exchange guide](./skills/stackexchange-guide/SKILL.md) covers search syntax, choosing and citing answers, site-specific IDs and request costs. It ships with the plugins and Claude Desktop bundle. MCP clients with the Skills extension can discover it through `skills/list`.

---

## Capability reference

Search, tag FAQs and revisions default to 10 results per page, with a maximum of 100. Larger positive sizes are reduced with a notice. Keep the same page size when paging. Stack Exchange requires `STACKEXCHANGE_API_KEY` beyond API page 25.

Search and FAQ results include scores, answer counts and tags. Check `acceptedAnswerId` for acceptance, since a positive-scoring answer alone can set `isAnswered`. When available, `totalMatches` reports the upstream count even on an empty page. Follow continuation notices to page.

### `stackexchange_search_questions` <sub>tool</sub>

- Pass a full-text `query` or `""` to browse. Use one tag per `tags` entry and `acceptedOnly: true` for accepted answers.
- Try `answers:0` for zero answers. For the site’s unanswered list, which can include questions with answers, pass `{"query":"","unansweredOnly":true}` without `acceptedOnly: true`.
- Sort by `relevance` (default), `votes`, `activity` or `newest`. Unanswered browsing substitutes `activity` for relevance, and `minScore` always forces votes. Check `appliedSort` and `sortOverrideReason`.
- Try `score:20` in the query for a minimum score while keeping relevance order. Stack Exchange can ignore operators. Symbol-only queries return `invalid_query`.

---

### `stackexchange_get_thread` <sub>tool</sub>

- Pass a question or answer ID, a `/questions/` link or a `/q/` or `/a/` Share link in `questionIdOrUrl`. The server checks a bare ID as a question first, then as an answer on a miss.
- The URL host takes precedence over `site`. An unrecognized host needs an explicit fallback site. Check `siteConflict` to see which site supplied the thread.
- `answersPage` selects a vote-ranked page (`maxAnswers` defaults to 10, capped at 100). A linked answer or the accepted answer on page 1 can add rows beyond that size.
- Set `includeComments` for newest-first pages of up to 100 comments per question or answer batch. Advance `commentsPage` with the same link, answer page and size.
- Follow `duplicateOf` IDs on the same site. For migrations, open `migratedTo.link` on the destination site.

---

### `stackexchange_get_answers` <sub>tool</sub>

- Pass a nonempty `answerIdsOrUrls` array of answer IDs, `/a/` links or full answer permalinks from one site. One request reads the first 100 distinct IDs in input order.
- Request `deferredIds` separately on the same site. Only complete responses establish `notFoundIds`. Check whether those IDs identify questions instead.

---

### `stackexchange_get_post_revisions` <sub>tool</sub>

- Pass a question or answer ID or URL in `postIdOrUrl`, or up to 100 references on one site. Follow `hasMore` for earlier events across all posts.
- Compare `previousTitle` and `previousTags` with current values where available. Check `isRollback` for reported rollbacks.
- Set `includeBodies` to compare `bodyMarkdown` across revisions of the same `postId`. A vote or title edit may have no body.

---

### `stackexchange_get_tag_faq` <sub>tool</sub>

- Pass a single `tag`. Compare scores yourself, then use `questionId` to open a thread or `acceptedAnswerId` to read an answer.

---

### `stackexchange_get_top_answerers` <sub>tool</sub>

- Set `period` to `all_time` (default) or `month` (last 30 days) for one tag. Stack Exchange ranks up to 20 users by answer score.
- `pageSize` defaults to 10 and caps at 20. Increment `page` while `hasMore` is true.

---

### `stackexchange_find_users` <sub>tool</sub>

- Pass a nonblank `name` for up to 10 substring matches by reputation. Names can repeat or change. Compare profile links before choosing a `userId`.

---

### `stackexchange_get_user` <sub>tool</sub>

- Pass a site-specific `userId` (maximum 2,147,483,647). Two requests return the profile and up to 10 top tags by answer score.
- Add one `tag` for verified `topAnswers` summaries (`answersLimit` defaults to 10, capped at 30). This adds one request. The server may also check the tag and retry with its canonical name. Missing tags leave membership unknown.
- Increase `answersLimit` when `hasMore` is true. Pass an answer link to `stackexchange_get_thread` for the discussion.

---

### `stackexchange_list_sites` <sub>tool</sub>

- All words in `filter` must match across site name, parameter or audience. Unicode letters and digits work. Add the standalone word `meta` to include discussion sites.
- `limit` defaults to 25 and caps at 1,000. Pass `nextOffset` as `offset` with the same filter. `totalCount` counts this page and `totalMatches` counts all matches in the fetched catalog.
- Discovery and display-name resolution share a one-hour cache of complete catalogs. Cached pages cost no requests and report the server’s latest observed quota. A partial-catalog notice limits counts to fetched sites.

---

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

- Markdown preserves code indentation, nested lists, tables and links. Credit each contributor and check each item’s `contentLicense` when supplied. Licenses can differ within a thread.
- Empty first pages for explicit tags in search, FAQs and rankings can cost extra tag lookups and one retry for confirmed synonyms. Check notices for unknown tags and use canonical replacements on later pages.
- Successful results report `quotaRemaining` and `quotaMax`. A rejected display name adds a catalog lookup unless cached, then a retry on a unique match.
- The shared queue dispatches one request at a time. A successful response’s backoff holds that method across sites. HTTP 429 and `throttle_violation` hold all methods.
- On `throttled` or `pacer_shed`, wait `retryAfter` seconds. A long IP throttle can signal exhausted daily quota. See [error contracts](./docs/design.md#tool-error-contracts) for recovery by reason.

---

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http stackexchange-mcp-server https://stackexchange.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add stackexchange-mcp-server -- npx -y @cyanheads/stackexchange-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "stackexchange-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/stackexchange-mcp-server"]
    }
  }
}
```

Without a key, the Stack Exchange API allows ~300 requests/day per IP; set `STACKEXCHANGE_API_KEY` to lift this to ~10,000/day. Register a key at [stackapps.com/apps/oauth/register](https://stackapps.com/apps/oauth/register) — a key alone covers read-only use. For Docker or a source build, see [Running the server](#running-the-server).

---

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `STACKEXCHANGE_API_KEY` | Optional. Stack Exchange API key — lifts per-IP quota from ~300/day to ~10,000/day. | — |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_HTTP_HOST` | Host for HTTP server. | `127.0.0.1` |
| `MCP_SESSION_MODE` | HTTP session mode: `auto`, `stateful`, or `stateless`. `auto` resolves to stateful. A meaningful env value overrides this server's stateless source default; blank or unsubstituted placeholders use the source default. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<server-package-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Opt-in OTLP log export (e.g. `http://localhost:4318/v1/logs`); the base `OTEL_EXPORTER_OTLP_ENDPOINT` never enables it. | — |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

---

## Running the server

### Local development

Building from source requires [Bun v1.5.0](https://bun.sh/) or higher. The built server also runs on Node.js v24+.

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/stackexchange-mcp-server.git
  cd stackexchange-mcp-server && bun install
  cp .env.example .env   # optionally set STACKEXCHANGE_API_KEY
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -e STACKEXCHANGE_API_KEY=your-key -p 3010:3010 ghcr.io/cyanheads/stackexchange-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/stackexchange-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/stackexchange-mcp-server:latest"]`. To build locally, `docker build -t stackexchange-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

---

## Project structure

| Path | Purpose |
|:-----|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools and inits services. |
| `src/config/` | Server-specific environment variable parsing with Zod (`STACKEXCHANGE_API_KEY`). |
| `src/mcp-server/tools/` | Tool definitions (`*.tool.ts`). |
| `src/services/stackexchange/` | Stack Exchange API v2.3 HTTP client, backoff tracking, quota logging, HTML→markdown normalizer. |
| `skills/` | The `stackexchange-guide` agent skill, published to installing and connecting clients. |
| `tests/` | Vitest unit and integration tests. |
| `docs/` | Design document and directory tree. |

---

## Development guide

See [`CLAUDE.md`/`AGENTS.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

---

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

---

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
