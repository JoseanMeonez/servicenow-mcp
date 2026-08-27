import type { BestPracticeEntry } from './types.js';

export const UPDATE_SETS_PRACTICES: BestPracticeEntry[] = [
  {
    id: 'update-sets-avoid-default-set',
    area: 'update-sets',
    title: 'Never make configuration changes in the "Default" update set',
    guidance:
      'The "Default" update set is not meant to hold trackable, movable changes — it is a ' +
      'catch-all that is awkward to migrate between instances. Always switch to a ' +
      'purpose-named update set (see `servicenow_set_current_update_set`) before creating ' +
      'or updating configuration records, so the change set can be captured, reviewed, and ' +
      'promoted as a unit.',
    appliesTo: { operations: ['create', 'update'] },
    riskLevel: 'medium',
  },
  {
    id: 'update-sets-one-purpose-per-set',
    area: 'update-sets',
    title: 'Keep one update set scoped to one logical change',
    guidance:
      'Mixing unrelated changes into a single update set makes it hard to review, hard to ' +
      'roll back independently, and risks accidentally promoting unrelated work together. ' +
      'Name update sets after the specific feature or fix they contain, and create a new one ' +
      'when starting unrelated work.',
    appliesTo: {},
    riskLevel: 'low',
  },
  {
    id: 'update-sets-verify-in-progress-state',
    area: 'update-sets',
    title: 'Never make configuration changes under a Complete or Ignore update set',
    guidance:
      'Only update sets in "in progress" state can safely capture and commit changes into ' +
      'sys_update_xml. Writing while pointing to a "complete" or "ignore" update set risks ' +
      'losing changes, generating orphan XML records, or corrupting closed release packages. ' +
      'Always verify that the current update set is in progress before making changes.',
    appliesTo: { operations: ['create', 'update', 'delete'] },
    riskLevel: 'high',
  },
  {
    id: 'update-sets-config-vs-data-distinction',
    area: 'update-sets',
    title: 'Distinguish configuration records from application data records',
    guidance:
      'Update sets capture configuration/metadata tables (e.g. sys_script, sys_ui_policy, ' +
      'sys_dictionary, sys_security_acl) by recording sys_update_xml entries. They do NOT ' +
      'capture runtime data records (e.g. incident, change_request, sys_user). Never rely ' +
      'on update sets to migrate runtime data; use export XML, CSV, or Import Sets instead.',
    appliesTo: {},
    riskLevel: 'medium',
  },
  {
    id: 'update-sets-scoped-app-alignment',
    area: 'update-sets',
    title: 'Ensure update set application scope matches the target artifact scope',
    guidance:
      'When working on custom scoped applications (x_*), the active update set must belong ' +
      'to the same application scope. Cross-scope modifications without switching the active ' +
      'scope/update set cause deployment conflicts, scope boundary violations, and promote errors.',
    appliesTo: {},
    riskLevel: 'medium',
  },
];
