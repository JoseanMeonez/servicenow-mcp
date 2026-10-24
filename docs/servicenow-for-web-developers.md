# ServiceNow for Fullstack Web Developers

You already know the web stack. This guide maps what you know onto how ServiceNow
actually works, so you can read, review, and write platform code on day one.

The short version: **ServiceNow is a database with an opinionated runtime bolted on
top of it.** You do not scaffold a project, you do not install packages, and you do not
deploy a build. You configure tables and attach JavaScript to lifecycle hooks that the
platform runs for you — some on the server, some in the browser.

Every technical claim here is backed by the official docs (Australia release). Links
are at the end of each section.

---

## 1. Mental model in 60 seconds

| What you know                   | ServiceNow equivalent                          | What changes for you                                                                     |
| ------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Postgres + migrations           | Tables + Dictionary records                    | The schema is data. You "migrate" by editing records, not by running SQL files.          |
| ORM (Prisma, ActiveRecord)      | `GlideRecord`                                  | Cursor-based, not promise-based. `query()` then `while (next())`.                        |
| Express route handlers          | Business Rules                                 | You do not own the request. You register logic that fires on insert/update/delete/query. |
| Service / util modules          | Script Includes                                | Server-side JS, loaded on demand. Your only real unit of reuse.                          |
| React form validation           | Client Scripts + UI Policies                   | Runs in the browser against a form API (`g_form`), not against the DOM.                  |
| `fetch('/api/...')`             | `GlideAjax` (client → server)                  | Calls a client-callable Script Include, not a URL you routed yourself.                   |
| REST controllers you wrote      | Table API (free) + Scripted REST APIs (custom) | Full CRUD over every table exists before you write a line.                               |
| npm workspaces / monorepo scope | Application scope                              | Namespaces your artifacts and blocks other apps from touching them.                      |
| Git branch + deploy             | Update Set                                     | A named bundle of config changes you move between instances.                             |

Two consequences worth internalizing before writing code:

1. **There is no build step and no module system.** No imports, no bundler, no
   `node_modules`. Reuse happens through Script Includes, which the platform resolves
   by name.
2. **The runtime picks when your code runs.** Your job is to pick the right hook and
   the right condition — not to wire an execution path.

---

## 2. How code runs: server vs client

### Server-side

Server scripts run on the instance, close to the database. They can change behavior on
record access or modification.

The JavaScript engine supports **ECMAScript 2021 (ES12)**: `const`/`let`, arrow
functions, destructuring, optional chaining. Since the Xanadu release, new scripts run
in ES12 mode by default regardless of the app's configured mode. Legacy code keeps
running in Compatibility or ES5 Standards mode.

> Practical read: modern syntax is fine in new scripts. Old scripts you inherit may be
> stuck in ES5 mode — check the app's JavaScript mode before assuming.

Server script types you will meet: Business Rules, Script Includes, Scheduled Jobs,
Scripted REST APIs, UI Actions (server half), Background Scripts.

