// @vitest-environment jsdom
/**
 * The unsubscribe button in every Ripple email opens /settings#emails.
 * This card is that landing target.
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { EmailNotificationsCard } from "@/components/settings/EmailNotificationsCard";

const prefs = {
  emailOnPostSuccess: true,
  emailOnPostFailure: true,
  emailOnPostReminder: true,
  emailOnPerformance: true,
};

describe("EmailNotificationsCard", () => {
  it("has id=emails so an unsubscribe link can scroll here", () => {
    const { container } = render(
      <EmailNotificationsCard prefs={prefs} savingPref={null} onToggle={() => {}} />,
    );
    expect(container.querySelector("#emails")).not.toBeNull();
  });
});
