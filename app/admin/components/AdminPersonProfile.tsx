"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/shadcn/button";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { CreatorPersonReport, EditorPersonReport, PersonReportPage } from "@/lib/admin/person-report-types";
import { AdminUserCreditsPanel } from "./AdminUserCreditsPanel";
import { AdminEditorAccountPanel } from "./AdminEditorAccountPanel";

type Report = CreatorPersonReport | EditorPersonReport;
type Pages = { jobs: number; requests: number; ledger: number; deals: number };
const firstPages: Pages = { jobs: 1, requests: 1, ledger: 1, deals: 1 };
const number = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
const dollars = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const creditMoney = (cents: number) => `${number(cents / 100)} credits · ${dollars(cents)}`;
const date = (value: string) => new Date(value).toLocaleDateString();
const purposeLabel = (purpose: string) => ({ EDITING: "Editing", PREMIUM_POST: "Posting", POSTING: "Posting", BOOSTED_CAMPAIGN: "Boosted setup" }[purpose] || purpose.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()));

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="min-w-0 rounded-md border border-themed bg-[var(--surface-secondary)] p-2.5">
    <dt className="text-xs text-themed-muted">{label}</dt>
    <dd className="mt-0.5 break-words font-mono text-base tabular-nums text-themed">{value}</dd>
    {note && <p className="mt-1 text-xs text-themed-muted">{note}</p>}
  </div>;
}

function MoneyFigure({ label, cents }: { label: string; cents: number }) {
  return <div className="min-w-0 rounded-md border border-themed bg-[var(--surface-secondary)] p-2.5">
    <dt className="text-xs text-themed-muted">{label}</dt>
    <dd className="mt-0.5 font-mono text-base tabular-nums text-themed">{number(cents / 100)} <span className="text-xs">credits</span></dd>
    <p className="font-mono text-xs tabular-nums text-themed-muted">{dollars(cents)}</p>
  </div>;
}

function LocalTabs<T extends string>({ label, options, active, onChange }: { label: string; options: { id: T; text: string }[]; active: T; onChange: (value: T) => void }) {
  return <div role="tablist" aria-label={label} className="flex max-w-full gap-1 overflow-x-auto border-b border-themed">
    {options.map((option, index) => <button key={option.id} id={`profile-tab-${option.id}`} role="tab" aria-selected={active === option.id} aria-controls={`profile-panel-${option.id}`} tabIndex={active === option.id ? 0 : -1} type="button" onClick={() => onChange(option.id)} onKeyDown={(event) => {
      const next = event.key === "ArrowRight" ? (index + 1) % options.length : event.key === "ArrowLeft" ? (index - 1 + options.length) % options.length : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : null;
      if (next === null) return;
      event.preventDefault();
      onChange(options[next].id);
      document.getElementById(`profile-tab-${options[next].id}`)?.focus();
    }} className={`shrink-0 border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${active === option.id ? "border-[var(--color-primary)] text-themed" : "border-transparent text-themed-muted hover:text-themed"}`}>{option.text}</button>)}
  </div>;
}

function Section<T>({ title, meta, page, pageKey, setPage, children }: {
  title: string; page: PersonReportPage<T>; pageKey: keyof Pages;
  setPage: (key: keyof Pages, value: number) => void; children: ReactNode; meta?: string;
}) {
  const start = page.total === 0 ? 0 : (page.page - 1) * 25 + 1;
  const end = Math.min(page.page * 25, page.total);
  return <Card className="min-w-0 space-y-3 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="text-sm font-semibold text-themed">{title}</h3>{meta && <p className="text-xs text-themed-muted">{meta}</p>}</div>
      <span className="font-mono text-xs tabular-nums text-themed-muted">{number(page.total)} total</span>
    </div>
    {page.rows.length ? <div className="space-y-2">{children}</div> : <p className="text-sm text-themed-muted">No records.</p>}
    {page.total > 25 && <nav aria-label={`${title} pages`} className="flex flex-wrap items-center justify-between gap-2 border-t border-themed pt-3">
      <span className="font-mono text-xs tabular-nums text-themed-muted">{start}–{end} of {page.total}</span>
      <div className="flex gap-2">
        <Button size="compact" variant="outline" disabled={page.page <= 1} aria-label={`Previous ${pageKey} page`} onClick={() => setPage(pageKey, page.page - 1)}>Previous</Button>
        <Button size="compact" variant="outline" disabled={!page.hasMore} aria-label={`Next ${pageKey} page`} onClick={() => setPage(pageKey, page.page + 1)}>Next</Button>
      </div>
    </nav>}
  </Card>;
}

