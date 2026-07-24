// @vitest-environment jsdom
/**
 * EscrowAddFundsModal — method choice + live fee preview + confirm (spec §4.2).
 *
 * The fee math itself is NEVER computed here — this modal only ever displays
 * whatever `onFetchPreview` returns, so these tests assert the WIRING (right
 * method/amount passed in, preview shown as returned, confirm forwards the
 * same pair) rather than any fee formula.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { EscrowAddFundsModal } from "@/components/brand/EscrowAddFundsModal";

vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      {
        get:
          (_t, tag: string) =>
          ({ children, ...props }: Record<string, unknown>) => {
            const { initial: _i, animate: _a, exit: _e, transition: _tr, whileTap: _wt, ...rest } =
              props as Record<string, unknown>;
            return React.createElement(tag, rest, children as never);
          },
      },
    ),
  };
});

afterEach(() => cleanup());

function setup(overrides: Partial<Parameters<typeof EscrowAddFundsModal>[0]> = {}) {
  const onFetchPreview = vi.fn().mockResolvedValue({
    grossCents: 250000,
    feeCents: 500,
    netCreditedCents: 249500,
  });
  const onConfirm = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  render(
    <EscrowAddFundsModal
      isOpen
      onClose={onClose}
      currency="USD"
      onFetchPreview={onFetchPreview}
      onConfirm={onConfirm}
      {...overrides}
    />,
  );
  return { onFetchPreview, onConfirm, onClose };
}

describe("EscrowAddFundsModal", () => {
  it("defaults to ACH_DEBIT with its promoted-cheap copy", () => {
    setup();
    expect(screen.getByRole("button", { name: /Bank.*ACH/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText(/Recommended — cheap/i)).toBeInTheDocument();
  });

  it("blocks confirm and shows no preview below the minimum deposit", () => {
    setup();
    const amount = screen.getByLabelText("Amount in dollars");
    fireEvent.change(amount, { target: { value: "10" } });
    expect(screen.getByText(/Minimum deposit is \$50\.00/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Confirm bank transfer/i }),
    ).toBeDisabled();
  });

  it("fetches and displays the live fee preview once the amount clears the minimum", async () => {
    const { onFetchPreview } = setup();
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });

    await waitFor(() =>
      expect(onFetchPreview).toHaveBeenCalledWith("ACH_DEBIT", 250000),
    );
    expect(await screen.findByText("$2,500.00")).toBeInTheDocument();
    expect(screen.getByText(/−\$5\.00/)).toBeInTheDocument();
    expect(screen.getByText("$2,495.00")).toBeInTheDocument();
  });

  it("re-previews under the Card method with the card copy", async () => {
    const { onFetchPreview } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^Card/i }));
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });

    await waitFor(() =>
      expect(onFetchPreview).toHaveBeenCalledWith("CARD", 250000),
    );
    expect(
      screen.getByText(/available in your balance immediately/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Confirm card payment/i }),
    ).toBeEnabled();
  });

  it("confirm forwards method + amountCents + a well-formed idempotencyKey and closes on success", async () => {
    const { onConfirm, onClose } = setup();
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Confirm bank transfer/i }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));

    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(
        "ACH_DEBIT",
        250000,
        expect.stringMatching(/^.{8,}$/),
      ),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("keeps the modal open when onConfirm resolves false", async () => {
    const onConfirm = vi.fn().mockResolvedValue(false);
    const { onClose } = setup({ onConfirm });
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Confirm bank transfer/i }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("idempotencyKey: reuses the SAME key across a retry after a failed submit (isOpen stays true)", async () => {
    const onConfirm = vi.fn().mockResolvedValue(false);
    setup({ onConfirm });
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Confirm bank transfer/i }),
      ).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));

    const key1 = onConfirm.mock.calls[0][2];
    const key2 = onConfirm.mock.calls[1][2];
    expect(key2).toBe(key1);
  });

  it("idempotencyKey: mints a NEW key after the modal closes (isOpen: true -> false -> true)", async () => {
    const onConfirm = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <EscrowAddFundsModal
        isOpen
        onClose={vi.fn()}
        currency="USD"
        onFetchPreview={vi.fn().mockResolvedValue({
          grossCents: 250000,
          feeCents: 500,
          netCreditedCents: 249500,
        })}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Confirm bank transfer/i }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const key1 = onConfirm.mock.calls[0][2];

    // Close (success), then reopen for a second, independent attempt.
    rerender(
      <EscrowAddFundsModal
        isOpen={false}
        onClose={vi.fn()}
        currency="USD"
        onFetchPreview={vi.fn().mockResolvedValue({
          grossCents: 250000,
          feeCents: 500,
          netCreditedCents: 249500,
        })}
        onConfirm={onConfirm}
      />,
    );
    rerender(
      <EscrowAddFundsModal
        isOpen
        onClose={vi.fn()}
        currency="USD"
        onFetchPreview={vi.fn().mockResolvedValue({
          grossCents: 250000,
          feeCents: 500,
          netCreditedCents: 249500,
        })}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "2500" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Confirm bank transfer/i }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Confirm bank transfer/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    const key2 = onConfirm.mock.calls[1][2];

    expect(key2).not.toBe(key1);
  });

  it("respects a higher minimum from the next-cycle estimate (spec D6)", () => {
    setup({ nextCycleEstimateCents: 180000 });
    fireEvent.change(screen.getByLabelText("Amount in dollars"), {
      target: { value: "500" },
    });
    expect(screen.getByText(/Minimum deposit is \$1,800\.00/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Confirm bank transfer/i }),
    ).toBeDisabled();
  });
});
