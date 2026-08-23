"use client";

import * as React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Filter,
  Inbox,
  Plus,
  Search,
  Settings,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/shadcn/accordion";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/shadcn/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/shadcn/alert";
import { Avatar, AvatarFallback } from "@/components/shadcn/avatar";
import { Badge } from "@/components/shadcn/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/shadcn/breadcrumb";
import { Button } from "@/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/shadcn/card";
import { Checkbox } from "@/components/shadcn/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/shadcn/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/shadcn/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";
import { Input } from "@/components/shadcn/input";
import { Label } from "@/components/shadcn/label";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/shadcn/pagination";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/shadcn/popover";
import { Progress } from "@/components/shadcn/progress";
import { RadioGroup, RadioGroupItem } from "@/components/shadcn/radio-group";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { ScrollArea } from "@/components/shadcn/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { Separator } from "@/components/shadcn/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/shadcn/sheet";
import { Skeleton } from "@/components/shadcn/skeleton";
import { Toaster } from "@/components/shadcn/sonner";
import { Switch } from "@/components/shadcn/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/shadcn/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/shadcn/tabs";
import { Textarea } from "@/components/shadcn/textarea";
import { Toggle } from "@/components/shadcn/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/shadcn/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";

// The ring utilities a real :focus-visible applies. Rendered explicitly on a
// duplicate control so a static screenshot can show the focus state; the
// TRIGGER is proved by __tests__/primitive-contract.test.tsx, which asserts
// every interactive primitive carries focus-visible:ring-ring.
const FORCED_FOCUS = "ring-2 ring-ring ring-offset-1 ring-offset-background";

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-heading-3 text-themed">{title}</h2>
        {note ? <p className="mt-1 text-caption text-themed-muted">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Panel({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={`surface-card p-6 ${className}`}>{children}</div>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-themed py-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:gap-6">
      <p className="w-40 shrink-0 font-mono text-micro text-themed-dim">{label}</p>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

export function PrimitivesHarness({ open }: { open?: string }) {
  // Toasts fire once on mount and never expire, so a screenshot that cannot
  // click still captures the real sonner surface rather than a mock-up.
  React.useEffect(() => {
    toast("Draft saved", {
      description: "Your changes are stored locally.",
      duration: Infinity,
    });
    toast.success("Post published", { duration: Infinity });
    toast.error("Upload failed", {
      description: "The file exceeded 500 MB.",
      duration: Infinity,
    });
  }, []);

  return (
    <TooltipProvider delayDuration={0}>
      <div className="min-h-screen bg-[var(--background)] px-4 py-8 sm:px-6 lg:px-10">
        <div className="mx-auto max-w-5xl space-y-12">
          <header className="space-y-2">
            <p className="text-micro uppercase text-themed-dim">Harness</p>
            <h1 className="text-heading-2 text-themed">shadcn primitive kit</h1>
            <p className="text-body-sm text-themed-muted">
              Every primitive, every variant, every state. One filled blue per
              view, elevation from hairlines, five radii, nothing above weight
              590, and a blue focus ring on everything you can reach with a
              keyboard.
            </p>
          </header>

          {/* ── Buttons ─────────────────────────────────────────── */}
          <Section
            title="Button"
            note="One filled blue variant. Ghost is a hairline, text has no plate at all. Destructive is semantic, not decorative."
          >
            <Panel>
              <Row label="variant">
                <Button>Publish</Button>
                <Button variant="outline">Ghost</Button>
                <Button variant="secondary">Secondary</Button>
                <Button variant="ghost">Text</Button>
                <Button variant="destructive">Delete</Button>
                <Button variant="link">Link</Button>
              </Row>
              <Row label="size">
                <Button size="sm">sm 32</Button>
                <Button size="compact" variant="outline">compact 32</Button>
                <Button size="default" variant="outline">default 36</Button>
                <Button size="lg" variant="outline">lg 40</Button>
                <Button size="touch" variant="outline">touch 44</Button>
                <Button size="icon" variant="outline" aria-label="Settings">
                  <Settings />
                </Button>
              </Row>
              <Row label="with icon">
                <Button>
                  <Plus />
                  New post
                </Button>
                <Button variant="outline">
                  <Filter />
                  Filter
                </Button>
                <Button variant="destructive">
                  <Trash2 />
                  Remove
                </Button>
              </Row>
              <Row label="disabled">
                <Button disabled>Publish</Button>
                <Button variant="outline" disabled>Ghost</Button>
                <Button variant="secondary" disabled>Secondary</Button>
                <Button variant="ghost" disabled>Text</Button>
                <Button variant="destructive" disabled>Delete</Button>
              </Row>
              <Row label="loading">
                <Button loading>Publishing</Button>
                <Button variant="outline" loading>Saving</Button>
                <Button variant="secondary" loading>Syncing</Button>
              </Row>
              <Row label="focus (forced)">
                <Button className={FORCED_FOCUS}>Publish</Button>
                <Button variant="outline" className={FORCED_FOCUS}>Ghost</Button>
                <Button variant="ghost" className={FORCED_FOCUS}>Text</Button>
              </Row>
            </Panel>
          </Section>

          {/* ── Text fields ─────────────────────────────────────── */}
          <Section
            title="Input, Textarea, Select"
            note="A field is defined by its edge, never by a fill. Focus turns the border blue; aria-invalid turns it red, which react-hook-form already sets for you."
          >
            <Panel>
              <Row label="input">
                <Input className="w-56" placeholder="Search posts" />
                <Input className="w-56" defaultValue="Filled value" />
                <Input className="w-56" disabled placeholder="Disabled" />
              </Row>
              <Row label="input · error">
                <div className="w-56 space-y-1.5">
                  <Label htmlFor="h-err">Handle</Label>
                  <Input id="h-err" aria-invalid defaultValue="not a handle" />
                  <p className="text-[12px] font-medium text-[var(--color-danger)]">
                    Handles start with an @.
                  </p>
                </div>
              </Row>
              <Row label="input · loading / focus">
                <Input className="w-56" loading defaultValue="Checking availability" />
                <Input className="w-56" defaultValue="Focused" readOnly
                  style={{ borderColor: "var(--input-focus-border)", boxShadow: "0 0 0 1px var(--input-focus-border)" }} />
              </Row>
              <Row label="textarea">
                <Textarea className="w-72" placeholder="Write a caption" />
                <Textarea className="w-72" aria-invalid defaultValue="Too short" />
                <Textarea className="w-56" disabled placeholder="Disabled" />
              </Row>
              <Row label="select">
                <Select>
                  <SelectTrigger className="w-56">
                    <SelectValue placeholder="Choose a UGC deal" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectLabel>Active</SelectLabel>
                      <SelectItem value="a">Spring launch</SelectItem>
                      <SelectItem value="b">Always on</SelectItem>
                    </SelectGroup>
                    <SelectSeparator />
                    <SelectItem value="c" disabled>Archived UGC deal</SelectItem>
                  </SelectContent>
                </Select>
                <Select>
                  <SelectTrigger className="w-56" aria-invalid>
                    <SelectValue placeholder="Required" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="a">One</SelectItem>
                  </SelectContent>
                </Select>
                <Select disabled>
                  <SelectTrigger className="w-40">
                    <SelectValue placeholder="Disabled" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="a">One</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <Row label="focus (forced)">
                <Input className={`w-56 ${FORCED_FOCUS}`} defaultValue="Keyboard focus" />
              </Row>
            </Panel>
          </Section>

          {/* ── Selection controls ──────────────────────────────── */}
          <Section
            title="Checkbox, Radio, Switch"
            note="16px boxes and a 20px switch, each with a transparent 44px hit area below the sm breakpoint. Pad the hit area, not the visual box."
          >
            <Panel>
              <Row label="checkbox">
                <Checkbox aria-label="unchecked" />
                <Checkbox defaultChecked aria-label="checked" />
                <Checkbox checked="indeterminate" aria-label="indeterminate" />
                <Checkbox disabled aria-label="disabled" />
                <Checkbox disabled defaultChecked aria-label="disabled checked" />
                <Checkbox aria-invalid aria-label="error" />
                <Checkbox className={FORCED_FOCUS} aria-label="focus" />
                <span className="flex items-center gap-2">
                  <Checkbox id="cb-label" defaultChecked />
                  <Label htmlFor="cb-label">Notify me</Label>
                </span>
              </Row>
              <Row label="radio">
                <RadioGroup defaultValue="one" className="flex items-center gap-4">
                  <span className="flex items-center gap-2">
                    <RadioGroupItem value="one" id="r1" />
                    <Label htmlFor="r1">Selected</Label>
                  </span>
                  <span className="flex items-center gap-2">
                    <RadioGroupItem value="two" id="r2" />
                    <Label htmlFor="r2">Unselected</Label>
                  </span>
                  <span className="flex items-center gap-2">
                    <RadioGroupItem value="three" id="r3" disabled />
                    <Label htmlFor="r3">Disabled</Label>
                  </span>
                  <RadioGroupItem value="four" className={FORCED_FOCUS} aria-label="focus" />
                </RadioGroup>
              </Row>
              <Row label="switch">
                <Switch aria-label="off" />
                <Switch defaultChecked aria-label="on" />
                <Switch disabled aria-label="disabled off" />
                <Switch disabled defaultChecked aria-label="disabled on" />
                <Switch className={FORCED_FOCUS} aria-label="focus" />
              </Row>
              <Row label="toggle">
                <Toggle aria-label="bold">Off</Toggle>
                <Toggle defaultPressed aria-label="on">On</Toggle>
                <Toggle variant="outline" aria-label="outline">Outline</Toggle>
                <Toggle disabled aria-label="disabled">Disabled</Toggle>
                <ToggleGroup type="single" defaultValue="d">
                  <ToggleGroupItem value="d" variant="outline">Day</ToggleGroupItem>
                  <ToggleGroupItem value="w" variant="outline">Week</ToggleGroupItem>
                  <ToggleGroupItem value="m" variant="outline">Month</ToggleGroupItem>
                </ToggleGroup>
              </Row>
            </Panel>
          </Section>

          {/* ── Badges ──────────────────────────────────────────── */}
          <Section
            title="Badge"
            note="Greyscale by default. The three semantic plates report state; the accent chip marks the current thing. Radius 4, 20px tall."
          >
            <Panel>
              <Row label="neutral">
                <Badge>Draft</Badge>
                <Badge variant="secondary">Secondary</Badge>
                <Badge variant="outline">Outline</Badge>
                <Badge variant="pill">14 posts</Badge>
              </Row>
              <Row label="semantic">
                <Badge variant="accent">Current</Badge>
                <Badge variant="success">
                  <Check />
                  Published
                </Badge>
                <Badge variant="warning">Needs attention</Badge>
                <Badge variant="destructive">Failed</Badge>
              </Row>
            </Panel>
          </Section>

          {/* ── Cards ───────────────────────────────────────────── */}
          <Section
            title="Card"
            note="Radius 12, hairline edge, no shadow at all. A card is one step above the canvas because of its surface, not because it floats."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Spring launch</CardTitle>
                  <CardDescription>
                    Twelve posts scheduled across two accounts.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <Badge variant="success">On track</Badge>
                    <Badge variant="pill">12 posts</Badge>
                  </div>
                </CardContent>
                <CardFooter>
                  <Button size="compact">Open planner</Button>
                  <Button size="compact" variant="ghost">Dismiss</Button>
                </CardFooter>
              </Card>
              <Card>
                <CardHeader className="p-3">
                  <CardTitle>Dense panel</CardTitle>
                  <CardDescription>12px padding for compact panels.</CardDescription>
                </CardHeader>
                <CardContent className="p-3 pt-0">
                  <Table dense>
                    <TableBody>
                      <TableRow>
                        <TableCell>Impressions</TableCell>
                        <TableCell className="text-right nums">128,402</TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell>Saves</TableCell>
                        <TableCell className="text-right nums">3,914</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>
          </Section>

          {/* ── Tabs ────────────────────────────────────────────── */}
          <Section
            title="Tabs"
            note="An underline on a hairline, with the accent marking the active tab. The old grey tray was a second surface competing with the page."
          >
            <Panel>
              <Tabs defaultValue="overview">
                <TabsList>
                  <TabsTrigger value="overview">Overview</TabsTrigger>
                  <TabsTrigger value="posts">Posts</TabsTrigger>
                  <TabsTrigger value="accounts">Accounts</TabsTrigger>
                  <TabsTrigger value="locked" disabled>Billing</TabsTrigger>
                </TabsList>
                <TabsContent value="overview">
                  <p className="text-body-sm text-themed-body">
                    The active tab is the only blue on this panel.
                  </p>
                </TabsContent>
              </Tabs>
            </Panel>
          </Section>

          {/* ── Table ───────────────────────────────────────────── */}
          <Section
            title="Table"
            note="Hairline rows, 11px uppercase heads, accent tint on a selected row. Row hover used to compile to nothing at all."
          >
            <Panel className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10"><Checkbox aria-label="all" /></TableHead>
                    <TableHead>Post</TableHead>
                    <TableHead>Account</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Views</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow data-state="selected">
                    <TableCell><Checkbox defaultChecked aria-label="row" /></TableCell>
                    <TableCell className="text-foreground">Behind the scenes cut</TableCell>
                    <TableCell>@ripple.studio</TableCell>
                    <TableCell><Badge variant="success">Published</Badge></TableCell>
                    <TableCell className="text-right nums">42,110</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell><Checkbox aria-label="row" /></TableCell>
                    <TableCell className="text-foreground">Product teardown</TableCell>
                    <TableCell>@ripple.studio</TableCell>
                    <TableCell><Badge variant="warning">Needs review</Badge></TableCell>
                    <TableCell className="text-right nums">8,204</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell><Checkbox aria-label="row" /></TableCell>
                    <TableCell className="text-foreground">Founder Q and A</TableCell>
                    <TableCell>@ripple.founders</TableCell>
                    <TableCell><Badge variant="destructive">Failed</Badge></TableCell>
                    <TableCell className="text-right nums">0</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </Panel>
          </Section>

          {/* ── Alerts ──────────────────────────────────────────── */}
          <Section
            title="Alert"
            note="Four variants. Each coloured plate is its own token at 12% with a 28% hairline, the pairing the contrast guard holds to AA."
          >
            <div className="space-y-3">
              <Alert>
                <Inbox />
                <AlertTitle>Nothing scheduled this week</AlertTitle>
                <AlertDescription>
                  Add a post to the planner and it will appear here.
                </AlertDescription>
              </Alert>
              <Alert variant="success">
                <CheckCircle2 />
                <AlertTitle>Account connected</AlertTitle>
                <AlertDescription>@ripple.studio is ready to publish.</AlertDescription>
              </Alert>
              <Alert variant="warning">
                <AlertTriangle />
                <AlertTitle>Token expires in 3 days</AlertTitle>
                <AlertDescription>Reconnect Instagram to keep posting.</AlertDescription>
              </Alert>
              <Alert variant="destructive">
                <XCircle />
                <AlertTitle>Publish failed</AlertTitle>
                <AlertDescription>
                  The platform rejected the video. Try a shorter cut.
                </AlertDescription>
              </Alert>
            </div>
          </Section>

          {/* ── Floating overlays ───────────────────────────────── */}
          <Section
            title="Floating overlays"
            note="Tooltip, popover, dropdown and the toast stack are rendered permanently open here, each in its own reserved box so nothing lands on anything else. These are the only things in the system allowed a real drop shadow, because they genuinely float."
          >
            <Panel className="pt-14">
              {/* One column per overlay, and each cell RESERVES the height its
                  content needs. The old `flex-wrap gap-16` row let the
                  dropdown land on top of the popover and cut the Apply button
                  in half, and gave the top-side tooltip no headroom at all. */}
              <div className="grid items-start gap-x-6 gap-y-6 sm:grid-cols-3">
                <div className="h-10">
                <Tooltip open>
                  <TooltipTrigger asChild>
                    <Button variant="outline">Tooltip anchor</Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" align="start" collisionPadding={16}>
                    Publishes to every connected account
                  </TooltipContent>
                </Tooltip>
                </div>

                <div className="h-[232px]">
                <Popover open modal={false}>
                  <PopoverTrigger asChild>
                    <Button variant="outline">Popover anchor</Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    side="bottom"
                    onOpenAutoFocus={(e) => e.preventDefault()}
                  >
                    <div className="space-y-3">
                      <p className="text-[13px] font-medium text-foreground">Filter posts</p>
                      <div className="space-y-2">
                        <span className="flex items-center gap-2">
                          <Checkbox id="f1" defaultChecked />
                          <Label htmlFor="f1">Published</Label>
                        </span>
                        <span className="flex items-center gap-2">
                          <Checkbox id="f2" />
                          <Label htmlFor="f2">Scheduled</Label>
                        </span>
                      </div>
                      <Button size="compact" className="w-full">Apply</Button>
                    </div>
                  </PopoverContent>
                </Popover>
                </div>

                <div className="h-[212px]">
                <DropdownMenu open modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline">
                      Dropdown anchor
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    onCloseAutoFocus={(e) => e.preventDefault()}
                  >
                    <DropdownMenuLabel>Post actions</DropdownMenuLabel>
                    <DropdownMenuItem>
                      <Search />
                      Preview
                      <DropdownMenuShortcut>P</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuItem>
                      <Settings />
                      Edit schedule
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled>
                      <Trash2 />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                </div>
              </div>

              {/* The toast stack used to be a page-level fixed viewport, which
                  floated over whatever happened to be under it (the "Publish
                  failed" alert row, at both widths) and — because sonner
                  restores focus into its own list on blur — swallowed Tab
                  forever. Pinning it inside this box stops the overlap, and
                  `inert` takes the whole demo stack out of the tab order, which
                  is honest: these are rendered specimens, not live toasts. */}
              <div
                inert
                className="relative ml-auto mt-6 h-[176px] w-full max-w-[400px] overflow-hidden rounded-lg border border-themed [&_[data-sonner-toaster]]:!absolute [&_[data-sonner-toaster]]:!right-3 [&_[data-sonner-toaster]]:!top-3 [&_[data-sonner-toaster]]:!bottom-auto [&_[data-sonner-toaster]]:!left-auto"
              >
                <Toaster position="top-right" />
              </div>
            </Panel>
          </Section>

          {/* ── Command ─────────────────────────────────────────── */}
          <Section title="Command" note="The same menu row recipe as the dropdown, inside a card.">
            <div className="surface-card overflow-hidden">
              <Command>
                <CommandInput placeholder="Search commands" />
                <CommandList>
                  <CommandEmpty>No results.</CommandEmpty>
                  <CommandGroup heading="Planner">
                    <CommandItem>
                      <Plus />
                      New post
                      <CommandShortcut>N</CommandShortcut>
                    </CommandItem>
                    <CommandItem>
                      <Filter />
                      Filter by account
                    </CommandItem>
                  </CommandGroup>
                </CommandList>
              </Command>
            </div>
          </Section>

          {/* ── Feedback and navigation ─────────────────────────── */}
          <Section
            title="Progress, Skeleton, Loader, Avatar"
            note="The progress track and every skeleton used to compile to zero CSS, so both were invisible. RippleLoader is the only loading motif in the system."
          >
            <Panel>
              <Row label="progress">
                <Progress value={0} className="w-40" />
                <Progress value={38} className="w-40" />
                <Progress value={100} className="w-40" />
              </Row>
              <Row label="skeleton">
                <div className="w-64 space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-2/5" />
                </div>
                <Skeleton className="h-10 w-10 rounded-full" />
              </Row>
              <Row label="loader">
                <RippleLoader variant="inline" label="LOADING" />
                <Button loading variant="outline">Inline in a button</Button>
              </Row>
              <Row label="avatar">
                <Avatar><AvatarFallback>EJ</AvatarFallback></Avatar>
                <Avatar className="h-10 w-10"><AvatarFallback>RS</AvatarFallback></Avatar>
                <Avatar className="h-6 w-6"><AvatarFallback className="text-[10px]">AB</AvatarFallback></Avatar>
              </Row>
              <Row label="separator">
                <div className="flex w-64 items-center gap-3">
                  <span className="text-[13px] text-themed-muted">Left</span>
                  <Separator orientation="vertical" className="h-4" />
                  <span className="text-[13px] text-themed-muted">Right</span>
                </div>
              </Row>
              <Row label="scroll area">
                <ScrollArea className="h-24 w-56 rounded-md border border-themed p-3">
                  <div className="space-y-2">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <p key={i} className="text-[13px] text-themed-body">
                        Scrollable row {i + 1}
                      </p>
                    ))}
                  </div>
                </ScrollArea>
              </Row>
            </Panel>
          </Section>

          <Section title="Breadcrumb, Pagination, Accordion">
            <Panel>
              <Row label="breadcrumb">
                <Breadcrumb>
                  <BreadcrumbList>
                    <BreadcrumbItem>
                      <BreadcrumbLink href="#">UGC Deals</BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbLink href="#">Spring launch</BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbPage>Posts</BreadcrumbPage>
                    </BreadcrumbItem>
                  </BreadcrumbList>
                </Breadcrumb>
              </Row>
              <Row label="pagination">
                <Pagination>
                  <PaginationContent>
                    <PaginationItem><PaginationPrevious href="#" /></PaginationItem>
                    <PaginationItem><PaginationLink href="#">1</PaginationLink></PaginationItem>
                    <PaginationItem><PaginationLink href="#" isActive>2</PaginationLink></PaginationItem>
                    <PaginationItem><PaginationLink href="#">3</PaginationLink></PaginationItem>
                    <PaginationItem><PaginationNext href="#" /></PaginationItem>
                  </PaginationContent>
                </Pagination>
              </Row>
              <div className="border-t border-themed pt-4">
                <Accordion type="single" collapsible defaultValue="a1">
                  <AccordionItem value="a1">
                    <AccordionTrigger>Why is there only one blue button?</AccordionTrigger>
                    <AccordionContent>
                      The accent is a flashlight. If a screen appears to need two
                      blue buttons, one of them is not primary.
                    </AccordionContent>
                  </AccordionItem>
                  <AccordionItem value="a2">
                    <AccordionTrigger>Where did the shadows go?</AccordionTrigger>
                    <AccordionContent>
                      Onto the four things that genuinely float.
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </div>
            </Panel>
          </Section>

          {/* ── Composed states ─────────────────────────────────── */}
          <Section
            title="Empty, loading and error states"
            note="Designed, not left to default. Every surface owes these three."
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <Card>
                <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                  <Inbox className="h-5 w-5 text-[var(--text-faint)]" />
                  <CardTitle>No posts yet</CardTitle>
                  <CardDescription>Your planner is clear this week.</CardDescription>
                  <Button size="compact"><Plus />Add a post</Button>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-3 p-6">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-8 w-24" />
                </CardContent>
              </Card>
              <Card>
                <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
                  <XCircle className="h-5 w-5 text-[var(--color-danger)]" />
                  <CardTitle>Could not load posts</CardTitle>
                  <CardDescription>The request timed out.</CardDescription>
                  <Button size="compact" variant="outline">Try again</Button>
                </CardContent>
              </Card>
            </div>
          </Section>

          {/* ── Query-driven full-screen overlays ───────────────── */}
          <Section
            title="Dialog, alert dialog, sheet"
            note="Open one with ?open=dialog, ?open=alert-dialog or ?open=sheet so a screenshot can capture it without a click."
          >
            <Panel>
              <Row label="links">
                <Button variant="outline" asChild><a href="?open=dialog">Open dialog</a></Button>
                <Button variant="outline" asChild><a href="?open=alert-dialog">Open alert dialog</a></Button>
                <Button variant="outline" asChild><a href="?open=sheet">Open sheet</a></Button>
                <Button variant="ghost" asChild><a href="?">Close</a></Button>
              </Row>
            </Panel>
          </Section>
        </div>
      </div>

      <Dialog open={open === "dialog"}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Schedule this post</DialogTitle>
            <DialogDescription>
              Pick a time. The post publishes to every account you select.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="d-when">Publish at</Label>
              <Input id="d-when" defaultValue="Tue 12 Mar, 09:00" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="d-note">Note</Label>
              <Textarea id="d-note" placeholder="Optional note for your editor" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" asChild><a href="?">Cancel</a></Button>
            <Button>Schedule</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={open === "alert-dialog"}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this post?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone. The scheduled publish will be cancelled.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild><a href="?">Keep it</a></AlertDialogCancel>
            <AlertDialogAction variant="destructive">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={open === "sheet"}>
        <SheetContent side="right">
          <SheetHeader>
            <SheetTitle>Post details</SheetTitle>
            <SheetDescription>Everything about this scheduled cut.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Badge variant="success">Published</Badge>
              <Badge variant="pill">42,110 views</Badge>
            </div>
            <Separator />
            <div className="space-y-1.5">
              <Label htmlFor="s-cap">Caption</Label>
              <Textarea id="s-cap" defaultValue="Behind the scenes of the spring shoot." />
            </div>
          </div>
          <SheetFooter>
            <Button variant="ghost" asChild><a href="?">Close</a></Button>
            <Button>Save</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </TooltipProvider>
  );
}