function Row({ title, detail, subdetail, amount, aside }: { title: string; detail: string; subdetail?: string; amount?: string; aside?: string }) {
  return <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-md border border-themed px-3 py-2 text-sm">
    <div className="min-w-0 flex-1"><p className="break-words font-medium text-themed">{title}</p>{subdetail && <p className="break-words text-xs text-themed">{subdetail}</p>}<p className="break-words text-xs text-themed-muted">{detail}</p></div>
    <div className="text-right">{amount && <p className="font-mono tabular-nums text-themed">{amount}</p>}{aside && <p className="text-xs text-themed-muted">{aside}</p>}</div>
  </div>;
}

export function AdminPersonProfile({ userId, view }: { userId: string; view: "creator" | "editor" }) {
  const [pages, setPages] = useState<Pages>(firstPages);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [editorTab, setEditorTab] = useState<"jobs" | "requests" | "account">("jobs");
  const [creatorTab, setCreatorTab] = useState<"usage" | "ledger" | "deals">("usage");
  const [identity, setIdentity] = useState(`${view}:${userId}`);
  const currentIdentity = `${view}:${userId}`;
  // Render the loading state immediately, before effects run, on a person switch.
  const pageMatches = report && (report.view === "editor"
    ? report.jobs.page === pages.jobs && report.withdrawals.page === pages.requests
    : report.ledger.page === pages.ledger && report.deals.page === pages.deals);
  const visible = identity === currentIdentity && pageMatches && !loading && !error ? report : null;

  useEffect(() => {
    setIdentity(currentIdentity);
    setReport(null);
    setPages(firstPages);
    setAdjustOpen(false);
    setEditorTab("jobs");
    setCreatorTab("usage");
    setError(null);
    setLoading(true);
  }, [currentIdentity]);

  useEffect(() => {
    if (identity !== currentIdentity) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const query = new URLSearchParams({ view, jobsPage: String(pages.jobs), requestsPage: String(pages.requests), ledgerPage: String(pages.ledger), dealsPage: String(pages.deals) });
    fetch(`/api/admin/people/${encodeURIComponent(userId)}?${query}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load this profile.");
        if (body.view !== view || body.user?.id !== userId) throw new Error("The profile response did not match this person.");
        return body as Report;
      })
      .then((body) => { if (!controller.signal.aborted) setReport(body); })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load this profile."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [identity, currentIdentity, userId, view, pages, revision]);

  const setPage = useCallback((key: keyof Pages, value: number) => setPages((current) => ({ ...current, [key]: value })), []);
  const refresh = () => setRevision((value) => value + 1);

  return <div className="min-w-0 space-y-4 pb-4" aria-busy={loading}>
    {loading && <div role="status" className="flex items-center gap-2 text-sm text-themed-muted"><RippleLoader variant="inline" label="Loading profile" /></div>}
    {error && <Card role="alert" className="space-y-2 border-[var(--color-danger)] p-4"><p className="text-sm text-[var(--color-danger)]">{error}</p><Button size="compact" variant="outline" onClick={refresh}>Try again</Button></Card>}
    {visible && <>
      <p className="break-all text-sm text-themed-muted">{visible.user.email}</p>
      {visible.view === "editor" ? <>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <MoneyFigure label="Ripple earned" cents={visible.totals.earnedCents} />
          <MoneyFigure label="Recorded owed" cents={visible.totals.outstandingCents} />
          <MoneyFigure label="Requested" cents={visible.totals.withdrawalRequestedCents} />
          <MoneyFigure label="Available" cents={visible.totals.availableCents} />
        </dl>
        <p className="text-xs text-themed-muted">Community and other org work is in job history, outside Ripple credit totals.</p>
        {visible.totals.failedSendCents > 0 && <p role="status" className="text-xs text-[var(--color-warning)]">{creditMoney(visible.totals.failedSendCents)} in failed sends needs recovery.</p>}
        <details className="text-xs text-themed-muted"><summary className="cursor-pointer font-medium text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]">Accounting notes</summary><div className="space-y-1 pt-2"><p>{visible.orgPayNote}</p><p>Recorded owed includes {creditMoney(visible.totals.reservedCents)} reserved for the open request. Failed sends are outside available credits.</p><p>Provider marked paid: {creditMoney(visible.totals.providerPaidCents)}. Settled requests: {creditMoney(visible.totals.withdrawalSettledCents)}. These rails may overlap.</p><p>Forfeited: {creditMoney(visible.totals.forfeitedCents)}. Cancelled requests: {creditMoney(visible.totals.withdrawalCancelledCents)}.</p></div></details>
        <LocalTabs label="Editor profile sections" options={[{ id: "jobs", text: "Jobs" }, { id: "requests", text: "Payout requests" }, { id: "account", text: "Account" }]} active={editorTab} onChange={setEditorTab} />
        {editorTab === "account" ? <div id="profile-panel-account" role="tabpanel" aria-labelledby="profile-tab-account"><AdminEditorAccountPanel userId={userId} /></div>
          : editorTab === "jobs" ? <div id="profile-panel-jobs" role="tabpanel" aria-labelledby="profile-tab-jobs"><Section title="Job history" meta={`${number(visible.totals.jobsAll)} jobs · ${number(visible.totals.marketplaceJobs)} marketplace · ${number(visible.totals.orgVideos)} org · ${number(visible.totals.legacyJobs)} legacy`} page={visible.jobs} pageKey="jobs" setPage={setPage}>{visible.jobs.rows.map((job) => <Row key={job.id} title={job.title || "Untitled job"} subdetail={`Creator: ${job.creatorName || "Unavailable"}`} detail={`${job.source} · ${job.status} · ${date(job.at)}`} amount={job.earningCents === null ? "—" : creditMoney(job.earningCents)} aside={job.earningStatus || undefined} />)}</Section></div>
          : <div id="profile-panel-requests" role="tabpanel" aria-labelledby="profile-tab-requests"><Section title="Payout requests" page={visible.withdrawals} pageKey="requests" setPage={setPage}>{visible.withdrawals.rows.map((request) => <Row key={request.id} title={request.status} detail={`${request.payoutMethod} · ${date(request.requestedAt)}`} amount={creditMoney(request.amountCents)} aside={request.paypalEmailMasked} />)}</Section></div>}
      </> : <>
        <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Figure label="Balance" value={`${number(visible.credits.balanceCredits)} credits`} />
          <Figure label="Credits used" value={number(visible.credits.netUsedCredits)} note={`${number(visible.credits.grossUsedCredits)} gross · ${number(visible.credits.refundedCredits)} refunded`} />
          <Figure label="Boosted deals" value={number(visible.boosted.dealCount)} />
          <Figure label="Active partner accounts" value={number(visible.boosted.activeAccountCount)} />
        </dl>
        {!visible.credits.inSync && <Card role="alert" className="border-[var(--color-danger)] p-4 text-sm text-[var(--color-danger)]">Credit balance and ledger disagree. Review the ledger before adjusting credits.</Card>}
        <LocalTabs label="Creator profile sections" options={[{ id: "usage", text: "Usage" }, { id: "ledger", text: "Ledger" }, { id: "deals", text: "UGC deals" }]} active={creatorTab} onChange={setCreatorTab} />
        {creatorTab === "usage" ? <div id="profile-panel-usage" role="tabpanel" aria-labelledby="profile-tab-usage" className="space-y-3"><Card className="space-y-2 p-4"><h3 className="text-sm font-semibold text-themed">Credit usage</h3>{visible.credits.byPurpose.length ? <div className="grid gap-2 sm:grid-cols-2">{visible.credits.byPurpose.map((purpose) => <Figure key={purpose.purpose} label={purposeLabel(purpose.purpose)} value={`${number(purpose.netUsedCredits)} credits`} note={`${number(purpose.grossUsedCredits)} gross · ${number(purpose.refundedCredits)} refunded`} />)}</div> : <p className="text-sm text-themed-muted">No credit usage.</p>}</Card><Card className="space-y-3 p-4"><Button size="compact" variant="outline" aria-expanded={adjustOpen} onClick={() => setAdjustOpen((open) => !open)}>Adjust credits</Button>{adjustOpen && <><p className="text-xs text-themed-muted">After an adjustment, refresh this profile to see the updated totals.</p><AdminUserCreditsPanel key={userId} userId={userId} /><Button size="compact" variant="outline" onClick={refresh}>Refresh profile after adjustment</Button></>}</Card></div>
          : creatorTab === "ledger" ? <div id="profile-panel-ledger" role="tabpanel" aria-labelledby="profile-tab-ledger"><Section title="Credit ledger" page={visible.ledger} pageKey="ledger" setPage={setPage}>{visible.ledger.rows.map((entry) => <Row key={entry.id} title={entry.action || entry.type} detail={`${date(entry.createdAt)} · ${entry.refType ? `${entry.refType}${entry.refId ? `: ${entry.refId}` : ""}` : "No reference"}`} amount={`${entry.amountCredits > 0 ? "+" : ""}${number(entry.amountCredits)} credits`} aside={`Balance ${number(entry.balanceAfterCredits)}`} />)}</Section></div>
          : <div id="profile-panel-deals" role="tabpanel" aria-labelledby="profile-tab-deals"><Section title="UGC deals" page={visible.deals} pageKey="deals" setPage={setPage}>{visible.deals.rows.map((deal) => <Row key={deal.id} title={deal.name} detail={`${deal.fulfilment} · ${deal.archived ? "Archived" : "Active"}`} amount={`${number(deal.activeAccountCount)} ${deal.fulfilment === "BOOSTED" ? "partner" : "connected"} ${deal.activeAccountCount === 1 ? "account" : "accounts"}`} />)}</Section></div>}
      </>}
    </>}
  </div>;
}
