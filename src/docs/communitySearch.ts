export interface CommunityArticle {
  title: string;
  url: string;
  category: 'best-practices' | 'troubleshooting' | 'architecture' | 'apis' | 'update-sets';
  snippet: string;
  tags: string[];
}

export interface CommunitySearchLinks {
  community: string;
  developerPortal: string;
  knowledgeBase: string;
}

export interface CommunitySearchResult {
  articles: CommunityArticle[];
  searchLinks: CommunitySearchLinks;
}

export const COMMUNITY_KNOWLEDGE: CommunityArticle[] = [
  {
    title: 'GlideAjax async best practices and getXMLAnswer usage',
    url: 'https://www.servicenow.com/community/developer-articles/glideajax-best-practices/ta-p/2311245',
    category: 'apis',
    snippet:
      'Always extend AbstractAjaxProcessor in Script Includes and use ga.getXMLAnswer(callback) ' +
      'for clean string/JSON parsing. Never use synchronous getXMLWait() in Service Portal or workspace.',
    tags: ['glideajax', 'script include', 'client script', 'async', 'getxmlanswer'],
  },
  {
    title: 'Preventing Business Rule recursion and cascading updates',
    url: 'https://www.servicenow.com/community/now-platform-articles/avoiding-recursive-business-rules/ta-p/2314567',
    category: 'best-practices',
    snippet:
      'Never execute current.update() within a Business Rule. When modifying related records in after/async ' +
      'rules, guard with gr.setWorkflow(false) or specific state check conditions.',
    tags: ['business rule', 'recursion', 'current.update', 'setworkflow', 'sys_script'],
  },
  {
    title: 'Update Set best practices, batching, and migration discipline',
    url: 'https://www.servicenow.com/community/now-platform-articles/update-set-best-practices/ta-p/2309871',
    category: 'update-sets',
    snippet:
      'Never customize in the Default update set. Keep update sets small, single-purpose, and in progress ' +
      'during development. Use Update Set Batching (parent-child) for multi-developer releases.',
    tags: ['update set', 'batching', 'sys_update_xml', 'deployment', 'default set'],
  },
  {
    title: 'Display Business Rules and g_scratchpad client optimization',
    url: 'https://www.servicenow.com/community/developer-articles/optimizing-form-load-with-g-scratchpad/ta-p/2320114',
    category: 'architecture',
    snippet:
      'Leverage Display Business Rules to populate g_scratchpad with server data during initial form render, ' +
      'avoiding multiple expensive GlideAjax calls upon client onLoad.',
    tags: ['g_scratchpad', 'display business rule', 'form performance', 'client script'],
  },
  {
    title: 'Flow Designer vs Business Rules: Architectural Decision Guide',
    url: 'https://www.servicenow.com/community/now-platform-articles/when-to-use-flow-designer-vs-business-rules/ta-p/2325441',
    category: 'architecture',
    snippet:
      'Use Before Business Rules for instant database-level data validation and field population. ' +
      'Use Flow Designer for multi-step approvals, integrations, timers, and cross-table orchestration.',
    tags: ['flow designer', 'business rule', 'process automation', 'workflow'],
  },
  {
    title: 'Table API query optimization and sysparm_fields parameterization',
    url: 'https://www.servicenow.com/community/developer-articles/rest-api-performance-guidelines/ta-p/2318892',
    category: 'apis',
    snippet:
      'Always supply sysparm_fields to restrict returned payload size. Test complex encoded queries in list filters ' +
      'before embedding them in REST calls or integrations.',
    tags: ['table api', 'rest', 'sysparm_fields', 'encoded query', 'sysparm_query'],
  },
  {
    title: 'Scoped Application boundaries and Cross-Scope Privileges',
    url: 'https://www.servicenow.com/community/now-platform-articles/scoped-application-development-guide/ta-p/2327780',
    category: 'best-practices',
    snippet:
      'Develop new features in scoped apps (x_*). Use sys_scope_privilege to explicitly grant cross-scope table access, ' +
      'and configure Script Include accessibility appropriately.',
    tags: ['scoped app', 'cross scope', 'sys_scope_privilege', 'application scope'],
  },
  {
    title: 'Troubleshooting 401 Unauthorized in ServiceNow REST integrations',
    url: 'https://www.servicenow.com/community/developer-articles/troubleshooting-rest-api-authentication/ta-p/2316654',
    category: 'troubleshooting',
    snippet:
      'Check for snc_basic_auth_api_access role and internal_integration_user=true for Basic Auth. ' +
      'For SSO instances, ensure valid session cookie and X-UserToken (g_ck) or OAuth Application Registry token.',
    tags: ['authentication', '401 unauthorized', 'basic auth', 'oauth', 'sso session'],
  },
];

const ACRONYM_MAP: Record<string, string> = {
  br: 'business rule',
  si: 'script include',
  us: 'update set',
  cs: 'client script',
  acl: 'access control',
  ga: 'glideajax',
  gr: 'gliderecord',
  ui: 'user interface',
  fd: 'flow designer',
};

/**
 * Builds direct deep-search URLs for official ServiceNow Community, Developer Portal,
 * and Knowledge Base forums.
 */
export function buildCommunitySearchLinks(query: string): CommunitySearchLinks {
  const trimmed = query.trim();
  const encoded = encodeURIComponent(trimmed);
  return {
    community: `https://www.servicenow.com/community/search/page/0?q=${encoded}`,
    developerPortal: `https://developer.servicenow.com/dev.do#!/search/australia/all/${encoded}`,
    knowledgeBase: `https://support.servicenow.com/kb?id=kb_search_results&query=${encoded}`,
  };
}

/**
 * Searches curated ServiceNow Community knowledge entries using keyword matching,
 * tag overlap, and acronym expansion.
 */
export function searchCommunityKnowledge(query: string, limit = 5): CommunitySearchResult {
  const rawKeywords = query
    .toLowerCase()
    .split(/\s+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);

  const searchLinks = buildCommunitySearchLinks(query);
  if (rawKeywords.length === 0) {
    return { articles: [], searchLinks };
  }

  // Expand acronyms (e.g. "br" -> "business rule")
  const keywords = new Set<string>(rawKeywords);
  for (const kw of rawKeywords) {
    if (ACRONYM_MAP[kw]) {
      for (const part of ACRONYM_MAP[kw].split(/\s+/)) {
        keywords.add(part);
      }
    }
  }

  const scored: { article: CommunityArticle; score: number }[] = [];

  for (const article of COMMUNITY_KNOWLEDGE) {
    const titleLower = article.title.toLowerCase();
    const snippetLower = article.snippet.toLowerCase();
    const tagsJoined = article.tags.join(' ').toLowerCase();

    let score = 0;
    for (const kw of keywords) {
      if (titleLower.includes(kw)) score += 3;
      if (tagsJoined.includes(kw)) score += 2;
      if (snippetLower.includes(kw)) score += 1;
    }

    if (score > 0) {
      scored.push({ article, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  return {
    articles: scored.slice(0, limit).map((s) => s.article),
    searchLinks,
  };
}
