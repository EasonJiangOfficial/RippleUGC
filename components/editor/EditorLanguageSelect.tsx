"use client";

/**
 * components/editor/EditorLanguageSelect.tsx — THE LANGUAGE SWITCHER, IN THE
 * EDITOR NAV.
 *
 * Owner: *"Make sure there's a language selector in the nav bar or something on
 * the editor route."* and *"A lot of these editors are going to be from
 * Pakistan, India, and Indonesia."*
 *
 * ═══ WHY THE SETTINGS CARD WAS NOT ENOUGH ══════════════════════════════════
 * `components/settings/EditorLanguageCard.tsx` has done this job since
 * 2026-08-27, and it works — but it lives at `/editor/settings`, which is the
 * FIRST entry of the account menu, behind an avatar, on a page reached by
 * reading the English word "Settings". Somebody who cannot read English cannot
 * navigate an English nav to find the control that stops the nav being in
 * English. The fix is not a better Settings page; it is putting the control on
 * the first screen.
 *
 * ═══ BOTH SURVIVE, AND THERE IS STILL ONE SOURCE OF TRUTH ══════════════════
 * The Settings card is NOT deleted. Both it and this render the same
 * `useEditorLocale()` context and call the same `setLocale`, so they cannot
 * disagree: change the language here and the Settings select is already
 * showing the new value when you open it.
 *
 * ═══ THIS FILE IS NOW A PLACEMENT, NOT A CONTROL ═══════════════════════════
 * ⚠️ 2026-08-31: the native `<select>` that used to live here is gone. Owner:
 * *"for the language selector in the nav bar I like it but have a custom popup
 * selector not a default one"*. The control moved to
 * `components/i18n/LanguagePopover.tsx`, which the LANDING NAV mounts as well;
 * what is left here is where it sits and which way its list opens.
 *
 * `side="top"`: this renders in the sidebar FOOTER, at the bottom of the rail,
 * so a list opening downwards would be off-screen. The Radix content is
 * PORTALLED, so unlike an absolutely positioned menu it is not clipped by the
 * rail's `overflow-y-auto` — which is what made the native popup acceptable
 * before and is now handled properly instead of avoided.
 *
 * ⚠️ IT STILL DOES NOT TAKE A `collapsed` PROP. On the 64px icon rail the
 * TRIGGER truncates ("Bahasa Indonesia" does not fit); the open list is
 * portalled at its own width, so every option stays readable in full. A second
 * rail-only rendering would be a second thing to keep right in Urdu for a
 * state the reader has to opt into on desktop.
 */
import { LanguagePopover } from "@/components/i18n/LanguagePopover";

export function EditorLanguageSelect({ className }: { className?: string }) {
  return (
    <div
      className="flex min-w-0 items-center"
      data-testid="editor-language-select-nav"
    >
      <LanguagePopover
        side="top"
        align="start"
        testId="editor-nav-language-select"
        className={className}
        triggerClassName="w-full"
      />
    </div>
  );
}
