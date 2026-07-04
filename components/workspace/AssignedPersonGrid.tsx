"use client";

import { motion } from "framer-motion";
import {
  AssignedPersonCard,
  type AssignedPersonCardProps,
} from "./AssignedPersonCard";

export interface AssignedPersonGridProps {
  people: AssignedPersonCardProps[];
  emptyIcon?: React.ReactNode;
  emptyTitle: string;
  emptyDescription: string;
}

export function AssignedPersonGrid({
  people,
  emptyIcon,
  emptyTitle,
  emptyDescription,
}: AssignedPersonGridProps) {
  if (people.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[var(--glass-border)] py-12 text-center">
        {emptyIcon}
        <div>
          <p className="text-base font-semibold text-themed">{emptyTitle}</p>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            {emptyDescription}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 lg:grid-cols-3">
      {people.map((person, i) => (
        <motion.div
          key={person.id}
          className="h-full"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: i * 0.05 }}
        >
          <AssignedPersonCard {...person} />
        </motion.div>
      ))}
    </div>
  );
}
