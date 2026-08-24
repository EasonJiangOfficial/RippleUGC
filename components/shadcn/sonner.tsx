"use client"

import { Toaster as Sonner } from "sonner"

import { useTheme } from "@/lib/theme-context"

type ToasterProps = React.ComponentProps<typeof Sonner>

// Wired to the app's own class-based theme context (@/lib/theme-context)
// rather than next-themes — the app already ships a ThemeProvider, so we
// reuse it (minimize-stack) and keep sonner following the .dark class.
//
// RIPPLE x LINEAR redesign: a toast genuinely floats, so it is the overlay
// recipe (opaque surface, hairline, --shadow-overlay via .overlay-shadow) at
// card radius, with 13px text. `shadow-lg` was a generic grey shadow that did
// not track the theme.
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast overlay-shadow group-[.toaster]:rounded-xl group-[.toaster]:border-[var(--glass-border)] group-[.toaster]:bg-[var(--surface)] group-[.toaster]:text-[13px] group-[.toaster]:text-foreground",
          title: "group-[.toast]:font-medium",
          description: "group-[.toast]:text-[13px] group-[.toast]:text-[var(--text-muted)]",
          actionButton:
            "group-[.toast]:rounded-md group-[.toast]:bg-primary group-[.toast]:text-[12px] group-[.toast]:font-medium group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:rounded-md group-[.toast]:border group-[.toast]:border-[var(--border-strong)] group-[.toast]:bg-transparent group-[.toast]:text-[12px] group-[.toast]:text-[var(--text-body)]",
          // Colour the ICON, not the whole toast: the plate stays neutral
          // (spec 6) and the state reads from the one glyph.
          error: "[&_[data-icon]]:text-[var(--color-danger)]",
          success: "[&_[data-icon]]:text-[var(--color-success)]",
          warning: "[&_[data-icon]]:text-[var(--color-warning)]",
          info: "[&_[data-icon]]:text-[var(--link)]",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
