"use client";

/**
 * SettingsCardHeader — the ONE header every settings card wears.
 *
 * WHY. Two vocabularies were live on the same page. The Creator facet had been
 * through the Linear pass (a neutral icon well, `text-body-sm font-medium`, no
 * rule under the title); the Brand and Community facets had not (a raw
 * `text-blue-500 dark:text-blue-400` glyph, `text-base font-semibold`, and a
 * `mb-6 pb-4 border-b` that spent 40px per card on a divider the card's own
 * hairline already draws). Switching tabs changed design system. That is what
 * the owner meant by "a lot of this stuff doesn't look like it adheres to the
 * new design language", and it is not fixable one card at a time.
 *
 * SO THE HEADER IS A COMPONENT. A card names its title, its icon and (when the
 * icon stands for one of the seven meanings) what the icon MEANS. It never
 * picks a colour, a weight, a size or a margin. Those live here, once.
 *
 * ICON COLOUR. `meaning` routes through MeaningIcon, i.e. through
 * lib/design/icon-meaning.ts, which is the only file allowed to name an
 * `--icon-` token. Most settings icons take NO meaning and stay neutral, on
 * purpose: NOTION-LAYER.md rules that colouring every icon is the same as
 * colouring none. Colour goes on the icons that identify a SUBJECT you would
 * scan for — money, people, content, brand. Visibility, sidebar items and
 * appearance are settings ABOUT the interface, not subjects in it, so their
 * glyphs stay `--text-muted` inside a neutral well.
 *
 * DENSITY. The well is 28px, matching MeaningIcon's tile and the compact
 * panels — down from the 40px well the Creator facet used, so this pass makes
 * every card shorter. `mb-4`, and no divider: the card's own hairline is the
 * separation, and a second line 16px inside the first is noise.
 */

import type { ComponentType, ReactNode, SVGProps } from "react";

import { MeaningIcon } from "@/components/ui/MeaningIcon";
import type { IconMeaning } from "@/lib/design/icon-meaning";
import { cn } from "@/lib/utils";

type LucideLike = ComponentType<SVGProps<SVGSVGElement>>;

export function SettingsCardHeader({
  icon: Icon,
  meaning,
  title,
  description,
  action,
  tone = "default",
  className,
}: {
  icon: LucideLike;
  /** One of the seven meanings, when the icon stands for a subject. */
  meaning?: IconMeaning;
  title: string;
  description?: ReactNode;
  /** Right-aligned slot: an owner-only badge, a shortcut link. */
  action?: ReactNode;
  /**
   * `danger` is for the one card per page whose action cannot be undone. It is
   * the only tone that colours the title, and it uses the semantic token — an
   * accent hue must never stand in for a status.
   */
  tone?: "default" | "danger";
  className?: string;
}) {
  const danger = tone === "danger";

  return (
    <div className={cn("mb-4 flex items-start gap-2.5", className)}>
      {danger ? (
        <span
          aria-hidden="true"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,var(--surface))]"
          style={{ color: "var(--color-danger)" }}
        >
          <Icon width={16} height={16} />
        </span>
      ) : meaning ? (
        <MeaningIcon meaning={meaning} icon={Icon} tile />
      ) : (
        <span
          aria-hidden="true"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted"
        >
          <Icon width={16} height={16} />
        </span>
      )}

      <div className="min-w-0 flex-1">
        <h2
          className={cn(
            "text-body-sm font-medium",
            danger ? "text-[var(--color-danger)]" : "text-themed",
          )}
        >
          {title}
        </h2>
        {description && (
          <p className="mt-0.5 text-caption text-themed-muted">{description}</p>
        )}
      </div>

      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
