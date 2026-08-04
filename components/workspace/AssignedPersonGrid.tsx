"use client";
import { EmptyState } from "@/components/ui/EmptyState";
import { AssignedPersonCard, type AssignedPersonCardProps } from "./AssignedPersonCard";

export interface AssignedPersonGridProps {
  people: AssignedPersonCardProps[];
  emptyIcon?: React.ReactNode;
  emptyTitle: string;
  emptyDescription: string;
}

/**
 * `components/ui/EmptyState` takes an icon COMPONENT; this prop has always
 * taken a rendered element, and two of its four call sites belong to another
 * unit. Bridging is three lines; churning their files is a merge conflict.
 * The span supplies the display surface's own muted tint for callers that do
 * not hardcode one.
 */
function nodeIcon(node: React.ReactNode) {
  return function EmptyIcon() {
    return <span className="mb-5 inline-flex text-[var(--loud-muted)]">{node}</span>;
  };
}

export function AssignedPersonGrid({ people, emptyIcon, emptyTitle, emptyDescription }: AssignedPersonGridProps) {
  if (people.length === 0) {
    return (
      <EmptyState
        icon={emptyIcon ? nodeIcon(emptyIcon) : undefined}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }
  return (
    <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 lg:grid-cols-3">
      {people.map((person) => (
        <AssignedPersonCard key={person.id} {...person} />
      ))}
    </div>
  );
}
