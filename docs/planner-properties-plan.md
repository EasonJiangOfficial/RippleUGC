# Planner properties and boards

Owner request: Notion-inspired custom tags/properties on video rows, editable
colors using the existing deal picker, table organization, board view,
group/filter/sort/custom order, and configurable visible properties.

## Research (2026-09-08)

Primary sources:
- https://www.notion.com/help/database-properties — select versus multi-select;
  property CRUD; named/colorable/ordered options; property visibility.
- https://www.notion.com/help/views-filters-and-sorts — separate view settings;
  typed ascending/descending sorts, ordered option sorts, filters and groups.
- https://www.notion.com/help/boards — shared rows presented in property groups;
  ordered cards/columns, configurable card properties, empty groups.

Ripple adaptation: properties are persistent planner metadata, not new posting
states. Built-in status/date/caption/editor status remain backed by their current
workflow. They can be hidden/reordered; status colors can change. Custom fields
and their options can be renamed/reordered/deleted. Deleting metadata must never
delete a post, media, schedule, or editing request.

Initial custom types: multi-select tags, select, text, number, date, checkbox.
Formula languages, relations/rollups, Notion imports, and automations are not
part of the requested planner organization feature.

## Required behavior

- Defaults: status, date, caption, editor status (only while being edited).
- Table and board share property definitions and row values; retain independent
  visibility/order, grouping, filters and sorts. Keep existing calendar reachable.
- Board defaults to status grouping. Multi-tag grouping may show a row in several
  groups without duplicating the underlying post. Include untagged rows.
- Ascending/descending typed sorts; custom option and row order with stable ties.
- Filter operators appropriate to type, combinable with AND/OR.
- Persist across reload; failed saves visible; stale writes cannot silently
  overwrite another tab's settings or values.
- Existing creator/acting-user scope enforced server-side; no widening of
  editor/VA restricted projections.
- Reuse existing deal color picker and product tokens.

## Implementation plan / state

Base b51baa36d45c25fc27e598e8f6adb5910f66f46d;
branch codex/planner-properties-boards; isolated worktree.

1. Research complete; inspect persistence, auth and planner integration points.
2. Add validated persistent metadata and scoped API with conflict protection.
3. Add property editor, row cells, organize controls and board integration.
4. Regression tests for types, scopes, stale writes, deletion, filtering,
   grouping, ordering, conditional visibility and existing posting actions.
5. Desktop/mobile UI checks, required gate, commit/push/PR.

## Verification / delivery

Implementation is local: persistent schema/API, property editor, cells, table,
board, organization controls and creator planner integration. Scope includes
status/tag colors, inline option creation, custom property/option ordering,
row ordering and cross-column tag/select/status moves. Protected workflow
fields cannot be deleted or repurposed as arbitrary custom states.

Verified so far:
- 41 focused tests, including API guards, hook stale-read/write races and UI.
- 5 real PostgreSQL tests: migrations, persistence/readback, first-write race,
  ownership/rollback, metadata deletion preserving post and schedule, RLS.
- Existing planner regression pass: 1,206 passed; the single old assertion
  expecting exactly two views was updated to explicitly include Boards.
- TypeScript passed before the final small hardening edits; required gate will
  check the final candidate.
- Desktop table and mobile property dialog inspected; mobile DOM width390,
  scrollWidth390 (no page overflow). Fixture browser console had no errors.
  This is fixture UI proof, not a live account/persistence proof.

Required final gate and PR remain pending. No production migration or deployment.
Earlier Swello blockers remain paused; hero/testimonial PRs are separate work.
