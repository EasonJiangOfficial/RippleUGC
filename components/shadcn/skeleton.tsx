import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign. `bg-primary/10` compiled to ZERO CSS (Tailwind
 * 3.4 cannot put an opacity modifier on a var-backed colour), so skeletons
 * rendered as invisible boxes. Now the interaction tint plus `.skeleton-shimmer`,
 * the system's one loading texture — which also honours
 * prefers-reduced-motion, where `animate-pulse` did not.
 */
function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "skeleton-shimmer rounded-md bg-[var(--surface-hover)]",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
