import type { BestPracticeEntry } from './types.js';

export const COMMUNITY_PRACTICES: BestPracticeEntry[] = [
  {
    id: 'community-glideajax-async-standard',
    area: 'community',
    title: 'Community standard: Use asynchronous GlideAjax with getXML/getXMLAnswer',
    guidance:
      'ServiceNow Community consensus strictly discourages synchronous `getXMLWait()` and ' +
      'client-side `GlideRecord` / `g_form.getReference()` because they freeze the browser UI thread. ' +
      'Always extend `AbstractAjaxProcessor` on the server-side Script Include, read parameters with ' +
      '`this.getParameter(...)`, and invoke with `ga.getXMLAnswer(callback)` or `ga.getXML(callback)`.',
    appliesTo: {},
    riskLevel: 'medium',
  },
  {
    id: 'community-business-rule-recursion-guard',
    area: 'community',
    title: 'Community standard: Prevent Business Rule infinite loops and recursion',
    guidance:
      'Never call `current.update()` inside a Business Rule — in before rules the write is already ' +
      'happening, and in after rules it restarts the engine loop. When updating related records ' +
      'from an after or async Business Rule, use `gr.setWorkflow(false)` or explicit condition ' +
      'guards to prevent circular cascade execution.',
    appliesTo: { tables: ['sys_script', 'task', 'incident', 'change_request', 'problem'] },
    riskLevel: 'high',
  },
  {
    id: 'community-display-br-scratchpad',
    area: 'community',
    title:
      'Community pattern: Pre-load client context with Display Business Rules and g_scratchpad',
    guidance:
      'To pass server data to a form on initial render, do not issue GlideAjax calls from `onLoad` ' +
      'client scripts. Instead, populate `g_scratchpad` in a Display Business Rule. The data travels ' +
      'with the form HTML payload, eliminating additional client-to-server round trips.',
    appliesTo: {
      tables: ['task', 'incident', 'change_request', 'problem', 'sc_task', 'sys_script'],
    },
    riskLevel: 'low',
  },
  {
    id: 'community-flow-designer-vs-business-rules',
    area: 'community',
    title:
      'Community guidance: Flow Designer for orchestration vs Business Rules for data integrity',
    guidance:
      'Community architectural consensus recommends Before Business Rules for synchronous data ' +
      'validation and field calculation directly on the database write path, and Flow Designer / ' +
      'Process Automation for multi-step approvals, cross-system tasks, and asynchronous notifications.',
    appliesTo: {},
    riskLevel: 'low',
  },
  {
    id: 'community-encoded-query-filter-testing',
    area: 'community',
    title: 'Community practice: Test encoded queries in platform list filters first',
    guidance:
      'When building complex encoded queries (using `^OR`, `^NQ`, `INSTANCEOF`, or reference dot-walking), ' +
      'always build the query in the ServiceNow list filter UI first, run it to verify record counts, ' +
      'and right-click the breadcrumb to "Copy query" for use in Table API `sysparm_query` or GlideRecord.',
    appliesTo: {},
    riskLevel: 'low',
  },
  {
    id: 'community-cross-scope-privileges',
    area: 'community',
    title: 'Community practice: Configure Cross-Scope Privileges for scoped application interop',
    guidance:
      'When interacting between scoped applications (`x_*`) and Global or other scopes, configure ' +
      'Cross-Scope Access (`sys_scope_privilege`) records and set Script Include accessibility ' +
      'to "All application scopes" deliberately rather than forcing global scope placement.',
    appliesTo: { tables: ['sys_scope_privilege', 'sys_script_include', 'x_*'] },
    riskLevel: 'medium',
  },
];
