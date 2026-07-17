"use client"

import { Toaster as Sonner } from "sonner"

import { useTheme } from "@/lib/theme-context"

type ToasterProps = React.ComponentProps<typeof Sonner>

// Wired to the app's own class-based theme context (@/lib/theme-context)
// rather than next-themes — the app already ships a ThemeProvider, so we
// reuse it (minimize-stack) and keep sonner following the .dark class.
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton:
            "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
