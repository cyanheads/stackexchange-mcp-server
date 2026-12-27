#!/usr/bin/env node
/**
 * @fileoverview stackexchange-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from './config/server-config.js';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import {
  getStackExchangeService,
  initStackExchangeService,
} from './services/stackexchange/stackexchange-service.js';

await createApp({
  name: 'stackexchange-mcp-server',
  title: 'stackexchange-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  resources: [],
  prompts: [],
  skills: 'skills',
  instructions:
    'Use stackexchange_list_sites to find a community, then stackexchange_search_questions or stackexchange_get_tag_faq to discover questions. Read a full thread with stackexchange_get_thread, collect answers by ID with stackexchange_get_answers and trace edits with stackexchange_get_post_revisions. Pass an authorUserId or a userId from stackexchange_find_users or stackexchange_get_top_answerers to stackexchange_get_user on the same site. Include a tag to see that user’s top answers.',
  setup(core) {
    const serverConfig = getServerConfig();
    initStackExchangeService(core.config, core.storage, serverConfig.apiKey);
  },
  teardown() {
    getStackExchangeService().dispose();
  },
});
