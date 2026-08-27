import { sign, type PrecheckOperation, type RiskLevel } from './token.js';
import { BEST_PRACTICES, type BestPracticeEntry } from './bestPractices/index.js';

export type TableKind = 'configuration' | 'cmdb' | 'task' | 'data' | 'custom';

export interface TableClassification {
  tableKind: TableKind;
  isConfigurationTable: boolean;
  updateSetGuidance: string;
}

export interface PrecheckReport {
  table: string;
  operation: PrecheckOperation;
  riskLevel: RiskLevel;
  tableKind: TableKind;
  isConfigurationTable: boolean;
  updateSetGuidance: string;
  matches: BestPracticeEntry[];
  precheckToken?: string;
}

const TASK_FAMILY_TABLES = new Set(['task', 'incident', 'problem', 'change_request', 'sc_task']);

const CONFIG_TABLE_PATTERNS = [
  /^sys_script/i,
  /^sys_ui_/i,
  /^sys_dictionary$/i,
  /^sys_db_object$/i,
  /^sys_security_acl/i,
  /^sys_properties$/i,
  /^sys_transform_/i,
  /^sys_ws_/i,
  /^sys_hub_/i,
  /^wf_/i,
  /^sys_app$/i,
  /^sys_scope/i,
  /^sys_choice$/i,
  /^sys_documentation$/i,
  /^sys_relationship$/i,
  /^sys_process_/i,
  /^sys_flow_/i,
];

const RUNTIME_DATA_SYS_TABLES = new Set([
  'sys_user',
  'sys_user_group',
  'sys_user_grmember',
  'sys_user_role',
  'sys_user_has_role',
  'sys_audit',
  'sys_attachment',
  'sys_journal_field',
  'sys_email',
  'sys_watermark',
  'syslog',
  'syslog_transaction',
]);

/**
 * Classifies whether a table is a configuration/metadata table tracked by
 * update sets (sys_update_xml) or an application runtime data table.
 */
export function classifyTable(table: string): TableClassification {
  const norm = table.toLowerCase().trim();

  if (CONFIG_TABLE_PATTERNS.some((pattern) => pattern.test(norm))) {
    return {
      tableKind: 'configuration',
      isConfigurationTable: true,
      updateSetGuidance:
        `"${table}" is a platform configuration table. Changes ARE captured in update sets ` +
        '(sys_update_xml). Verify that your active update set is "in progress" and appropriately named.',
    };
  }

  if (/^cmdb_/i.test(norm)) {
    return {
      tableKind: 'cmdb',
      isConfigurationTable: false,
      updateSetGuidance:
        `"${table}" is a CMDB table. CMDB CI records are runtime data and are NOT captured in update sets. ` +
        'Preserve relationship integrity and avoid deleting active CIs.',
    };
  }

  if (TASK_FAMILY_TABLES.has(norm) || /_task$/i.test(norm)) {
    return {
      tableKind: 'task',
      isConfigurationTable: false,
      updateSetGuidance:
        `"${table}" is a task-family transactional table. Records are application runtime data and ` +
        'are NOT captured in update sets. Changes trigger server-side business rules and notifications.',
    };
  }

  if (/^u_/i.test(norm) || /^x_/i.test(norm)) {
    return {
      tableKind: 'custom',
      isConfigurationTable: false,
      updateSetGuidance:
        `"${table}" is a custom application data table. Record rows are NOT captured in update sets, ` +
        'though schema definitions (sys_dictionary/sys_db_object) for this table are captured.',
    };
  }

  if (RUNTIME_DATA_SYS_TABLES.has(norm) || /^syslog/i.test(norm)) {
    return {
      tableKind: 'data',
      isConfigurationTable: false,
      updateSetGuidance: `"${table}" is a platform data/log table. Record rows are NOT captured in update sets.`,
    };
  }

  if (/^sys_/i.test(norm)) {
    return {
      tableKind: 'configuration',
      isConfigurationTable: true,
      updateSetGuidance:
        `"${table}" is a sys_* metadata table. Platform configuration changes ARE captured in update sets. ` +
        'Proceed with caution under an active in-progress update set.',
    };
  }

  return {
    tableKind: 'data',
    isConfigurationTable: false,
    updateSetGuidance: `"${table}" is treated as a data table. Record changes are not automatically tracked in update sets.`,
  };
}

/**
 * Derives a risk level for the given table + operation using the ordered
 * rule table from design ADR #6. Checked in order; first match (after the
 * delete escalation) determines the level.
 */
function deriveRiskLevel(table: string, operation: PrecheckOperation): RiskLevel {
  let level: RiskLevel = 'low';

  if (/^sys_/i.test(table)) {
    level = 'high';
  } else if (/^cmdb_/i.test(table)) {
    level = 'high';
  } else if (TASK_FAMILY_TABLES.has(table.toLowerCase()) || /_task$/i.test(table)) {
    level = 'medium';
  } else if (/^u_/i.test(table) || /^x_/i.test(table)) {
    level = 'low';
  }

  if (operation === 'delete' && level !== 'high') {
    level = 'medium';
  }

  return level;
}

function tableMatches(pattern: string, table: string): boolean {
  const normalizedTable = table.toLowerCase();
  const normalizedPattern = pattern.toLowerCase();
  if (normalizedPattern.endsWith('*')) {
    return normalizedTable.startsWith(normalizedPattern.slice(0, -1));
  }
  return normalizedTable === normalizedPattern;
}

function entryMatches(
  entry: BestPracticeEntry,
  table: string,
  operation: PrecheckOperation,
): boolean {
  const tablesOk =
    !entry.appliesTo.tables ||
    entry.appliesTo.tables.length === 0 ||
    entry.appliesTo.tables.some((pattern) => tableMatches(pattern, table));
  const operationsOk =
    !entry.appliesTo.operations ||
    entry.appliesTo.operations.length === 0 ||
    entry.appliesTo.operations.includes(operation);
  return tablesOk && operationsOk;
}

/**
 * Analyzes an intended write operation, returning a risk level and matching
 * curated best-practice entries. Issues a signed precheck token only when
 * risk is medium or high (design ADR #6) — pure/no I/O, safe to call
 * repeatedly.
 */
export function analyzePrecheck(table: string, operation: PrecheckOperation): PrecheckReport {
  const riskLevel = deriveRiskLevel(table, operation);
  const classification = classifyTable(table);
  const matches = BEST_PRACTICES.filter((entry) => entryMatches(entry, table, operation));

  const report: PrecheckReport = {
    table,
    operation,
    riskLevel,
    tableKind: classification.tableKind,
    isConfigurationTable: classification.isConfigurationTable,
    updateSetGuidance: classification.updateSetGuidance,
    matches,
  };
  if (riskLevel !== 'low') {
    report.precheckToken = sign({ table, operation, riskLevel });
  }
  return report;
}
