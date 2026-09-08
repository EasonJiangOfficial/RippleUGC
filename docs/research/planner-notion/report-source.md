# Notion-inspired Ripple planner: source ledger

Researched 2026-09-08. Implementation scope and checks:
[planner plan](../../planner-properties-plan.md).

## Findings used

1. Properties have types; select means one option, multi-select means many.
   Options support names, colors and an explicit order. Visibility is separate
   from deletion. Source: [Notion database properties](https://www.notion.com/help/database-properties).
2. View settings independently control layout, visibility, filters, sorts and
   grouping. Multiple sorts have precedence. Option order determines select
   sorting. Source: [Notion views, filters and sorts](https://www.notion.com/help/views-filters-and-sorts).
3. Boards present the same underlying records grouped by a property. They allow
   card/column organization, empty-group controls and ordered visible card
   fields. Source: [Notion boards](https://www.notion.com/help/boards).

## Ripple-specific decisions (not claims about Notion)

- Keep scheduling and editor state authoritative. Metadata never publishes,
  refunds, deletes a video, or changes editing transitions.
- Store custom definitions and view settings per creator, and row values against
  their existing post IDs. Server-side owner checks and RLS deny direct access.
- Use the existing UGC deal color picker, not a new picker or dependency.
- Use a creator-wide revision to reject stale writes. Failed/unknown saves are
  surfaced; old reads cannot overwrite acknowledged writes.
- Custom types: tags, select, text, number, date and checkbox. Formulas,
  relations, rollups, automations and importing Notion data are outside scope.
- Built-in schedule date filters/groups follow the viewer's local day.
- Board drags between tag/select groups edit metadata; status drags use the
  existing guarded creative-phase handler. Other groups remain display-only.

## Evidence limits

Primary documentation establishes feature semantics, not visual parity or every
detail of Notion's internal behavior. Ripple verification separately uses unit,
component, real PostgreSQL and responsive fixture checks. Fixture browser saves
are in memory; persistence proof comes from PostgreSQL tests, not screenshots.
