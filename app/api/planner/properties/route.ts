import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import {
  defaultPlannerConfig,
  plannerConfigSchema,
  prunePropertyValues,
  validatePropertyValue,
  type RowValues,
  type PlannerProperty,
} from "@/lib/planner/properties";

const mutationSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("configure"),
      revision: z.number().int().nonnegative(),
      config: plannerConfigSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("value"),
      revision: z.number().int().nonnegative(),
      postId: z.string().min(1).max(128),
      propertyId: z.string().uuid(),
      value: z.unknown(),
    })
    .strict(),
]);
class Conflict extends Error {}
class Invalid extends Error {}

function checkedValue(property: PlannerProperty, input: unknown) {
  try {
    return validatePropertyValue(property, input);
  } catch (error) {
    throw new Invalid("Invalid property value");
  }
}

async function identity() {
  const result = await resolveActingUserId();
  if (result.error) return { error: result.error, userId: null };
  // Personal metadata may mention other clients. Read-only brand/community
  // impersonation must not gain access to this creator-wide document.
  if (result.impersonating)
    return {
      error: NextResponse.json(
        { error: "Planner properties are private to the creator" },
        { status: 403 },
      ),
      userId: null,
    };
  return { error: null, userId: result.actingUserId! };
}

export async function GET(req: NextRequest) {
  const auth = await identity();
  if (auth.error) return auth.error;
  const ids = req.nextUrl.searchParams.getAll("postId");
  if (ids.length > 200 || ids.some((id) => id.length > 128))
    return NextResponse.json({ error: "Invalid row request" }, { status: 400 });
  // A transaction supplies one configuration revision and matching values.
  const data = await prisma.$transaction(
    async (tx) => {
      const document = await tx.plannerConfiguration.findUnique({
        where: { userId: auth.userId },
      });
      const config = document
        ? plannerConfigSchema.parse(document.config)
        : defaultPlannerConfig();
      const rows = ids.length
        ? await tx.plannerRowValues.findMany({
            where: {
              userId: auth.userId,
              postId: { in: ids },
              post: { userId: auth.userId },
            },
            select: { postId: true, values: true },
          })
        : [];
      return {
        revision: document?.revision ?? 0,
        config,
        values: Object.fromEntries(
          rows.map((row) => [
            row.postId,
            prunePropertyValues(config.properties, row.values as RowValues),
          ]),
        ),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  return NextResponse.json(data, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await identity();
  if (auth.error) return auth.error;
  const raw = await req.text();
  if (raw.length > 300_000)
    return NextResponse.json(
      { error: "Properties request too large" },
      { status: 413 },
    );
  let input: z.infer<typeof mutationSchema>;
  try {
    input = mutationSchema.parse(JSON.parse(raw));
  } catch {
    return NextResponse.json(
      { error: "Invalid properties request" },
      { status: 400 },
    );
  }
  try {
    const data = await prisma.$transaction(async (tx) => {
      await tx.plannerConfiguration.upsert({
        where: { userId: auth.userId },
        create: { userId: auth.userId, config: defaultPlannerConfig() },
        update: {},
      });
      // Serializes definition/value changes for this creator. A stale tab gets
      // 409 rather than overwriting a newer edit or reviving a deleted tag.
      const claimed = await tx.plannerConfiguration.updateMany({
        where: { userId: auth.userId, revision: input.revision },
        data: { revision: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new Conflict();
      const document = await tx.plannerConfiguration.findUniqueOrThrow({
        where: { userId: auth.userId },
      });
      const previous = plannerConfigSchema.parse(document.config);
      if (input.action === "configure") {
        // Type conversion is intentionally not implicit/data-destructive.
        for (const property of input.config.properties) {
          const old = previous.properties.find((p) => p.id === property.id);
          if (old && old.type !== property.type)
            throw new Invalid("Create a new property to use another type");
        }
        await tx.plannerConfiguration.update({
          where: { userId: auth.userId },
          data: { config: input.config },
        });
        const needsCleanup = previous.properties.some((old) => {
          const next = input.config.properties.find((p) => p.id === old.id);
          return (
            !next ||
            old.options.some(
              (option) =>
                !next.options.some((candidate) => candidate.id === option.id),
            )
          );
        });
        const rows = needsCleanup
          ? await tx.plannerRowValues.findMany({
              where: { userId: auth.userId },
              select: { postId: true, values: true },
            })
          : [];
        for (const row of rows) {
          const values = prunePropertyValues(
            input.config.properties,
            row.values as RowValues,
          );
          if (JSON.stringify(values) !== JSON.stringify(row.values))
            await tx.plannerRowValues.update({
              where: { postId: row.postId },
              data: { values: values as Prisma.InputJsonObject },
            });
        }
        return { revision: document.revision, config: input.config };
      }
      const post = await tx.scheduledPost.findFirst({
        where: { id: input.postId, userId: auth.userId },
        select: { id: true },
      });
      if (!post) throw new Invalid("Row not available");
      const property = previous.properties.find(
        (p) => p.id === input.propertyId,
      );
      if (!property) throw new Invalid("Property not available");
      const value = checkedValue(property, input.value);
      const row = await tx.plannerRowValues.findUnique({
        where: { postId: post.id },
      });
      const values = {
        ...prunePropertyValues(
          previous.properties,
          (row?.values ?? {}) as RowValues,
        ),
        [property.id]: value,
      } as Prisma.InputJsonObject;
      await tx.plannerRowValues.upsert({
        where: { postId: post.id },
        create: { postId: post.id, userId: auth.userId, values },
        update: { values },
      });
      return {
        revision: document.revision,
        config: previous,
        postId: post.id,
        values,
      };
    });
    return NextResponse.json(data);
  } catch (error) {
    if (
      error instanceof Conflict ||
      (error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2002", "P2034"].includes(error.code))
    )
      return NextResponse.json(
        {
          error:
            "Planner changed in another tab. Reload properties and try again.",
        },
        { status: 409 },
      );
    if (error instanceof Invalid)
      return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