- [Server-side scripting](https://www.servicenow.com/docs/r/api-reference/scripts/c_ServerScripting.html)
- [JavaScript engine on the platform](https://www.servicenow.com/docs/r/api-reference/scripts/c_JS_engine_upgrade.html)

### Client-side

Client scripts run JavaScript in the browser on client events: form load, field change,
form submit. They talk to the form through the client-side Glide API (`g_form`,
`g_user`, `g_scratchpad`), **not** through the DOM.

Know your environment before you write: scripts running on Service Portal or Mobile
forms only support a subset of the API.

- [Client-side scripting](https://www.servicenow.com/docs/r/api-reference/scripts/client-side-scripting-overview.html)

---

## 3. The database is the framework

### Tables, records, sys_id

Every artifact is a record in a table — including your code. A Business Rule lives in
`sys_script`. A Script Include lives in `sys_script_include`. Configuration is data.

Every record has a `sys_id`, its primary key. **`sys_id` values are instance-specific.**
A `sys_id` copied from dev will silently point at nothing (or worse, at the wrong
record) in prod. Always resolve records at runtime by a stable field — `name`, `number`,
a correlation id — never by a hardcoded `sys_id`.

### Table inheritance

Tables extend other tables, and the hierarchy is real at query time. `cmdb_ci_linux_server`
extends `cmdb_ci_server`, which extends `cmdb_ci_computer`, which extends `cmdb_ci`.
Querying the parent returns the children. The `INSTANCEOF` operator filters by class:

```javascript
var gr = new GlideRecord('cmdb_ci');
gr.addQuery('sys_class_name', 'INSTANCEOF', 'cmdb_ci_computer');
gr.query();
```

The same applies to the `task` family: `incident`, `problem`, `change_request`, and
`sc_task` all extend `task`. Logic placed on `task` applies to all of them — which is
the recommended place for shared client scripts, instead of a global one.

### Dot-walking

Reference fields traverse with dots, resolved lazily by the platform:

```javascript
current.caller_id.manager.getDisplayValue();
```

That is three tables joined in one expression. Convenient, and easy to abuse — every
hop is a lookup.

- [Querying tables in script](https://www.servicenow.com/docs/r/api-reference/scripts/c_UsingGlideRecordToQueryTables.html)

---

## 4. GlideRecord: the ORM you did not choose

Your day-to-day data API. Cursor semantics, synchronous by default.

```javascript
// READ
var target = new GlideRecord('incident');
target.addQuery('priority', 1);
target.addQuery('short_description', 'CONTAINS', 'Error');
target.query();
while (target.next()) {
  gs.info(target.getValue('number') + ' matched');
}

// CREATE
var rec = new GlideRecord('incident');
rec.initialize();
rec.short_description = 'Network problem';
rec.caller_id.setDisplayValue('Joe Employee');
rec.insert();

// UPDATE
var open = new GlideRecord('incident');
open.addQuery('active', true);
open.query();
while (open.next()) {
  open.active = false;
  open.update();
}

// DELETE
rec.deleteRecord();
```

### Query operators

Passed as the middle argument of `addQuery(field, operator, value)`:

| Operator                                                 | Meaning                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| `=` (default), `!=`                                      | Equality. Omit it for the common case.                       |
| `>`, `<`, `>=`, `<=`                                     | Comparison.                                                  |
| `STARTSWITH`, `ENDSWITH`, `CONTAINS`, `DOES NOT CONTAIN` | Text matching. **`LIKE` is not supported** — use `CONTAINS`. |
| `IN`, `NOT IN`                                           | Comma-separated list: `addQuery('state', 'IN', '1,2,3')`.    |
| `INSTANCEOF`                                             | Filter an extended table by class.                           |

For null checks use the dedicated methods: `addNullQuery('short_description')` and
`addNotNullQuery('short_description')`.

### GlideRecord vs GlideRecordSecure

`GlideRecord` ignores the access controls of the calling user. `GlideRecordSecure`
enforces them. **Anywhere user input reaches a query — Scripted REST APIs, client-callable
Script Includes — use `GlideRecordSecure`.** The platform itself surfaces this as a
security recommendation when you create a client-callable Script Include.

### Encoded queries are a query language, not SQL — treat them the same

`active=true^priority=1` is an encoded query. It is parsed server-side, and
string-concatenating unsanitized user input into one is the same class of mistake as SQL
injection. Validate or whitelist any user-supplied fragment.

---

## 5. Business Rules: the hooks that replace your controllers

A Business Rule is server-side logic that runs during CRUD operations on a table.
The **When** field decides everything:

| When        | Runs                                       | Use it for                                                       | Example                                            |
| ----------- | ------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------- |
| **Before**  | Synchronously, before the DB write         | Set or validate fields on the record being saved; abort the save | Derive state from another field on the same record |
| **After**   | Synchronously, after the DB write          | Trigger events/notifications, update _related_ records           | Cascade a value down to child records              |
| **Async**   | Separate process after the write completes | Slow work whose result the user does not need now                | Call an external system, bulk-update many records  |
| **Display** | Every time the form is rendered            | Push server data to the client via `g_scratchpad`                | Send the caller's manager name to a client script  |

### Rules that will come up in review

- **Always set a condition.** Business Rules rarely run unconditionally. Conditions also
  make debugging tractable.
- **Never call `current.update()` inside a Business Rule.** It triggers an extra DB
  operation, which can cause duplicate notifications and recursive loops. In a _before_
  rule the save is already happening; just set the field.
- Keep them small and specific. Reusable logic goes in a Script Include.
- Do not modify base system Business Rules. Add your own.
- Avoid client-callable Business Rules — that is what Script Includes are for.
- Scope your query inside the rule. A rule that scans a table on every insert is a
  production incident waiting to happen.

```javascript
// Before Business Rule on incident, condition: priority CHANGES
(function executeRule(current, previous /*null when async*/) {
  if (current.priority == 1 && !current.assignment_group) {
    gs.addErrorMessage('P1 incidents require an assignment group.');
    current.setAbortAction(true);
  }
})(current, previous);
```

- [Business rules and script includes](https://www.servicenow.com/docs/r/application-development/business-rules-and-script-includes.html)

---

## 6. Script Includes: your only real module system

A Script Include stores server-side JavaScript — one class or one function per record.
The **Name must match the class name** (and the `type` property). They load on demand,
which is why they are preferred over global Business Rules.

```javascript
var IncidentPolicy = Class.create();

IncidentPolicy.prototype = {
  initialize: function () {},

  isEscalatable: function (incidentGr) {
    return incidentGr.getValue('state') !== '7' && incidentGr.getValue('priority') <= '2';
  },

  type: 'IncidentPolicy',
};
```

Call it from anywhere server-side:

```javascript
var policy = new IncidentPolicy();
if (policy.isEscalatable(current)) {
  /* ... */
}
```

Key form fields you will be asked about in review:

| Field                                    | Why it matters                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Glide AJAX enabled** (client callable) | Exposes it to client scripts, reference qualifiers, list filters, URLs. Turning this on creates an ACL requirement — pick the role deliberately. |
| **Accessible from**                      | `This application scope only` vs `All application scopes`. Default to the former.                                                                |
| **API Name**                             | The fully qualified name other scopes use to call it.                                                                                            |
| **Active**                               | Disable instead of deleting when deprecating.                                                                                                    |

Security on client-callable Script Includes:

- Define an Access Control unless the endpoint is genuinely public.
- Use `GlideRecordSecure` for any query.
- `isPublic: function () { return false; }` on the prototype forces a single Script
  Include private, overriding the `glide.script.ccsi.ispublic` instance property.

> Rule of thumb: if two places need the same logic, it belongs in a Script Include. Do
> not call a Business Rule from a UI Action, and do not call a UI Action from a Scripted
> REST API. Extract, then call the extraction from both.

- [Script includes](https://www.servicenow.com/docs/r/api-reference/scripts/c_ScriptIncludes.html)

---

## 7. Client-side: forms, not components

### Client Scripts

Four types: `onLoad`, `onChange`, `onSubmit`, `onCellEdit` (list editing).

```javascript
function onChange(control, oldValue, newValue, isLoading, isTemplate) {
  if (isLoading) return; // do not re-run logic on form load
  if (!newValue) return; // field was cleared
  if (newValue === oldValue) return;

  if (g_form.getValue('impact') === '3' && g_form.getValue('priority') === '1') {
    g_form.showFieldMsg('impact', getMessage('Low impact not allowed with High priority'), 'error');
  }
}
```

Non-negotiables, straight from the docs:

- **Wrap everything in a function.** Code outside a function shares scope with every
  other client script on the page — variable collisions that are miserable to debug.
- **Client Scripts have no Condition field.** `onLoad` and `onChange` run in full every
  time. The `isLoading` guard is your condition.
- **Avoid DOM manipulation.** Out-of-box element IDs and structure can change; use the
  `g_form` API instead.
- **Avoid global Client Scripts** (Table = Global). They load on _every_ page in the
  system. Put the script on a base table like `task` or `cmdb_ci` instead.
- Client Scripts and UI Policies apply to **forms only** (except `onCellEdit`). To
  control the same field in a list, use a Business Rule, a data policy, an ACL, or
  disable list editing.
- Use the **Order** field to control execution sequence when scripts interact.

### UI Policies before Client Scripts

When the goal is mandatory / read-only / visible, use a UI Policy. No scripting needed,
it has an Order field, and it is declarative. **UI Policies apply after Client Scripts** —
that ordering explains most "my script did not stick" bugs.

### setValue on reference fields

```javascript
// Bad: forces a synchronous round trip to fetch the display value
g_form.setValue('assigned_to', id);

// Good: no server call
g_form.setValue('assigned_to', id, name);
```

- [Client-side scripting design and processing](https://www.servicenow.com/docs/r/api-reference/scripts/client-script-best-practices.html)

---

## 8. The client↔server bridge

Two mechanisms. Pick by _when_ you know what you need.

### g_scratchpad — you know before the form loads

A Display Business Rule pushes data once, with the form:

```javascript
// Display Business Rule on incident
g_scratchpad.hasAttachments = current.hasAttachments();
g_scratchpad.managerName = current.caller_id.manager.getDisplayValue();
```

```javascript
// Any client script on that form
if (!g_scratchpad.hasAttachments) {
  alert('You need to attach a form signed by ' + g_scratchpad.managerName);
}
```

Cheapest option available. It cannot be triggered dynamically.

### GlideAjax — you need it in response to user action

```javascript
// Client script
function onChange(control, oldValue, newValue, isLoading) {
  if (isLoading) return;

  var ga = new GlideAjax('ciCheck'); // Script Include name
  ga.addParam('sysparm_name', 'getCiSupportGroup'); // method name
  ga.addParam('sysparm_ci', g_form.getValue('cmdb_ci'));
  ga.getXML(doAlert); // async — always prefer getXML
}

function doAlert(response) {
  var answer = response.responseXML.documentElement.getAttribute('answer');
  alert(answer);
}
```

```javascript
// Client-callable Script Include
var ciCheck = Class.create();

ciCheck.prototype = Object.extendsObject(AbstractAjaxProcessor, {
  getCiSupportGroup: function () {
    var ciID = this.getParameter('sysparm_ci');
    var agID = this.getParameter('sysparm_ag');
    var ciRec = new GlideRecord('cmdb_ci');

    if (ciRec.get(ciID) && ciRec.getValue('support_group') === agID) {
      return 'CI support group and assignment group match';
    }
    return 'CI support group and assignment group do not match';
  },

  type: 'ciCheck',
});
```

Note the three conventions: extend `AbstractAjaxProcessor`, read inputs with
`getParameter`, and the return value arrives as the `answer` attribute.

**Do not use `g_form.getReference()` or client-side `GlideRecord`.** Both are still
available and both are discouraged: they are synchronous and they fetch _every_ field
when you needed one. Use `getXML` (async), never `getXMLWait`.

---

## 9. REST APIs: the ones you get free, and the ones you write

### Table API — CRUD over every table, already there

```
GET    /api/now/table/{tableName}
GET    /api/now/table/{tableName}/{sys_id}
POST   /api/now/table/{tableName}
PUT    /api/now/table/{tableName}/{sys_id}
PATCH  /api/now/table/{tableName}/{sys_id}
DELETE /api/now/table/{tableName}/{sys_id}
```

```bash
curl "https://instance.service-now.com/api/now/table/incident?sysparm_query=active=true^priority=1&sysparm_fields=number,short_description,assigned_to&sysparm_limit=20" \
  --request GET \
  --header "Accept:application/json" \
  --user 'username':'password'
```

Query parameters you will use constantly:

| Parameter                          | Purpose                                                     |
| ---------------------------------- | ----------------------------------------------------------- |
| `sysparm_query`                    | Encoded query: `active=true^priority=1`                     |
| `sysparm_fields`                   | Projection. Always set it — the default returns everything. |
| `sysparm_limit` / `sysparm_offset` | Pagination.                                                 |
| `sysparm_display_value`            | `true` / `false` / `all` — display labels vs raw values.    |
| `sysparm_exclude_reference_link`   | Drops the `link` object from reference fields.              |

The calling user needs the roles to access that table. The API does not bypass
authorization — but it also does not bypass server-side Business Rules. A write through
the Table API fires the same rules, workflows, and notifications as the UI.

Versioned URLs (`/api/now/v1/table/...`) exist; pin them for integrations.

- [Table API](https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html)

### Scripted REST APIs — when you need your own contract

Write one when the Table API's shape is wrong for the consumer: aggregation, a stable
public contract, or a payload that hides internal fields.

Official good practices:

- **Follow REST semantics.** GET never modifies. POST creates. PUT/PATCH modify.
  DELETE destroys.
- **Version from day one.** Never introduce breaking behavior inside a published
  version; ship a new one and let clients migrate.
- **Return meaningful status codes.** 200, 201, 204, 40x for client errors, 50x for
  server errors.
- **Return actionable errors.** "Ensure a record with ID `<id>` exists" beats "not found".
  There are preconfigured error objects plus a customizable `ServiceRequest` error object.
- **Use `GlideRecordSecure`** so the caller's ACLs are enforced, and require stricter
  ACLs on PUT/POST/DELETE than on GET.
- **Test it.** Response code, headers, body, auth and authorization.

- [Scripted REST APIs good practices](https://www.servicenow.com/docs/r/api-reference/rest-api-explorer/scripted-rest-good-practices.html)

---

## 10. Scope and shipping

### Application scope

Scoping namespaces an application and restricts access to its files and data. By default
a custom app gets a private scope (`x_yourco_appname`): it can touch its own tables and
logic, other apps cannot, and name collisions are impossible.

Global apps can alter data you did not intend to alter. **Build new work in a scoped
app.** Access from outside is explicit, per artifact ("Accessible from") and per table.

- [Application scope](https://www.servicenow.com/docs/r/application-development/c_ApplicationScope.html)

### Update Sets — the closest thing to a deploy

An Update Set is a named group of configuration changes that moves as a unit between
instances (dev → test → prod). Think "changeset you can export", not "git commit".

Working rules:

- **Never work in the Default update set.** It is a catch-all and it is awkward to
  migrate. Switch to a purpose-named set before you touch anything.
- **One update set per logical change.** Mixing unrelated work makes review painful and
  independent rollback impossible.
- Check which update set you are in _before_ you start, not after. Changes captured in
  the wrong set are annoying to move.
- Not everything is captured: data records generally are not, only configuration.

Every configuration record also keeps a **Versions** related list — you can diff versions
and revert one, independently of update sets.

- [System update sets](https://www.servicenow.com/docs/r/application-development/system-update-sets/system-update-sets.html)

---

## 11. Traps that catch web developers

| Trap                                             | Why it bites                                                       | Do this instead                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Hardcoding a `sys_id`                            | Instance-specific. Works in dev, silently wrong in prod.           | Query by `name` / `number` / correlation id at runtime.                           |
| `current.update()` in a Business Rule            | Extra DB write → duplicate notifications, recursive loops.         | In a _before_ rule just assign the field.                                         |
| Client-side `GlideRecord` / `getReference()`     | Synchronous, fetches all fields. Freezes the form.                 | `GlideAjax` with `getXML`, or `g_scratchpad`.                                     |
| DOM manipulation in a Client Script              | Breaks on platform upgrades and browser changes.                   | `g_form` API.                                                                     |
| Global Client Script                             | Loads on every page in the instance.                               | Put it on a base table (`task`, `cmdb_ci`).                                       |
| Code outside a function in a Client Script       | Shared scope, silent variable collisions.                          | Wrap in `function onLoad()` / `onChange()`.                                       |
| Business Rule without a condition                | Fires on every operation.                                          | Always set a condition.                                                           |
| `GlideRecord` in a client-callable path          | Bypasses the caller's ACLs.                                        | `GlideRecordSecure`.                                                              |
| Concatenating user input into an encoded query   | Injection-shaped, server-parsed.                                   | Validate/whitelist the fragment.                                                  |
| Writing to `sys_*` tables casually               | That is platform configuration, instance-wide blast radius.        | Confirm the exact record and field first; prefer your app's own tables.           |
| Assuming a write is "just data" on `task` tables | Business rules, workflows, notifications all fire.                 | Verify the state transition is valid before writing.                              |
| Deleting a record to "clean up"                  | Deletes are permanent unless audit/soft delete is configured.      | Set inactive/cancelled where the table supports it.                               |
| Removing or renaming a field                     | Breaks every script, rule, and integration referencing it by name. | Deprecate: stop writing to it, document the replacement. Prefer additive changes. |

---

## 12. First day, hands on

Do this in a Personal Developer Instance. It exercises every layer above in about an hour.

1. **Switch update set.** `All > System Update Sets > Local Update Sets` → create
   `onboarding-<yourname>` and set it current. Do this first, always.
2. **Create a scoped app.** ServiceNow Studio → new application, private scope. Add a
   table extending `task` so you inherit the whole task model.
3. **Add a Business Rule.** Before, on your table, with a condition: reject a save when
   a mandatory business condition is not met (`setAbortAction(true)`).
4. **Extract the logic into a Script Include.** Same behavior, now callable from
   elsewhere. Call it from the rule.
5. **Add a Client Script.** `onChange`, with the `isLoading` guard, showing a field
   message. Notice it validates _before_ the round trip that step 3 validates after.
6. **Wire GlideAjax.** Make the client script ask the server something it cannot know —
   using a client-callable Script Include with `GlideRecordSecure`.
7. **Query it over REST.** Hit `/api/now/table/<your_table>` with `sysparm_fields` and
   `sysparm_query`. Confirm your Business Rule fires on a REST write too.
8. **Review your update set.** Open it and read the list of captured changes. That list
   is your diff — it should contain exactly the artifacts you touched, and nothing else.

---

## 13. Pre-review checklist

- [ ] I am in a purpose-named update set, not Default.
- [ ] The update set contains only this change.
- [ ] No hardcoded `sys_id` anywhere.
- [ ] Every Business Rule has a condition and no `current.update()`.
- [ ] Shared logic lives in a Script Include, not duplicated.
- [ ] Client-callable Script Includes have an ACL and use `GlideRecordSecure`.
- [ ] Client Scripts are wrapped in functions, guard on `isLoading`, and touch no DOM.
- [ ] A UI Policy would not have done the job declaratively.
- [ ] Schema changes are additive; no fields removed or renamed without a reference sweep.
- [ ] Queries are scoped — no unbounded table scans in a hot path.
- [ ] Scripted REST endpoints: correct verb semantics, status codes, versioning, ACLs.

---

## 14. What this guide does not cover

Deliberately out of scope, in rough order of when you will need them:

- **Flow Designer** — the low-code automation layer. Much orchestration that you would
  reflexively script belongs there.
- **ACLs in depth** — the row/field-level security model. Read this before shipping
  anything user-facing.
- **Service Portal and UI Builder** — the two front-end frameworks, one older
  (AngularJS-based widgets), one current (component-based).
- **ATF (Automated Test Framework)** — platform-native automated testing.
- **Integration Hub, Import Sets, Transform Maps** — inbound and outbound integration.

---

## Sources

All links point to the official ServiceNow documentation, Australia release.

| Topic                              | Doc                                                                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Server-side scripting              | https://www.servicenow.com/docs/r/api-reference/scripts/c_ServerScripting.html                       |
| JavaScript engine (ES2021)         | https://www.servicenow.com/docs/r/api-reference/scripts/c_JS_engine_upgrade.html                     |
| Querying tables in script          | https://www.servicenow.com/docs/r/api-reference/scripts/c_UsingGlideRecordToQueryTables.html         |
| Business rules and script includes | https://www.servicenow.com/docs/r/application-development/business-rules-and-script-includes.html    |
| Script includes                    | https://www.servicenow.com/docs/r/api-reference/scripts/c_ScriptIncludes.html                        |
| Client-side scripting              | https://www.servicenow.com/docs/r/api-reference/scripts/client-side-scripting-overview.html          |
| Client-side design and processing  | https://www.servicenow.com/docs/r/api-reference/scripts/client-script-best-practices.html            |
| Table API                          | https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html                            |
| Scripted REST APIs good practices  | https://www.servicenow.com/docs/r/api-reference/rest-api-explorer/scripted-rest-good-practices.html  |
| Application scope                  | https://www.servicenow.com/docs/r/application-development/c_ApplicationScope.html                    |
| System update sets                 | https://www.servicenow.com/docs/r/application-development/system-update-sets/system-update-sets.html |
