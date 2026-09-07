// @vitest-environment jsdom
import { expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { UnlinkedEditRequests } from "../UnlinkedEditRequests";
const fetchMock = vi.fn();
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); });
it("requests the server-filtered owner list and makes an existing unlinked job reachable", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ requests: [{ id: "request a", title: "Existing unlinked job", state: "AVAILABLE", scheduledPostId: null }] })));
  render(<UnlinkedEditRequests />);
  expect((await screen.findByRole("link", { name: /Existing unlinked job/ })).getAttribute("href")).toBe("/editing/requests/request%20a");
  expect(fetchMock).toHaveBeenCalledWith("/api/editing/requests?unlinkedOnly=true", expect.objectContaining({ cache: "no-store" }));
});
it("discloses the existing bounded list when its cap is reached", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ requests: Array.from({ length: 100 }, (_, i) => ({ id: `request-${i}`, state: "AVAILABLE", scheduledPostId: null })) })));
  render(<UnlinkedEditRequests />);
  await screen.findByText(/Showing your 100 latest requests/);
});
it("does not repeat linked rows if served an older response", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ requests: [{ id: "linked", title: "Already in planner", state: "AVAILABLE", scheduledPostId: "post" }] })));
  const view = render(<UnlinkedEditRequests />);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(view.container.textContent).toBe("");
});

import { EditorLocaleProvider } from "@/lib/i18n/useEditorLocale";
import { translatorFor } from "@/lib/i18n/catalogue";
it.each(["en", "hi", "id", "tl", "ur"] as const)("renders list labels and status in %s without translating the creator's title", async (locale) => {
  localStorage.setItem("ripple.editor.locale", locale);
  const t = translatorFor(locale, "marketplace");
  fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ requests: [{ id: "request", title: "  Original title  ", state: "AVAILABLE", scheduledPostId: null }] }))));
  render(<EditorLocaleProvider persist={false}><UnlinkedEditRequests /></EditorLocaleProvider>);
  await screen.findByRole("heading", { name: t("creatorRequest.listTitle") });
  expect(screen.getByText(t("creatorRequest.AVAILABLE"))).toBeTruthy();
  expect(screen.getByText("Original title").textContent).toBe("  Original title  ");
  localStorage.removeItem("ripple.editor.locale");
});
