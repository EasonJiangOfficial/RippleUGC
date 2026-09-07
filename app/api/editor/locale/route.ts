/**
 * THE EDITOR'S OWN LANGUAGE.
 *
 *   GET   /api/editor/locale — `{ locale, country }` for the acting editor.
 *   PATCH /api/editor/locale — `{ locale }`, the editor's own switch.
 *
 * Owner, 2026-08-27: *"also add a language selector in settings ... that
 * trnaslates everythign to their lagnguage on editing side"*.
 *
 * ⚠️ COUNTRY IS READ HERE AND NEVER WRITTEN HERE. It is asked ONCE, on the
 * application form, and it seeds the language. Letting settings rewrite it
 * would make a stale country silently re-seed a language the editor had
 * already changed on purpose, and the owner was explicit that the default is a
 * starting point: *"the languaeg switcher shoudl set the default language to
 * whatever chioce they select"* — set, once, not enforce.
 *
 * Self-scoped both ways: `requireEditor()` resolves the acting user (so an
 * admin "Log in as <editor>" reads and writes the EDITOR's preference, like
 * every other /editor API), and neither verb accepts a user id from the
 * request body.
 *
 * The column is on `User`, not `EditorProfile` — see the schema docblock. That
 * is why this handler, unlike /api/editor/job-alerts, cannot 404 on a missing
 * profile: the existing editor roster has no profile row and still has to be
 * able to pick a language.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor } from "@/lib/editor/auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { isCountryCode, isLocale } from "@/lib/i18n/locales";

/**
 * ⛔ BOTH HANDLERS PASS `allowIncompleteOnboarding` (2026-09-06). An editor's
 * language and country are asked FOR onboarding, so gating them on finished
 * onboarding 403'd the very cards that collect them (measured: `403
 * /api/editor/locale` on a live /editor/onboarding load). Self-scoped both
 * ways — `userId` is the session's, and the write below is `where: { id: userId }`.
 */
async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { editorLocale: true, editorCountry: true },
  });

  // NULL means "never chose" / "never asked". Both are returned as null and
  // the client resolves them to English, so the two stay distinguishable here
  // even though they render the same.
  return NextResponse.json({
    locale: isLocale(user?.editorLocale) ? user!.editorLocale : null,
    country: isCountryCode(user?.editorCountry) ? user!.editorCountry : null,
  });
}

async function patchHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const body = (await req.json().catch(() => null)) as {
    locale?: unknown;
  } | null;
  if (!isLocale(body?.locale)) {
    return NextResponse.json(
      { error: "locale must be one of the supported languages" },
      { status: 400 },
    );
  }

  await prisma.user.update({
    where: { id: userId },
    data: { editorLocale: body.locale },
  });

  return NextResponse.json({ locale: body.locale });
}

export const GET = routeHandler("editor/locale GET", getHandler);
export const PATCH = routeHandler("editor/locale PATCH", patchHandler);
