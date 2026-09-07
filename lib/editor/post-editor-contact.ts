import { prisma } from "@/lib/prisma";
import { isOutAtEditor } from "@/lib/posts/editor-hold";
import { editorDiscordContact } from "@/lib/discord/editor-contact";
import type { AssignedEditorContact } from "./editor-contact-types";

const EDITOR_SELECT = { id: true, name: true, discordUserId: true } as const;
const waiting: AssignedEditorContact = {
  state: "WAITING",
  name: null,
  discordUsername: null,
  discordMention: null,
};

/** Ownership is checked in SQL before reading any participant's Discord data.
 * A pool claim wins over the creator's general named-editor assignment. */
export async function postEditorContacts(
  creatorUserId: string,
  postIds: readonly string[],
): Promise<Map<string, AssignedEditorContact | null>> {
  const contacts = new Map<string, AssignedEditorContact | null>();
  if (!postIds.length) return contacts;
  const posts = await prisma.scheduledPost.findMany({
    where: { userId: creatorUserId, id: { in: [...postIds].slice(0, 200) } },
    select: {
      id: true,
      creativePhase: true,
      editorState: true,
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      editedByUserId: true,
      plannedEditRequests: {
        where: { creatorUserId },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { status: true, editor: { select: EDITOR_SELECT } },
      },
    },
  });
  // Only a real named job may fall back to the creator's current assignment.
  const needsAssignment = posts.some(
    (post) => !post.editedByUserId && isOutAtEditor(post),
  );
  const assignments = needsAssignment
    ? await prisma.editorAssignment.findMany({
        where: { creatorUserId },
        take: 2,
        select: { editor: { select: EDITOR_SELECT } },
      })
    : [];
  const assignment = assignments.length === 1 ? assignments[0] : null;
  const namedEditorIds = [
    ...new Set(
      posts
        .map((post) => post.editedByUserId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const namedEditors = new Map(
    (namedEditorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: namedEditorIds } },
          select: EDITOR_SELECT,
        })
      : []
    ).map((editor) => [editor.id, editor]),
  );
  for (const post of posts) {
    const request = post.plannedEditRequests[0];
    const livePool =
      request &&
      (request.status === "AVAILABLE" || request.status === "CLAIMED");
    const named = isOutAtEditor(post);
    let editor = null;
    if (livePool) editor = request.editor;
    else if (named)
      editor =
        (post.editedByUserId ? namedEditors.get(post.editedByUserId) : null) ??
        assignment?.editor ??
        null;
    else if (request?.status === "DELIVERED") editor = request.editor;
    else if (post.editorState === "DONE" && post.editedByUserId)
      editor = namedEditors.get(post.editedByUserId) ?? null;
    if (editor)
      contacts.set(post.id, {
        state: "ASSIGNED",
        name: editor.name,
        ...(await editorDiscordContact(editor.discordUserId)),
      });
    else contacts.set(post.id, livePool || named ? waiting : null);
  }
  return contacts;
}
