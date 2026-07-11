/**
 * lib/ultra/va-profile-contract.ts — the SHARED admin-payload contract for the
 * ULTRA VaProfile shift editor (Inc 5, plan §2.4).
 *
 * WHY THIS LIVES IN `lib/` (not a component): the admin editor MUST write EXACTLY
 * the `workingHours` JSON shape that dispatch parses, or dispatch THROWS. The
 * source of truth for the parse is `workingHoursSchema` + `buildShiftProfile` in
 * `lib/ultra/schedule-context.ts`. This module mirrors that object schema and
 * ADDS the hard-constraint refinements the parser deliberately lacks (the parser
 * relies on `mergeBreaks` to clamp malformed breaks silently; the admin write
 * must REJECT them up front so a human sees the error).
 *
 * Contract enforced here (all times are "HH:MM" 24h STRINGS, never minutes):
 *   { start, end, breaks: [{ start, end }], prePostScrollMin?, postPostScrollMin? }
 *   - start < end                                   (same as the parser)
 *   - each break start < end                        (parser does NOT enforce)
 *   - each break within [start, end]                (parser does NOT enforce)
 *   - breaks non-overlapping                         (parser silently merges)
 *   - prePostScrollMin/postPostScrollMin: positive int, or omitted (never 0/null)
 *   - timezone: a valid IANA zone (separate top-level column, NOT in workingHours)
 *
 * `workingHours: null` is the ONLY legal fallback (default 09:00–17:00). The
 * editor writes either a fully-valid object OR explicit null — never {} or a
 * partial.
 */
import { z } from "zod";

/** HH:MM (24h), 00:00–23:59 — identical regex to the dispatch parser. */
const HHMM = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "expected HH:MM (24h)");

/** "HH:MM" → minutes from midnight. Input is regex-guarded before this runs. */
export function hhmmToMinutes(value: string): number {
  const [h, m] = value.split(":");
  return Number(h) * 60 + Number(m);
}

/** minutes from midnight → "HH:MM" (zero-padded). */
export function minutesToHhmm(total: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.trunc(total)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const breakSchema = z
  .object({ start: HHMM, end: HHMM })
  .refine((b) => hhmmToMinutes(b.start) < hhmmToMinutes(b.end), {
    message: "break start must precede its end",
  });

/**
 * The admin working-hours object schema: the dispatch parser's shape PLUS the
 * per-break refinements the parser omits. Emits `breaks: []` when omitted.
 */
export const adminWorkingHoursSchema = z
  .object({
    start: HHMM,
    end: HHMM,
    breaks: z.array(breakSchema).optional().default([]),
    prePostScrollMin: z.number().int().positive().optional(),
    postPostScrollMin: z.number().int().positive().optional(),
  })
  .refine((d) => hhmmToMinutes(d.start) < hhmmToMinutes(d.end), {
    message: "shift start must precede shift end",
    path: ["end"],
  })
  .refine(
    (d) =>
      d.breaks.every(
        (b) =>
          hhmmToMinutes(b.start) >= hhmmToMinutes(d.start) &&
          hhmmToMinutes(b.end) <= hhmmToMinutes(d.end),
      ),
    { message: "each break must fall within the shift", path: ["breaks"] },
  )
  .refine(
    (d) => {
      const sorted = [...d.breaks].sort(
        (a, b) => hhmmToMinutes(a.start) - hhmmToMinutes(b.start),
      );
      for (let i = 1; i < sorted.length; i += 1) {
        if (hhmmToMinutes(sorted[i].start) < hhmmToMinutes(sorted[i - 1].end)) {
          return false;
        }
      }
      return true;
    },
    { message: "breaks must not overlap", path: ["breaks"] },
  );

export type AdminWorkingHours = z.infer<typeof adminWorkingHoursSchema>;

/**
 * Validate a string as an IANA time zone. Prefers the exhaustive
 * `Intl.supportedValuesOf('timeZone')` list; falls back to a `try/catch` on
 * `Intl.DateTimeFormat` for engines that lack `supportedValuesOf`.
 */
export function isValidIanaTimezone(tz: string): boolean {
  if (typeof tz !== "string" || tz.length === 0) return false;
  const intlWithSupport = Intl as typeof Intl & {
    supportedValuesOf?: (key: string) => string[];
  };
  try {
    if (
      typeof intlWithSupport.supportedValuesOf === "function" &&
      intlWithSupport.supportedValuesOf("timeZone").includes(tz)
    ) {
      return true;
    }
  } catch {
    // fall through to the DateTimeFormat probe
  }
  // The supportedValuesOf list omits some legal zones (e.g. "UTC"), so a miss is
  // NOT a rejection — probe with DateTimeFormat, which throws RangeError only for
  // a genuinely unknown zone.
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The shift body WITHOUT a `vaUserId` — the shape a per-VA route where the
 * target is already fixed by the URL path accepts (e.g. the brand-manager
 * editor `PUT /api/brand/team/vas/[vaId]/shift`). Keeping the target OUT of the
 * body is deliberate: the route resolves the VA from the authenticated,
 * server-scoped path segment, so a client can never smuggle a different
 * `vaUserId` past the seat/org fence. Same `timezone` + `workingHours` contract
 * as the admin writer, so both surfaces persist an identical dispatch-safe shape.
 */
export const vaShiftBodySchema = z.object({
  timezone: z
    .string()
    .min(1)
    .refine(isValidIanaTimezone, { message: "invalid IANA time zone" }),
  workingHours: adminWorkingHoursSchema.nullable(),
});

export type VaShiftBody = z.infer<typeof vaShiftBodySchema>;

/**
 * The full admin PUT payload for the VaProfile writer. `workingHours: null`
 * means "use the default 09:00–17:00 shift" (the only legal fallback). Extends
 * {@link vaShiftBodySchema} with the `vaUserId` the admin route carries in its
 * body (the admin editor is not path-scoped to one VA), so the two writers share
 * ONE validation source and can never drift.
 */
export const vaProfilePayloadSchema = vaShiftBodySchema.extend({
  vaUserId: z.string().min(1),
});

export type VaProfilePayload = z.infer<typeof vaProfilePayloadSchema>;

/**
 * Map a validated admin working-hours object to the EXACT JSON persisted into
 * `VaProfile.workingHours`. Omits `undefined` scroll overrides entirely (never
 * writes `0`/`null` — the parser requires positive ints or absence). Returns
 * `null` for the default-hours choice (caller writes `Prisma.DbNull`).
 */
export function toWorkingHoursJson(
  wh: AdminWorkingHours | null,
): Record<string, unknown> | null {
  if (wh == null) return null;
  const out: Record<string, unknown> = {
    start: wh.start,
    end: wh.end,
    breaks: wh.breaks.map((b) => ({ start: b.start, end: b.end })),
  };
  if (wh.prePostScrollMin !== undefined) {
    out.prePostScrollMin = wh.prePostScrollMin;
  }
  if (wh.postPostScrollMin !== undefined) {
    out.postPostScrollMin = wh.postPostScrollMin;
  }
  return out;
}
