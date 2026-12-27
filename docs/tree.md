# stackexchange-mcp-server - Directory Structure

Generated on: 2026-12-27 16:08:30

```text
stackexchange-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-export/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-provider/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── stackexchange-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── index.ts
│   │       │   ├── stackexchange-find-users.tool.ts
│   │       │   ├── stackexchange-get-answers.tool.ts
│   │       │   ├── stackexchange-get-post-revisions.tool.ts
│   │       │   ├── stackexchange-get-tag-faq.tool.ts
│   │       │   ├── stackexchange-get-thread.tool.ts
│   │       │   ├── stackexchange-get-top-answerers.tool.ts
│   │       │   ├── stackexchange-get-user.tool.ts
│   │       │   ├── stackexchange-list-sites.tool.ts
│   │       │   └── stackexchange-search-questions.tool.ts
│   │       ├── answer-summary.ts
│   │       ├── attribution.ts
│   │       ├── page-size.ts
│   │       ├── post-reference.ts
│   │       ├── question-closure.ts
│   │       ├── question-stats.ts
│   │       ├── revision-target.ts
│   │       └── site-input.ts
│   ├── services/
│   │   └── stackexchange/
│   │       ├── answer-row.ts
│   │       ├── html-normalizer.ts
│   │       ├── post-revision.ts
│   │       ├── stackexchange-pacer.ts
│   │       ├── stackexchange-service.ts
│   │       ├── tag.ts
│   │       ├── top-answerer.ts
│   │       └── types.ts
│   └── index.ts
├── tests/
│   ├── prompts/
│   ├── resources/
│   ├── services/
│   │   └── stackexchange/
│   │       ├── html-normalizer.test.ts
│   │       ├── pacing.test.ts
│   │       ├── site-resolution.test.ts
│   │       ├── stackexchange-service.test.ts
│   │       └── tagged-answers.test.ts
│   ├── tools/
│   │   ├── error-contract.wire.test.ts
│   │   ├── inline-markdown.contract.test.ts
│   │   ├── question-closure.contract.test.ts
│   │   ├── stackexchange-find-users.tool.test.ts
│   │   ├── stackexchange-get-answers.tool.test.ts
│   │   ├── stackexchange-get-post-revisions.tool.test.ts
│   │   ├── stackexchange-get-tag-faq.tool.test.ts
│   │   ├── stackexchange-get-thread.tool.test.ts
│   │   ├── stackexchange-get-top-answerers.tool.test.ts
│   │   ├── stackexchange-get-user.tool.test.ts
│   │   ├── stackexchange-list-sites.tool.test.ts
│   │   ├── stackexchange-search-questions.tool.test.ts
│   │   └── table-markdown.contract.test.ts
│   └── index.skills.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
