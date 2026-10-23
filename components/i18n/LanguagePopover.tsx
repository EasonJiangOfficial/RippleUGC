"use client";

/**
 * components/i18n/LanguagePopover.tsx — THE LANGUAGE SWITCHER, AS A REAL POPUP.
 *
 * Owner, 2026-08-31, verbatim: *"for the language selector in the nav bar I
 * like it but have a custom popup selector not a default one, also have it on
 * the landing page nav bar too to translate the landing page"*.
 *
 * ═══ WHY THE NATIVE `<select>` HAD TO GO ══════════════════════════════════
 * A native select paints OS chrome: the platform's own font, its own radius,
 * its own highlight colour. None of that is this product's design language,
 * and no class can reach inside it. The placement was right; the control was
 * the wrong control.
 *
 * ═══ REUSED, NOT WRITTEN ══════════════════════════════════════════════════
 * `components/shadcn/dropdown-menu.tsx` (Radix `@radix-ui/react-dropdown-menu`)
 * is already in the tree and already styled to the token scale. Its
 * `RadioGroup`/`RadioItem` pair is EXACTLY this control: one choice out of
 * five, with `role="menuitemradio"` and `aria-checked` written by the
 * primitive. A fifth bespoke dropdown would have had to re-earn all of:
 *
 *   · open/close from the keyboard (Enter, Space, ArrowDown on the trigger)
 *   · Arrow keys and Home/End between options, with a roving tabindex
 *   · type-ahead ("ba" jumps to Bahasa Indonesia)
 *   · Escape closes AND returns focus to the trigger; so does a click outside
 *   · a focus trap while open, and `aria-expanded` on the trigger
 *   · a PORTAL, so the sidebar's `overflow-y-auto` cannot clip the list
 *
 * All of that is Radix's, for free, and the portal is the specific reason this
 * works in the sidebar footer where a plain absolutely-positioned div would be
 * cut off by the rail.
 *
 * ═══ ONE CONTROL, TWO MOUNTS, ONE STATE ═══════════════════════════════════
 * The editor rail (`EditorLanguageSelect`) and the landing nav both render
 * THIS. Both read `useEditorLocale()` and call the same `setLocale`, as does
 * `components/settings/EditorLanguageCard.tsx`. Three places to change the
 * language, one place the language lives.
 *
 * ═══ URDU ═════════════════════════════════════════════════════════════════
 * `dir` is handed to the Radix root so the portalled content mirrors with the
 * page, and the check indicator is moved to the INLINE START (`ps-8`/`start-2`
 * over shadcn's physical `pl-8`/`left-2`) so it sits before the endonym in
 * both directions. `cn()` is tailwind-merge and knows `ps` supersedes `pl`.
 */
import { ChevronDown, Languages } from "lucide-react";
import { cn } from "@/lib/utils";
import { LOCALE_LIST, type Locale } from "@/lib/i18n/locales";
import { hasTranslations } from "@/lib/i18n/catalogue";
import { useEditorLocale, useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";

export interface LanguagePopoverProps {
  className?: string;
  /**
   * Which way the list opens. The sidebar footer is at the BOTTOM of the rail,
   * so its list has to go up; a top nav bar's has to go down.
   */
  side?: "top" | "bottom";
  align?: "start" | "end";
  /** `data-testid` on the trigger, so each mount is addressable on its own. */
  testId?: string;
  /**
   * The trigger's own skin. The editor rail is on the themed surface; the
   * landing nav is on white and matches the nav's own 13px grey links.
   */
  triggerClassName?: string;
}

export function LanguagePopover({
  className,
  side = "top",
  align = "start",
  testId = "language-popover-trigger",
  triggerClassName,
}: LanguagePopoverProps) {
  const { locale, dir, loading, setLocale } = useEditorLocale();
  const t = useEditorT("workspace");
  const current = LOCALE_LIST.find((l) => l.code === locale) ?? LOCALE_LIST[0];

  return (
    <DropdownMenu dir={dir}>
      <DropdownMenuTrigger
        type="button"
        disabled={loading}
        data-testid={testId}
        // The trigger has to SAY what it is and what it currently holds:
        // "Language, English". The visible endonym alone reads as a bare word.
        aria-label={`${t("settings.language.rowLabel")}: ${current.englishName}`}
        title={current.englishName}
        className={cn(
          "group flex min-w-0 items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-control text-themed-muted transition-colors duration-state ease-state hover:border-themed hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50 data-[state=open]:bg-[var(--surface-hover)] data-[state=open]:text-themed",
          triggerClassName,
          className,
        )}
      >
        <Languages className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-start">
          {current.endonym}
        </span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 transition-transform duration-state ease-state group-data-[state=open]:rotate-180"
          aria-hidden="true"
        />
      </DropdownMenuTrigger>

      <DropdownMenuContent
        side={side}
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className="min-w-[11rem]"
        data-testid="language-popover-content"
      >
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(next) => void setLocale(next as Locale)}
        >
          {LOCALE_LIST.map((l) => {
            const ready = hasTranslations(l.code);
            return (
              <DropdownMenuRadioItem
                key={l.code}
                value={l.code}
                disabled={!ready}
                title={l.englishName}
                aria-label={l.englishName}
                data-testid={`language-popover-option-${l.code}`}
                // `ps-8 pe-2` supersedes shadcn's physical `pl-8 pr-2` through
                // tailwind-merge. The tick itself is an absolutely positioned
                // child of that primitive, out of merge's reach, so it gets an
                // `inset-inline-start` alongside its `left`: an over-constrained
                // absolute box IGNORES `left` under `direction: rtl`, so the one
                // that survives is the correct one in each direction.
                className="ps-8 pe-2 [&>span:first-of-type]:start-2"
              >
                {ready
                  ? l.endonym
                  : t("settings.language.notReady", { language: l.endonym })}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

