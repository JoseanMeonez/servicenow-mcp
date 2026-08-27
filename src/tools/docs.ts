import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from '../config.js';
import type { SnClient } from '../client/snClient.js';
import { fetchLlmsIndex, parseLlmsIndex, searchLlmsIndex } from '../docs/llmsIndex.js';
import { fetchDocByPath, DocsFetchError } from '../docs/fetchDoc.js';
import { BEST_PRACTICES } from '../docs/bestPractices/index.js';
import type { BestPracticeArea } from '../docs/bestPractices/types.js';
import { analyzePrecheck } from '../docs/precheck.js';

import { searchCommunityKnowledge } from '../docs/communitySearch.js';

const BEST_PRACTICE_AREAS: [BestPracticeArea, ...BestPracticeArea[]] = [
  'update-sets',
  'record-ops',
  'contracts',
  'coding-standards',
  'community',
];

function docsUnavailableResult(reason: string, query?: string) {
  const communityData = query ? searchCommunityKnowledge(query) : undefined;
  return {
    content: [
      {
        type: 'text' as const,
        text:
          `Could not reach ServiceNow docs (${reason}). Showing offline community knowledge and direct forum search links instead.\n` +
          (communityData
            ? JSON.stringify(communityData, null, 2)
            : 'Try servicenow_best_practices.'),
      },
    ],
    structuredContent: {
      error: { status: 0, message: reason },
      communityFallback: communityData,
    },
    isError: true as const,
  };
}

/**
 * Registers the four read-only docs-guided tools. `client` is accepted for
 * signature symmetry with `register*Tools(server, client, cfg)` but is
 * intentionally unused: these tools never call the ServiceNow instance.
 */
export function registerDocsTools(server: McpServer, _client: SnClient, cfg: Config): void {
  server.registerTool(
    'servicenow_docs_search',
    {
      title: 'Search ServiceNow docs & community',
      description:
        'Search official ServiceNow documentation (llms.txt index, release branch: ' +
        `${cfg.docsRelease}) and ServiceNow Community knowledge. Supports acronym expansion ` +
        '(e.g. "BR" for Business Rules, "SI" for Script Includes, "US" for Update Sets) ' +
        'and provides direct search links to ServiceNow Community and Developer Portal.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Search query, e.g. "update set", "GlideAjax", "BR recursion"'),
        source: z
          .enum(['all', 'docs', 'community'])
          .optional()
          .describe('Search source: "docs", "community", or "all" (default: "all")'),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const source = args.source ?? 'all';
      const limit = args.limit ?? 10;

      if (source === 'community') {
        const community = searchCommunityKnowledge(args.query, limit);
        return {
          content: [
            {
              type: 'text',
              text:
                `ServiceNow Community results for "${args.query}":\n` +
                `${JSON.stringify(community, null, 2)}`,
            },
          ],
          structuredContent: {
            results: community.articles,
            communityResults: community.articles,
            searchLinks: community.searchLinks,
          },
        };
      }

      try {
        const text = await fetchLlmsIndex(cfg.docsRelease);
        const index = parseLlmsIndex(text);
        const docsResults = searchLlmsIndex(index, args.query, limit);

        if (source === 'docs') {
          return {
            content: [
              {
                type: 'text',
                text: `${docsResults.length} result(s) for "${args.query}"\n${JSON.stringify(docsResults, null, 2)}`,
              },
            ],
            structuredContent: { results: docsResults, docsResults },
          };
        }

        // source === 'all': combine official docs + community knowledge + search links
        const community = searchCommunityKnowledge(args.query, Math.min(limit, 5));
        return {
          content: [
            {
              type: 'text',
              text:
                `Docs & Community results for "${args.query}" (${docsResults.length} doc match(es), ` +
                `${community.articles.length} community match(es)):\n` +
                JSON.stringify(
                  {
                    docs: docsResults,
                    community: community.articles,
                    searchLinks: community.searchLinks,
                  },
                  null,
                  2,
                ),
            },
          ],
          structuredContent: {
            results: docsResults,
            docsResults,
            communityResults: community.articles,
            searchLinks: community.searchLinks,
          },
        };
      } catch (err) {
        return docsUnavailableResult(err instanceof Error ? err.message : String(err), args.query);
      }
    },
  );

  server.registerTool(
    'servicenow_docs_get',
    {
      title: 'Get a ServiceNow doc',
      description:
        'Fetch the full markdown of a specific doc path from ServiceNow/ServiceNowDocs ' +
        `(release branch: ${cfg.docsRelease}). Use a path from servicenow_docs_search.`,
      inputSchema: {
        path: z.string().min(1).describe('Doc path, e.g. "table-api/overview.md"'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const doc = await fetchDocByPath(cfg.docsRelease, args.path);
        return {
          content: [{ type: 'text', text: doc.markdown }],
          structuredContent: { markdown: doc.markdown, sourceUrl: doc.sourceUrl },
        };
      } catch (err) {
        if (err instanceof DocsFetchError) {
          return {
            content: [
              {
                type: 'text',
                text:
                  err.status === 404
                    ? `Doc not found: ${err.message}`
                    : `Could not reach ServiceNow docs: ${err.message}. Try servicenow_best_practices for curated offline guidance instead.`,
              },
            ],
            structuredContent: { error: { status: err.status, message: err.message } },
            isError: true,
          };
        }
        return docsUnavailableResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'servicenow_best_practices',
    {
      title: 'ServiceNow best practices',
      description:
        'Curated, in-repo guidance for update-set discipline, record operations, ' +
        'contracts/breaking changes, ServiceNow coding standards, and community architecture patterns. Does not use the network.',
      inputSchema: {
        area: z.enum(BEST_PRACTICE_AREAS).optional().describe('Filter to a single area'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const entries = args.area
        ? BEST_PRACTICES.filter((entry) => entry.area === args.area)
        : BEST_PRACTICES;
      return {
        content: [
          {
            type: 'text',
            text: `${entries.length} best-practice entr(y/ies)\n${JSON.stringify(entries, null, 2)}`,
          },
        ],
        structuredContent: { entries },
      };
    },
  );

  server.registerTool(
    'servicenow_docs_precheck',
    {
      title: 'Precheck a ServiceNow write',
      description:
        'Analyze the risk and update-set capture behavior of an intended write operation ' +
        '(table + operation type). Returns table classification (configuration vs data), ' +
        'curated best practices, update-set guidance, and for medium/high-risk operations, ' +
        'a signed precheck token (~10 minute validity) for write tools. ' +
        `Strict mode is opt-in via SN_MCP_REQUIRE_DOCS_PRECHECK (currently ${cfg.requireDocsPrecheck ? 'enabled' : 'disabled'}).`,
      inputSchema: {
        table: z.string().min(1).describe('Target table name, e.g. "incident"'),
        operation: z.enum(['create', 'update', 'delete']),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const report = analyzePrecheck(args.table, args.operation);
      const captureStatus = report.isConfigurationTable
        ? 'Captured in Update Sets (sys_update_xml)'
        : 'Runtime Data (NOT captured in update sets)';
      return {
        content: [
          {
            type: 'text',
            text:
              `Risk level: ${report.riskLevel} (${report.tableKind} table, ${captureStatus}). ` +
              `${report.matches.length} matching best practice(s).` +
              (report.precheckToken ? ' A precheck token was issued (valid ~10 minutes).' : ''),
          },
        ],
        structuredContent: { ...report },
      };
    },
  );
}
