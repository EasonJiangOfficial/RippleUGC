import { NextResponse } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { postEditorContacts } from "@/lib/editor/post-editor-contact";

export const GET = routeHandler(
  "posts/[id]/editor-contact GET",
  async (_req, ctx: { params: Promise<{ id: string }> }) => {
    const { userId, error } = await requireCreatorWithPlan();
    if (error) return error;
    const { id } = await ctx.params;
    const contacts = await postEditorContacts(userId!, [id]);
    if (!contacts.has(id))
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    return NextResponse.json(
      { editorContact: contacts.get(id) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
);
