// @vitest-environment jsdom
/**
 * The unsubscribe button in every Ripple email opens /settings#emails.
 * This card is that landing target.
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EmailNotificationsCard } from "@/components/settings/EmailNotificationsCard";

const prefs = {
  emailOnPostSuccess: true,
  emailOnPostFailure: true,
  emailOnPostReminder: true,
  emailOnPerformance: true,
  emailOnDailyTarget: true,
};

describe("EmailNotificationsCard", () => {
  it("has id=emails so an unsubscribe link can scroll here", () => {
    const { container } = render(
      <EmailNotificationsCard prefs={prefs} savingPref={null} onToggle={() => {}} />,
    );
    expect(container.querySelector("#emails")).not.toBeNull();
  });

  it("the daily target switch saves emailOnDailyTarget", () => {
    const onToggle = vi.fn();
    render(<EmailNotificationsCard prefs={prefs} savingPref={null} onToggle={onToggle} />);
    const box = screen.getByRole("checkbox", { name: "Daily video target reminders" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onToggle).toHaveBeenCalledWith("emailOnDailyTarget", false);
  });
});
