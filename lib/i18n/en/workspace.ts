/**
 * ENGLISH — the `workspace` namespace: becoming an editor and living in the
 * shell. The application, onboarding, orgs, the creator folder view, the nav
 * and settings.
 *
 * OWNED BY GROUP 4 of the editor-translation split. Files in this namespace:
 *   components/editor/EditorApplicationForm.tsx    (~40 strings)
 *   components/editor/DriveFoldersCard.tsx         (~24)
 *   components/editor/EditorOrgsView.tsx           (~22)
 *   components/editor/BecomeEditorCard.tsx         (~18)
 *   components/editor/EditorOnboardingView.tsx     (~18)
 *   app/editor/[creatorId]/page.tsx                (~12)
 *   app/editor/onboarding/page.tsx                 (~11)
 *   app/editor/layout.tsx                          (~9)
 *   components/editor/EditorApplicationSummary.tsx (~7)
 *   components/editor/EditorSettingsView.tsx       (~3)
 *   app/editor/course/page.tsx                     (~2)
 *   app/editor/page.tsx                            (~1)
 *   app/editor/roadmap/page.tsx                    (~1)
 *   app/editor/dashboard/page.tsx                  (0)
 *   app/editor/orgs/page.tsx                       (0)
 *   app/editor/resources/page.tsx                  (0)
 *   app/editor/settings/page.tsx                   (0)
 *
 * ⚠️ THE APPLICATION IS READ BEFORE ANY LOCALE IS KNOWN. An applicant has no
 * `User.editorLocale` yet, so EditorApplicationForm / BecomeEditorCard /
 * EditorApplicationSummary render in English by definition. Extract their
 * strings for completeness; do not expect a translation to show there.
 * EditorApplicationSummary is ALSO mounted in the ADMIN screen
 * (app/admin/components/AdminEditorsTab.tsx), which must stay English.
 *
 * ⛔ NEVER TRANSLATE: Ripple, Discord, Drive, Google, the country names in
 * lib/i18n/locales.ts, the language endonyms, any `data-testid` value, and any
 * string asserted verbatim by app/editor/__tests__/layout-shell.component.test.tsx.
 *
 * Phase 2 fills this. A flat Record<string, string>.
 */
import type { Namespace } from "../catalogue";

export const workspace = {} satisfies Namespace;
