/**
 * The executable half of rule 1 in components/settings/SettingsLayout.tsx.
 *
 * A card whose height comes from ROW COUNT is never paired, because two list
 * editors look like peers in the markup and are not peers in the product. The
 * Community facet learned this the expensive way (8 statuses beside 0 phases,
 * a 363.7px dead column at 1440) and fixed its own copy; the Brand facet kept
 * the pairing for another three months because the fix was a comment in one
 * file rather than a rule with a guard.
 *
 * So the rule gets a guard, and both facets import it. It asserts the STRUCTURE
 * (no multi-column ancestor) rather than a class string, so it survives a
 * rewrite of how the row wrappers are built and still fails the moment someone
 * puts these two back in a row together.
 */
import { expect } from "vitest";

/**
 * Any ancestor that puts more than one card across. Both shapes count:
 * a `grid-cols-2` ROW (the old SettingsPair) and a `columns-2` PACKING flow
 * (SettingsColumns). Packing fixed the ragged bottoms, but it must not become
 * a back door for rule 1 — a list editor's height is row count, so it is not
 * a peer in a pair OR a candidate for a column flow.
 *
 * `(^|\s|:)` and not `(^|:)`: a class list is space-separated, so an unprefixed
 * `grid-cols-2` sitting after any other class was previously invisible to this
 * regex and only the `lg:`-prefixed form ever tripped it.
 */
const MULTI_COLUMN = /(^|\s|:)(grid-cols-[2-9]|columns-[2-9])/;

/** Every ancestor class between `el` and the facet root, root excluded. */
function ancestorClasses(el: HTMLElement): string[] {
  const out: string[] = [];
  let cur = el.parentElement;
  while (cur && cur !== document.body) {
    out.push(cur.className ?? "");
    cur = cur.parentElement;
  }
  return out;
}

/**
 * Assert that the two data-driven list editors are each FULL WIDTH: present,
 * and with no multi-column ancestor between them and the page.
 */
export function expectListEditorsFullWidth(
  statuses: HTMLElement,
  phases: HTMLElement,
): void {
  for (const [name, el] of [
    ["Creator status", statuses],
    ["Tracker phases", phases],
  ] as const) {
    const offenders = ancestorClasses(el).filter((c) => MULTI_COLUMN.test(c));
    expect(
      offenders,
      `${name} sits inside a multi-column row (${offenders.join(" | ")}). ` +
        "Its height comes from row count, so it is never a peer: see rule 1 in " +
        "components/settings/SettingsLayout.tsx.",
    ).toEqual([]);
  }
  // And they are genuinely two separate rows, not one flex line.
  expect(statuses.parentElement).toBe(phases.parentElement);
}
