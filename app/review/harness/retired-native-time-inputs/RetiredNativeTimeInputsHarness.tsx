"use client";

/**
 * The SHIPPED TimeField, never a copy, invoked exactly as each of the five
 * retired call sites invokes it — same size, same className, same surrounding
 * chrome and labels — because every one of them sits behind auth on a surface
 * a headless capture cannot reach.
 */
import { useState } from "react";

import { SelectField } from "@/components/ui/SelectField";
import { TimeField } from "@/components/ui/TimeField";

const vaInputCls =
  "h-9 w-full rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-2.5 text-sm text-themed outline-none focus:border-[var(--color-primary)]";
const cicInputCls =
  "w-full rounded-lg border border-themed surface-secondary px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none";
const labelCls =
  "text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]";

export function RetiredNativeTimeInputsHarness() {
  // components/va/VaShiftEditor.tsx
  const [shiftStart, setShiftStart] = useState("09:00");
  const [shiftEnd, setShiftEnd] = useState("17:30");
  // components/posts/DriveAutoPostSettings.tsx
  const [intervalStart, setIntervalStart] = useState("08:00");
  const [customTimes, setCustomTimes] = useState(["10:00", "14:30", "19:00"]);
  // components/community/CreatorInfoCard.tsx
  const [meetingDay, setMeetingDay] = useState("");
  const [meeting, setMeeting] = useState("");

  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <h1 className="text-base font-semibold text-themed">
            Retired native time inputs
          </h1>
          <p className="text-xs text-themed-muted">
            All five were an{" "}
            <code>&lt;input type=&quot;time&quot;&gt;</code> and are now the
            shared picker in <code>timeOnly</code> mode.
          </p>
        </header>

        <section
          data-testid="panel-va-shift"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            VA shift editor — start and end
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className={labelCls}>Shift start</span>
              <TimeField
                value={shiftStart}
                onChange={setShiftStart}
                ariaLabel="Shift start"
                size="sm"
                className={`${vaInputCls} disabled:opacity-50`}
              />
            </label>
            <label className="block space-y-1">
              <span className={labelCls}>Shift end</span>
              <TimeField
                value={shiftEnd}
                onChange={setShiftEnd}
                ariaLabel="Shift end"
                size="sm"
                className={`${vaInputCls} disabled:opacity-50`}
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className={labelCls}>Shift start (disabled)</span>
              <TimeField
                value={shiftStart}
                onChange={setShiftStart}
                disabled
                ariaLabel="Shift start, disabled"
                size="sm"
                className={`${vaInputCls} disabled:opacity-50`}
              />
            </label>
          </div>
        </section>

        <section
          data-testid="panel-auto-post"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            Drive auto-post — interval start and custom slots
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm text-themed">Every</span>
            <span className="w-16 rounded-lg border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-center text-sm text-themed">
              4
            </span>
            <span className="text-sm text-themed">hours, starting at</span>
            <TimeField
              value={intervalStart}
              onChange={setIntervalStart}
              ariaLabel="Interval start time"
              size="sm"
              className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-2 py-1 text-sm text-themed focus:outline-none disabled:opacity-40"
            />
          </div>
          <div className="mt-2 space-y-2">
            {customTimes.map((time, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-14 text-xs text-themed-dim">
                  Post {i + 1}:
                </span>
                <TimeField
                  value={time}
                  onChange={(v) =>
                    setCustomTimes((prev) =>
                      prev.map((t, j) => (j === i ? v : t)),
                    )
                  }
                  ariaLabel={`Post ${i + 1} time`}
                  size="sm"
                  className="bg-[var(--surface-secondary)] border border-themed rounded-lg px-3 py-1.5 text-sm text-themed focus:outline-none"
                />
              </div>
            ))}
          </div>
        </section>

        <section
          data-testid="panel-weekly-meeting"
          className="flex flex-col gap-3 rounded-xl border border-themed p-4"
        >
          <h2 className="text-sm font-semibold text-themed">
            Creator info card — weekly meeting (shown EMPTY, its real
            starting state)
          </h2>
          <div className="flex gap-2">
            <SelectField
              aria-label="Meeting day of week"
              value={meetingDay}
              onValueChange={setMeetingDay}
              options={[
                { value: "", label: "No set day" },
                { value: "2", label: "Tuesday" },
              ]}
            />
            <TimeField
              ariaLabel="Meeting time"
              value={meeting}
              onChange={setMeeting}
              placeholder="No set time"
              className={cicInputCls}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
