import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { actor, mocks, request, setupMcp, user } from "./mcp-fixture";
import { POST } from "@/app/api/mcp/route";
import { orgTools } from "../tools/org";
import { GET as latestPosts } from "@/app/api/community/creators/[id]/latest-posts/route";
import { executeTool } from "../define-tool";

// List metadata must not load route dependencies or open service connections.
vi.mock("@/app/api/community/creators/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/community/creators/[id]/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/community/creators/[id]/latest-posts/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/community/creators/[id]/top-videos/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/org/members/[creatorId]/posts/[postId]/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/org/members/[creatorId]/daily-targets/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/community/dashboard/route", () => ({ GET: vi.fn() }));

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const names = new Set(orgTools.map(t => t.name));
it("snapshots student published rows with PlatformPost ids", async () => {
  mocks.community.mockResolvedValue({ userId: "coach", communityId: "community", communityName: "Community", error: null });
  vi.mocked(latestPosts).mockResolvedValue(NextResponse.json({ posts: [{ postId: "platform-post-1", platform: "INSTAGRAM" }], total: 1 }));
  const result = await executeTool(orgTools.find(t => t.name === "list_student_posts")!, { studentId: "cm000000000000000000000002" }, await actor("coach"));
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchInlineSnapshot(`
    {
      "nextCursor": null,
      "posts": [
        {
          "caption": "",
          "likes": null,
          "permalink": null,
          "platform": "INSTAGRAM",
          "platformPostId": "platform-post-1",
          "postedAt": null,
          "username": null,
          "views": null,
        },
      ],
      "total": 1,
    }
  `);
});
async function list() {
  const res = await POST(request());
  expect(res.status).toBe(200);
  const body = await res.json();
  return (body.result?.tools ?? []).filter((tool: { name: string }) => names.has(tool.name));
}
it("snapshots all seven coach tools, schemas, hints and OAuth metadata", async () => {
  mocks.creator.mockResolvedValue(false);
  mocks.coach.mockResolvedValue(true);
  expect(await list()).toMatchInlineSnapshot(`
    [
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "List students in your community by name, handle, views or videos.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "cursor": {
              "maxLength": 512,
              "type": "string",
            },
            "limit": {
              "default": 20,
              "maximum": 50,
              "minimum": 1,
              "type": "integer",
            },
            "query": {
              "maxLength": 200,
              "type": "string",
            },
            "sort": {
              "default": "name",
              "enum": [
                "views",
                "videos",
                "name",
              ],
              "type": "string",
            },
          },
          "type": "object",
        },
        "name": "list_students",
        "title": "Community students",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "Get a community student's handles, deals and activity without financial or contact details.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "studentId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
          },
          "required": [
            "studentId",
          ],
          "type": "object",
        },
        "name": "get_student",
        "title": "Student details",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "List a community student's published posts, up to 48 per page.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "cursor": {
              "maxLength": 512,
              "type": "string",
            },
            "dealId": {
              "$ref": "#/properties/studentId",
            },
            "limit": {
              "default": 20,
              "maximum": 48,
              "minimum": 1,
              "type": "integer",
            },
            "studentId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
          },
          "required": [
            "studentId",
          ],
          "type": "object",
        },
        "name": "list_student_posts",
        "title": "Student published posts",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "Rank a community student's videos by engagement or date. Custom ranges require start and end times with offsets.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "cursor": {
              "maxLength": 512,
              "type": "string",
            },
            "dealId": {
              "$ref": "#/properties/studentId",
            },
            "end": {
              "format": "date-time",
              "type": "string",
            },
            "limit": {
              "default": 20,
              "maximum": 50,
              "minimum": 1,
              "type": "integer",
            },
            "range": {
              "default": "all",
              "enum": [
                "day",
                "week",
                "month",
                "all",
                "custom",
              ],
              "type": "string",
            },
            "sort": {
              "default": "views",
              "enum": [
                "views",
                "likes",
                "comments",
                "shares",
                "saves",
                "recent",
              ],
              "type": "string",
            },
            "start": {
              "format": "date-time",
              "type": "string",
            },
            "studentId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
          },
          "required": [
            "studentId",
          ],
          "type": "object",
        },
        "name": "get_student_top_videos",
        "title": "Student top videos",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "Get a community student's post metrics, platform copies and coach feedback.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "postId": {
              "$ref": "#/properties/studentId",
            },
            "studentId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
          },
          "required": [
            "studentId",
            "postId",
          ],
          "type": "object",
        },
        "name": "get_student_post",
        "title": "Student post details",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "Get a community student's daily video targets for a month in YYYY-MM format.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "month": {
              "pattern": "^\\d{4}-(0[1-9]|1[0-2])$",
              "type": "string",
            },
            "studentId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
          },
          "required": [
            "studentId",
          ],
          "type": "object",
        },
        "name": "get_student_daily_targets",
        "title": "Student daily targets",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:read",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": true,
        },
        "description": "Get community member, video and view totals and daily trends.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "window": {
              "default": "30d",
              "enum": [
                "30d",
                "90d",
              ],
              "type": "string",
            },
          },
          "type": "object",
        },
        "name": "get_community_overview",
        "title": "Community overview",
      },
    ]
  `);
});
it.each(["non-leader", "BRAND org"])("has no coach tools for a %s", async kind => {
  mocks.creator.mockResolvedValue(false);
  mocks.coach.mockResolvedValue(false);
  mocks.prisma.user.findUnique.mockResolvedValue({ ...user(), role: kind === "BRAND org" ? "BRAND" : "USER", orgType: "BRAND", isCreatorEnabled: false });
  expect(await list()).toEqual([]);
});
it("registers coach reads for a read-only grant even when the creator plan lapses", async () => {
  mocks.creator.mockResolvedValue(false);
  mocks.coach.mockResolvedValue(true);
  mocks.plan.mockResolvedValue(false);
  const stored = await mocks.prisma.mcpToken.findUnique({});
  stored.grant.scopes = ["ripple:read"];
  expect((await list()).map((t: { name: string }) => t.name).sort()).toEqual([...names].sort());
});
