/**
 * lib/va/shift-profile.ts — the VaProfile shift contract shared by the two
 * writers/readers of `VaProfile.workingHours`:
 *
 *   - GET  /api/va/profile                     (the VA's own read-only hours card)
 *   - PUT  /api/brand/team/vas/[vaId]/shift    (the brand-manager shift editor)
 *
 * Two schemas on purpose:
 *   - {@link adminWorkingHoursSchema} is the WRITE contract. It adds the
 *     hard refinements a human editor must be told about up front (break inside
 *     the shift, breaks non-overlapping) rather than having them silently
 *     clamped.
 *   - the internal lenient parser behind {@link buildShiftProfile} is the READ
 *     contract. `workingHours: null` is the ONLY legal fallback (default
 *     09:00–17:00). A PRESENT-but-MALFORMED value THROWS rather than falling
 *     back, so a misconfiguration surfaces instead of being scheduled around.
 *
 * All times are "HH:MM" 24h STRINGS on the wire, minutes-from-midnight in the
 * resolved profile. `timezone` is a separate column, never inside workingHours.
 */
import { z } from "zod";
import {
  VA_MIN_GAP,
  WARMUP_PRE,
  WARMUP_POST,
  type VaShiftProfile,
} from "@/lib/va/schedule";

const DEFAULT_TIMEZONE = "America/Los_Angeles";
const DEFAULT_SHIFT_START_MIN = 9 * 60; // 09:00
const DEFAULT_SHIFT_END_MIN = 17 * 60; // 17:00

/** HH:MM (24h), 00:00–23:59. */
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

/** The WRITE contract: shape + the refinements the lenient reader omits. */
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
 * The shift body for a route whose target VA is already fixed by the URL path
 * (`PUT /api/brand/team/vas/[vaId]/shift`). Keeping the target OUT of the body
 * is deliberate: the route resolves the VA from the authenticated, server-scoped
 * path segment, so a client can never smuggle a different `vaUserId` past the
 * seat/org fence.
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
 * Map a validated working-hours object to the EXACT JSON persisted into
 * `VaProfile.workingHours`. Omits `undefined` scroll overrides entirely (never
 * writes `0`/`null` — the reader requires positive ints or absence). Returns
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

/** The READ contract — lenient about break placement, strict about shape. */
const workingHoursSchema = z
  .object({
    start: HHMM,
    end: HHMM,
    breaks: z
      .array(z.object({ start: HHMM, end: HHMM }))
      .optional()
      .default([]),
    prePostScrollMin: z.number().int().positive().optional(),
    postPostScrollMin: z.number().int().positive().optional(),
  })
  .refine((d) => hhmmToMinutes(d.start) < hhmmToMinutes(d.end), {
    message: "shift start must precede shift end",
  });

/**
 * Build the VaShiftProfile from a PRESENT VaProfile row.
 *
 * `workingHours: null` is the ONLY allowed fallback: a configured VA that
 * intentionally uses the global/default 09:00–17:00 shift (warmup PRE 10 /
 * POST 5). A PRESENT-but-MALFORMED `workingHours` JSON (bad shape, start >= end,
 * or an out-of-range HH:MM like "25:00") is a real misconfiguration and THROWS
 * rather than falling back.
 */
export function buildShiftProfile(row: {
  timezone: string;
  workingHours: unknown;
}): VaShiftProfile {
  const timezone = row.timezone ?? DEFAULT_TIMEZONE;

  // Only null → default hours. Do NOT default on a malformed value.
  if (row.workingHours == null) {
    return {
      timezone,
      shiftStartMin: DEFAULT_SHIFT_START_MIN,
      shiftEndMin: DEFAULT_SHIFT_END_MIN,
      breaks: [],
      vaMinGapMin: VA_MIN_GAP,
      warmupPreMin: WARMUP_PRE,
      warmupPostMin: WARMUP_POST,
    };
  }

  const parsed = workingHoursSchema.safeParse(row.workingHours);
  if (!parsed.success) {
    throw new Error(
      `malformed VaProfile.workingHours: ${parsed.error.issues
        .map((i) => i.message)
        .join("; ")}`,
    );
  }

  const wh = parsed.data;
  return {
    timezone,
    shiftStartMin: hhmmToMinutes(wh.start),
    shiftEndMin: hhmmToMinutes(wh.end),
    breaks: wh.breaks.map((b) => ({
      startMin: hhmmToMinutes(b.start),
      endMin: hhmmToMinutes(b.end),
    })),
    vaMinGapMin: VA_MIN_GAP,
    warmupPreMin: wh.prePostScrollMin ?? WARMUP_PRE,
    warmupPostMin: wh.postPostScrollMin ?? WARMUP_POST,
  };
}
