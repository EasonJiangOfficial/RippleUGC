"use client";

import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/shadcn/sheet";
import { AdminPersonProfile } from "./AdminPersonProfile";

export function AdminPersonSheet({ person, view, onClose }: {
  person: { id: string; name: string | null; email: string } | null;
  view: "creator" | "editor";
  onClose: () => void;
}) {
  return <Sheet open={person !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent className="w-full gap-5 p-4 sm:max-w-3xl sm:p-6">
      <SheetHeader>
        <SheetTitle>{person?.name || person?.email || "Profile"}</SheetTitle>
        <SheetDescription>{view === "editor" ? "Job history, earnings, payout requests and account" : "Credit usage and UGC deals"}</SheetDescription>
      </SheetHeader>
      {person && <AdminPersonProfile key={`${view}:${person.id}`} userId={person.id} view={view} />}
    </SheetContent>
  </Sheet>;
}
