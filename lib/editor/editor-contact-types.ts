/** Creator-facing identity of the editor participating in one editing job. */
export interface AssignedEditorContact {
  state: "WAITING" | "ASSIGNED";
  name: string | null;
  discordUsername: string | null;
  discordMention: string | null;
}
