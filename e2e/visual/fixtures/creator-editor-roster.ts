/**
 * Fixture for the /settings editor-roster visual harness.
 *
 * Mirrors GET /api/creator/editors?period=30d. Both editors are spelled out
 * so the capture shows the success chip ("Assigned to you") and the warning
 * queue count ("2 yours") in one frame — the two tokens this surface exists
 * to prove.
 */
export const POPULATED_ROSTER = {
  orgs: [
    {
      orgId: "org-1",
      orgName: "Acme Studio",
      preferredEditorUserId: "ed-1",
      editors: [
        {
          userId: "ed-1",
          name: "Ada Editor",
          email: "ada@example.com",
          pendingEdits: 4,
          yourPendingEdits: 2,
          avgEditMs: 1_800_000,
          assignedToYou: true,
        },
        {
          userId: "ed-2",
          name: null,
          email: "sam@example.com",
          pendingEdits: 1,
          yourPendingEdits: 0,
          avgEditMs: null,
          assignedToYou: false,
        },
      ],
    },
  ],
};
