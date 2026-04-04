import { prisma } from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";

interface ExtensionUser {
  id: string;
  plan: string;
  name: string | null;
  email: string;
}

interface AuthSuccess {
  userId: string;
  user: ExtensionUser;
  error: null;
}

interface AuthFailure {
  userId: null;
  user: null;
  error: NextResponse;
}

export async function requireExtensionAuth(
  req: NextRequest
): Promise<AuthSuccess | AuthFailure> {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return {
      userId: null,
      user: null,
      error: NextResponse.json(
        { error: "Missing API key" },
        { status: 401 }
      ),
    };
  }

  const apiKey = authHeader.slice(7);
  if (!apiKey) {
    return {
      userId: null,
      user: null,
      error: NextResponse.json(
        { error: "Missing API key" },
        { status: 401 }
      ),
    };
  }

  const user = await prisma.user.findFirst({
    where: { extensionApiKey: apiKey },
    select: { id: true, plan: true, name: true, email: true },
  });

  if (!user) {
    return {
      userId: null,
      user: null,
      error: NextResponse.json(
        { error: "Invalid API key" },
        { status: 401 }
      ),
    };
  }

  if (user.plan !== "PRO") {
    return {
      userId: null,
      user: null,
      error: NextResponse.json(
        { error: "Engagement bot requires Pro plan" },
        { status: 403 }
      ),
    };
  }

  return { userId: user.id, user, error: null };
}
