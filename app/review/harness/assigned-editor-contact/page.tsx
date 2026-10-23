import { notFound } from "next/navigation";
import { AssignedEditorContact } from "@/components/editing/AssignedEditorContact";

export default function AssignedEditorContactHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  const states = [
    {
      title: "Product demo · Editing",
      contact: {
        state: "ASSIGNED" as const,
        name: "Alex",
        discordUsername: "alex.editor",
        discordMention: "<@100000000000000011>",
      },
    },
    {
      title: "Morning routine · Editing",
      contact: {
        state: "ASSIGNED" as const,
        name: "An editor with a long display name",
        discordUsername: "editor.with.a.long.discord.name",
        discordMention: "<@100000000000000012>",
      },
    },
    {
      title: "New campaign · Editing",
      contact: {
        state: "WAITING" as const,
        name: null,
        discordUsername: null,
        discordMention: null,
      },
    },
    {
      title: "Weekly recap · Editing",
      contact: {
        state: "ASSIGNED" as const,
        name: "Sam",
        discordUsername: null,
        discordMention: null,
      },
    },
  ];
  return (
    <main className="min-h-screen bg-[var(--background)] p-4 sm:p-8">
      <div className="mx-auto max-w-3xl space-y-3">
        <h1 className="mb-5 text-xl font-semibold text-themed">Editing</h1>
        {states.map(({ title, contact }) => (
          <section
            key={title}
            className="space-y-3 rounded-xl border border-themed bg-[var(--surface)] p-4"
          >
            <h2 className="text-sm font-medium text-themed">{title}</h2>
            <AssignedEditorContact contact={contact} />
          </section>
        ))}
      </div>
    </main>
  );
}
