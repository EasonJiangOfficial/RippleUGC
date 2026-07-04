// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Film } from "lucide-react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { AssignedPersonCard } from "../AssignedPersonCard";

describe("AssignedPersonCard", () => {
  it("navigates to href on click", () => {
    render(
      <AssignedPersonCard
        id="c1"
        name="Ann"
        email="ann@x.com"
        href="/editor/c1"
        stats={[{ label: "in editing", value: 2, icon: Film }]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /open ann/i }));
    expect(push).toHaveBeenCalledWith("/editor/c1");
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.queryByText(/pay|earn/i)).toBeNull();
  });
});
