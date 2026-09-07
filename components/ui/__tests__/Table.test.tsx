// @vitest-environment jsdom
/**
 * ui/Table — the V2.1 table primitive.
 *
 * Pins the three things a consumer depends on and the one rule the spec is
 * explicit about (no zebra), plus the "planner is not a table" ruling that
 * unit 0.6 was asked to settle — a guard so nobody quietly migrates the
 * planner onto this primitive without re-reading why it can't work.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { Table, type TableColumn } from "@/components/ui/Table";

type Row = { id: string; name: string; views: number };

const rows: Row[] = [
  { id: "a", name: "Alpha", views: 12 },
  { id: "b", name: "Beta", views: 340 },
];

const columns: TableColumn<Row>[] = [
  { key: "name", header: "Name", render: (r) => r.name },
  {
    key: "views",
    header: "Views",
    align: "right",
    className: "nums font-mono",
    render: (r) => r.views,
  },
];

describe("ui/Table", () => {
  it("renders one header cell per column and one row per datum", () => {
    render(<Table columns={columns} rows={rows} rowKey={(r) => r.id} />);
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    // +1 for the header row.
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("340")).toBeInTheDocument();
  });

  it("applies column alignment and per-column cell classes", () => {
    render(<Table columns={columns} rows={rows} rowKey={(r) => r.id} />);
    const cell = screen.getByText("340");
    expect(cell.className).toContain("text-right");
    expect(cell.className).toContain("nums");
  });

  it("merges rowProps onto the <tr> without dropping the base row classes", () => {
    render(
      <Table
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        rowProps={(r) => ({ "data-testid": "row", "aria-label": r.name })}
      />,
    );
    const trs = screen.getAllByTestId("row");
    expect(trs).toHaveLength(2);
    expect(trs[0]).toHaveAttribute("aria-label", "Alpha");
    // Base styling survives the spread.
    expect(trs[0].className).toContain("hover:bg-[var(--surface-hover)]");
  });

  it("has no zebra striping (visual spec § Tables: hairline rules, no zebra)", () => {
    render(<Table columns={columns} rows={rows} rowKey={(r) => r.id} />);
    const trs = screen.getAllByRole("row").slice(1);
    expect(trs[0].className).toBe(trs[1].className);
  });
});

describe("PostPlannerTable is deliberately NOT built on ui/Table (unit 0.6 ruling)", () => {
  // `import.meta.url` is not a file: URL under the jsdom environment this
  // suite needs for its render tests — resolve from the repo root instead
  // (the convention in app/__tests__/boot-path-ripple-loader.test.tsx).
  const read = (rel: string) =>
    readFileSync(path.resolve(process.cwd(), rel), "utf8");

  it("the planner does not import the table primitive", () => {
    expect(read("components/posts/PostPlannerTable.tsx")).not.toContain(
      "@/components/ui/Table",
    );
  });

  it("the reasoning stays in ui/Table's docblock so it can't be re-litigated blind", () => {
    expect(read("components/ui/Table.tsx")).toContain("PostPlannerTable");
  });
});
