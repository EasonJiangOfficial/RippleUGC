import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mocks, request, setupMcp, call } from "./mcp-fixture";
vi.mock("@/app/api/posts/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/posts/[id]/route", () => ({ GET: vi.fn(), PATCH: vi.fn() }));
vi.mock("@/app/api/posts/[id]/self-approve/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/posts/batch-plan/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/accounts/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/videos/import/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/videos/presign/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/accounts/[id]/tiktok-creator-info/route", () => ({ GET: vi.fn() }));
import { POST } from "@/app/api/mcp/route";
import { WRITE_TOOL_NAMES } from "../auth";

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const writeList = async () => {
  const result = await POST(request());
  expect(result.status).toBe(200);
  return ((await result.json()).result?.tools ?? []).filter((tool: { name: string }) => WRITE_TOOL_NAMES.has(tool.name));
};
it("snapshots creator write tools including titles, hints, scopes and input schemas", async () => {
  expect(await writeList()).toMatchInlineSnapshot(`
    [
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "Schedule your uploaded video at least 15 minutes ahead. To post for a deal, pass dealId: leave accountIds out to post to every account on that deal that can post now, or pass platforms to pick some. Accounts must be on the deal; an account on a deal needs that dealId. Ask the user for YouTube madeForKids. For each TikTok account, call get_tiktok_posting_options and send a tiktok entry with the user's own choices; never choose them.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "accountIds": {
              "items": {
                "maxLength": 40,
                "pattern": "^[cC][^\\s-]{8,}$",
                "type": "string",
              },
              "maxItems": 10,
              "minItems": 1,
              "type": "array",
            },
            "caption": {
              "maxLength": 2200,
              "type": "string",
            },
            "dealId": {
              "$ref": "#/properties/accountIds/items",
            },
            "firstComment": {
              "$ref": "#/properties/caption",
            },
            "hashtags": {
              "$ref": "#/properties/caption",
            },
            "idempotencyKey": {
              "maxLength": 64,
              "type": "string",
            },
            "instagram": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/accountIds/items",
                  },
                  "trialReel": {
                    "type": "boolean",
                  },
                  "trialReelType": {
                    "enum": [
                      "manual",
                      "performance",
                    ],
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "trialReel",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "platforms": {
              "items": {
                "enum": [
                  "INSTAGRAM",
                  "TIKTOK",
                  "YOUTUBE",
                  "FACEBOOK",
                ],
                "type": "string",
              },
              "maxItems": 4,
              "minItems": 1,
              "type": "array",
            },
            "postNow": {
              "not": {},
            },
            "requireMyApproval": {
              "const": true,
              "type": "boolean",
            },
            "scheduledAt": {
              "format": "date-time",
              "type": "string",
            },
            "tiktok": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/accountIds/items",
                  },
                  "allowComment": {
                    "type": "boolean",
                  },
                  "allowDuet": {
                    "type": "boolean",
                  },
                  "allowStitch": {
                    "type": "boolean",
                  },
                  "disclosureEnabled": {
                    "type": "boolean",
                  },
                  "isBrandOrganic": {
                    "type": "boolean",
                  },
                  "isBrandedContent": {
                    "type": "boolean",
                  },
                  "privacyLevel": {
                    "enum": [
                      "PUBLIC_TO_EVERYONE",
                      "MUTUAL_FOLLOW_FRIENDS",
                      "FOLLOWER_OF_CREATOR",
                      "SELF_ONLY",
                    ],
                    "type": "string",
                  },
                  "userConfirmed": {
                    "const": true,
                    "type": "boolean",
                  },
                },
                "required": [
                  "privacyLevel",
                  "allowComment",
                  "allowDuet",
                  "allowStitch",
                  "disclosureEnabled",
                  "isBrandOrganic",
                  "isBrandedContent",
                  "accountId",
                  "userConfirmed",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "videoId": {
              "pattern": "^[a-z][a-z0-9]{19,39}$",
              "type": "string",
            },
            "youtube": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/accountIds/items",
                  },
                  "categoryId": {
                    "minLength": 1,
                    "type": "string",
                  },
                  "madeForKids": {
                    "type": "boolean",
                  },
                  "privacy": {
                    "enum": [
                      "public",
                      "unlisted",
                      "private",
                    ],
                    "type": "string",
                  },
                  "title": {
                    "maxLength": 100,
                    "minLength": 1,
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "title",
                  "privacy",
                  "categoryId",
                  "madeForKids",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
          },
          "required": [
            "videoId",
            "scheduledAt",
          ],
          "type": "object",
        },
        "name": "schedule_post",
        "title": "Schedule a post",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "Move one post, including a failed post, to a time at least 15 minutes ahead. Existing TikTok targets keep their settings. Adding a TikTok account needs a tiktok entry with the user's own choices (get_tiktok_posting_options).",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "accountIds": {
              "items": {
                "$ref": "#/properties/postId",
              },
              "maxItems": 10,
              "minItems": 1,
              "type": "array",
            },
            "instagram": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "trialReel": {
                    "type": "boolean",
                  },
                  "trialReelType": {
                    "enum": [
                      "manual",
                      "performance",
                    ],
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "trialReel",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "postId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
            "requireMyApproval": {
              "const": true,
              "type": "boolean",
            },
            "scheduledAt": {
              "format": "date-time",
              "type": "string",
            },
            "tiktok": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "allowComment": {
                    "type": "boolean",
                  },
                  "allowDuet": {
                    "type": "boolean",
                  },
                  "allowStitch": {
                    "type": "boolean",
                  },
                  "disclosureEnabled": {
                    "type": "boolean",
                  },
                  "isBrandOrganic": {
                    "type": "boolean",
                  },
                  "isBrandedContent": {
                    "type": "boolean",
                  },
                  "privacyLevel": {
                    "enum": [
                      "PUBLIC_TO_EVERYONE",
                      "MUTUAL_FOLLOW_FRIENDS",
                      "FOLLOWER_OF_CREATOR",
                      "SELF_ONLY",
                    ],
                    "type": "string",
                  },
                  "userConfirmed": {
                    "const": true,
                    "type": "boolean",
                  },
                },
                "required": [
                  "privacyLevel",
                  "allowComment",
                  "allowDuet",
                  "allowStitch",
                  "disclosureEnabled",
                  "isBrandOrganic",
                  "isBrandedContent",
                  "accountId",
                  "userConfirmed",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "youtube": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "categoryId": {
                    "minLength": 1,
                    "type": "string",
                  },
                  "madeForKids": {
                    "type": "boolean",
                  },
                  "privacy": {
                    "enum": [
                      "public",
                      "unlisted",
                      "private",
                    ],
                    "type": "string",
                  },
                  "title": {
                    "maxLength": 100,
                    "minLength": 1,
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "title",
                  "privacy",
                  "categoryId",
                  "madeForKids",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
          },
          "required": [
            "postId",
            "scheduledAt",
          ],
          "type": "object",
        },
        "name": "reschedule_post",
        "title": "Reschedule a post",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "Edit the caption, hashtags or script of one post, attach a video (videoId from get_video_import, list_videos or create_upload), or change its accounts (accountIds is the full new list) and their settings. Adding a TikTok account or changing TikTok settings needs a tiktok entry with the user's own choices (get_tiktok_posting_options). When the post has TikTok targets and Ripple knows the video's length, attaching a video needs TikTok to answer for each, to check that length; if TikTok does not answer, tell the user why it failed. When Ripple has not read the length yet, the video is attached with a warning for every saved TikTok target you send no new tiktok entry for, also one with no length limit (a target with a new tiktok entry, and schedule_post and reschedule_post, warn only for an account that has a limit). The first comment is set only when the post is scheduled.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "accountIds": {
              "items": {
                "$ref": "#/properties/postId",
              },
              "maxItems": 10,
              "minItems": 1,
              "type": "array",
            },
            "caption": {
              "maxLength": 2200,
              "type": "string",
            },
            "hashtags": {
              "anyOf": [
                {
                  "$ref": "#/properties/caption",
                },
                {
                  "type": "null",
                },
              ],
            },
            "instagram": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "trialReel": {
                    "type": "boolean",
                  },
                  "trialReelType": {
                    "enum": [
                      "manual",
                      "performance",
                    ],
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "trialReel",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "postId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
            "script": {
              "anyOf": [
                {
                  "maxLength": 5000,
                  "type": "string",
                },
                {
                  "type": "null",
                },
              ],
            },
            "tiktok": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "allowComment": {
                    "type": "boolean",
                  },
                  "allowDuet": {
                    "type": "boolean",
                  },
                  "allowStitch": {
                    "type": "boolean",
                  },
                  "disclosureEnabled": {
                    "type": "boolean",
                  },
                  "isBrandOrganic": {
                    "type": "boolean",
                  },
                  "isBrandedContent": {
                    "type": "boolean",
                  },
                  "privacyLevel": {
                    "enum": [
                      "PUBLIC_TO_EVERYONE",
                      "MUTUAL_FOLLOW_FRIENDS",
                      "FOLLOWER_OF_CREATOR",
                      "SELF_ONLY",
                    ],
                    "type": "string",
                  },
                  "userConfirmed": {
                    "const": true,
                    "type": "boolean",
                  },
                },
                "required": [
                  "privacyLevel",
                  "allowComment",
                  "allowDuet",
                  "allowStitch",
                  "disclosureEnabled",
                  "isBrandOrganic",
                  "isBrandedContent",
                  "accountId",
                  "userConfirmed",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
            "videoId": {
              "pattern": "^[a-z][a-z0-9]{19,39}$",
              "type": "string",
            },
            "youtube": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "accountId": {
                    "$ref": "#/properties/postId",
                  },
                  "categoryId": {
                    "minLength": 1,
                    "type": "string",
                  },
                  "madeForKids": {
                    "type": "boolean",
                  },
                  "privacy": {
                    "enum": [
                      "public",
                      "unlisted",
                      "private",
                    ],
                    "type": "string",
                  },
                  "title": {
                    "maxLength": 100,
                    "minLength": 1,
                    "type": "string",
                  },
                },
                "required": [
                  "accountId",
                  "title",
                  "privacy",
                  "categoryId",
                  "madeForKids",
                ],
                "type": "object",
              },
              "maxItems": 10,
              "type": "array",
            },
          },
          "required": [
            "postId",
          ],
          "type": "object",
        },
        "name": "update_post",
        "title": "Update a post",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": false,
        },
        "description": "Set one post's planner label. POSTED can include manual Instagram or TikTok URLs; it does not publish the post.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "phase": {
              "enum": [
                "NOT_STARTED",
                "FILMING",
                "EDITING",
                "FEEDBACK",
                "ERROR",
                "POSTED",
              ],
              "type": "string",
            },
            "postId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
            "postedUrls": {
              "additionalProperties": false,
              "properties": {
                "instagram": {
                  "format": "uri",
                  "pattern": "^https:\\/\\/(?:www\\.)?instagram\\.com(?::[0-9]+)?(?:[/?#]|$)",
                  "type": "string",
                },
                "tiktok": {
                  "format": "uri",
                  "pattern": "^https:\\/\\/(?:(?:www|vm)\\.)?tiktok\\.com(?::[0-9]+)?(?:[/?#]|$)",
                  "type": "string",
                },
              },
              "type": "object",
            },
          },
          "required": [
            "postId",
            "phase",
          ],
          "type": "object",
        },
        "name": "set_post_phase",
        "title": "Set a post's planner phase",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": false,
        },
        "description": "Cancel exactly one post. Cancellation cannot be undone and does not delete the uploaded video.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "postId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
          },
          "required": [
            "postId",
          ],
          "type": "object",
        },
        "name": "cancel_post",
        "title": "Cancel a post",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "Release your own approval hold on one post at least 15 minutes away. Brand holds cannot be released from chat.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "postId": {
              "maxLength": 40,
              "pattern": "^[cC][^\\s-]{8,}$",
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
          },
          "required": [
            "postId",
          ],
          "type": "object",
        },
        "name": "approve_own_post",
        "title": "Approve your own held post",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": true,
          "openWorldHint": false,
          "readOnlyHint": false,
        },
        "description": "Add up to 20 planner rows without publishing or requesting paid edits. Repeating the same items reuses the saved rows; use a new idempotencyKey to add them again.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "idempotencyKey": {
              "maxLength": 64,
              "type": "string",
            },
            "items": {
              "items": {
                "additionalProperties": false,
                "properties": {
                  "caption": {
                    "maxLength": 2200,
                    "type": "string",
                  },
                  "dealId": {
                    "maxLength": 40,
                    "pattern": "^[cC][^\\s-]{8,}$",
                    "type": "string",
                  },
                  "scheduledAt": {
                    "format": "date-time",
                    "type": "string",
                  },
                  "videoId": {
                    "pattern": "^[a-z][a-z0-9]{19,39}$",
                    "type": "string",
                  },
                },
                "required": [
                  "scheduledAt",
                ],
                "type": "object",
              },
              "maxItems": 20,
              "minItems": 1,
              "type": "array",
            },
            "postNow": {
              "not": {},
            },
          },
          "required": [
            "items",
          ],
          "type": "object",
        },
        "name": "add_planner_rows",
        "title": "Add planner rows",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": false,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "Import a video from a public https download link: a Google Drive link shared as "Anyone with the link" (driveUrl), or a file download URL your chat app gives you for an attached file (fileUrl). Send exactly one. Never invent a URL: if the user attached a file and you have no download URL for it, call get_upload_link and give them that link. This does not attach the video to a post: poll get_video_import, then pass the videoId to update_post or schedule_post.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "driveUrl": {
              "format": "uri",
              "maxLength": 2048,
              "type": "string",
            },
            "fileUrl": {
              "$ref": "#/properties/driveUrl",
            },
            "postNow": {
              "not": {},
            },
          },
          "type": "object",
        },
        "name": "import_video",
        "title": "Import a video",
      },
      {
        "_meta": {
          "securitySchemes": [
            {
              "scopes": [
                "ripple:write",
              ],
              "type": "oauth2",
            },
          ],
        },
        "annotations": {
          "destructiveHint": true,
          "idempotentHint": false,
          "openWorldHint": true,
          "readOnlyHint": false,
        },
        "description": "For agents that can read a local file and make an HTTP PUT (Claude Code, Codex, Cursor). Returns a signed uploadUrl and a videoId. PUT the exact file bytes with the given Content-Type within 15 minutes, then pass the videoId to schedule_post or update_post. Uploading does not use the daily post limit, but a user already at the daily post limit cannot start an upload: they get the plan message. Call it once per file. If the PUT fails, retry the PUT to the same uploadUrl. Calling again for the same file within 60 minutes, before its PUT finished, returns the same videoId with a new uploadUrl, so a retry does not leave an empty extra video. Chat apps that cannot PUT a file should use import_video with a public link, or get_upload_link. Up to 500 MB.",
        "execution": {
          "taskSupport": "forbidden",
        },
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "additionalProperties": false,
          "properties": {
            "contentType": {
              "enum": [
                "video/mp4",
                "video/quicktime",
                "video/x-msvideo",
                "video/webm",
              ],
              "type": "string",
            },
            "filename": {
              "maxLength": 255,
              "minLength": 1,
              "type": "string",
            },
            "postNow": {
              "not": {},
            },
            "sizeBytes": {
              "exclusiveMinimum": 0,
              "maximum": 524288000,
              "type": "integer",
            },
          },
          "required": [
            "filename",
            "contentType",
            "sizeBytes",
          ],
          "type": "object",
        },
        "name": "create_upload",
        "title": "Upload a video file",
      },
    ]
  `);
});
it.each([[false, true], [false, false]])("has no write tools for creator=%s coach=%s", async (creator, coach) => {
  mocks.creator.mockResolvedValue(creator);
  mocks.coach.mockResolvedValue(coach);
  expect(await writeList()).toEqual([]);
});
it("does not expose write tools to a read-only grant", async () => {
  const { token } = await import("./mcp-fixture");
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(token("user-1", ["ripple:read"]));
  expect(await writeList()).toEqual([]);
});
const unconfirmed = { tiktok: [{ accountId: "cm00000000000000000000003", privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false }] };
it.each([{ postNow: false }, unconfirmed, { requireMyApproval: false }])("SDK refuses forbidden fields before dropping them: %j", async extra => {
  const result = await POST(request(call("schedule_post", { videoId: "cm00000000000000000000002", accountIds: ["cm00000000000000000000003"], scheduledAt: "2099-11-20T10:00:00-05:00", ...extra })));
  expect((await result.json()).result.isError).toBe(true);
});
