import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportClientError } from "../client-report";

describe("client error extraction", () => {
  const beacon = vi.fn((_url: string, _body: Blob) => true);

  beforeEach(() => {
    beacon.mockClear();
    vi.stubGlobal("window", { location: { pathname: "/posts/create" } });
    vi.stubGlobal("navigator", { sendBeacon: beacon });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("preserves safe fields of an Error-like rejection instead of reporting {}", async () => {
    reportClientError("unhandledrejection", {
      name: "TypeError",
      message: "upload state failed",
      stack: "TypeError: upload state failed\n    at UploadPanel (bundle.js:5:2)",
      token: "SECRET_TOKEN",
      requestBody: "PRIVATE_BODY",
    });

    expect(beacon).toHaveBeenCalledTimes(1);
    const body = JSON.parse(await (beacon.mock.calls[0]![1] as Blob).text());
    expect(body).toMatchObject({
      kind: "unhandledrejection",
      name: "TypeError",
      message: "upload state failed",
      stack: "TypeError: upload state failed\n    at UploadPanel (bundle.js:5:2)",
      route: "/posts/create",
    });
    expect(JSON.stringify(body)).not.toContain("SECRET_TOKEN");
    expect(JSON.stringify(body)).not.toContain("PRIVATE_BODY");
  });

  it("does not serialize an opaque or cyclic rejection", () => {
    const opaque: Record<string, unknown> = { token: "SECRET_TOKEN" };
    opaque.self = opaque;
    reportClientError("unhandledrejection", opaque);
    expect(beacon).not.toHaveBeenCalled();
  });

  it("caps copied Error-like fields", async () => {
    reportClientError("unhandledrejection", {
      name: "N".repeat(10_000),
      message: "m".repeat(10_000),
      stack: "s".repeat(20_000),
    });
    const body = JSON.parse(await beacon.mock.calls[0]![1].text());
    expect(body.name).toHaveLength(200);
    expect(body.message).toHaveLength(1_000);
    expect(body.stack).toHaveLength(4_000);
  });

  it("caps native errors and string rejections", async () => {
    const error = new Error("x".repeat(10_000));
    error.name = "N".repeat(10_000);
    reportClientError("unhandledrejection", error);
    const native = JSON.parse(await beacon.mock.calls[0]![1].text());
    expect(native.name).toHaveLength(200);
    expect(native.message).toHaveLength(1_000);
    expect(native.stack.length).toBeLessThanOrEqual(4_000);

    reportClientError("unhandledrejection", "s".repeat(10_000));
    const string = JSON.parse(await beacon.mock.calls[1]![1].text());
    expect(string.message).toHaveLength(1_000);
  });

  it("reads useful fields even when another Error-like getter throws", async () => {
    const error = {
      message: "safe failure",
      get name(): string { throw new Error("unsafe getter"); },
      get stack(): string { throw new Error("unsafe getter"); },
    };
    expect(() => reportClientError("unhandledrejection", error)).not.toThrow();
    const body = JSON.parse(await beacon.mock.calls[0]![1].text());
    expect(body).toMatchObject({ name: "Error", message: "safe failure" });
    expect(body.stack).toBeUndefined();
  });
});
