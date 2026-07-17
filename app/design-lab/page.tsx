"use client"

/**
 * /design-lab — the owner's review surface for the shadcn primitive kit
 * (R0 redesign). NOT linked in any nav. Renders every installed primitive in
 * BOTH themes side by side (each panel re-declares the theme vars via a
 * `.light` / `.dark` wrapper), plus a compact-density demo and both
 * RippleLoader variants. Bridge tokens map shadcn onto TODAY's palette —
 * the deferred visual-language pass (plan §§1–3) is NOT applied here.
 */

import * as React from "react"
import { useForm } from "react-hook-form"
import { Bell, Check, ChevronRight, Search } from "lucide-react"

import { Button } from "@/components/shadcn/button"
import { Input } from "@/components/shadcn/input"
import { Textarea } from "@/components/shadcn/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select"
import { Checkbox } from "@/components/shadcn/checkbox"
import { RadioGroup, RadioGroupItem } from "@/components/shadcn/radio-group"
import { Switch } from "@/components/shadcn/switch"
import { Label } from "@/components/shadcn/label"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/shadcn/form"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/shadcn/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/shadcn/alert-dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/shadcn/sheet"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/shadcn/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/shadcn/table"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/shadcn/card"
import { Badge } from "@/components/shadcn/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/shadcn/tabs"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/shadcn/accordion"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/shadcn/command"
import { Skeleton } from "@/components/shadcn/skeleton"
import { Separator } from "@/components/shadcn/separator"
import { Avatar, AvatarFallback } from "@/components/shadcn/avatar"
import { ScrollArea } from "@/components/shadcn/scroll-area"
import { Toggle } from "@/components/shadcn/toggle"
import { ToggleGroup, ToggleGroupItem } from "@/components/shadcn/toggle-group"
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/shadcn/pagination"
import { Progress } from "@/components/shadcn/progress"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/shadcn/breadcrumb"
import { Alert, AlertDescription, AlertTitle } from "@/components/shadcn/alert"
import { Toaster } from "@/components/shadcn/sonner"
import { RippleLoader } from "@/components/shadcn/ripple-loader"
import { toast } from "sonner"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <div className="flex flex-wrap items-start gap-3">{children}</div>
    </section>
  )
}

function DemoForm() {
  const form = useForm<{ handle: string }>({ defaultValues: { handle: "" } })
  return (
    <Form {...form}>
      <form className="w-full max-w-sm space-y-3" onSubmit={form.handleSubmit(() => {})}>
        <FormField
          control={form.control}
          name="handle"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Handle</FormLabel>
              <FormControl>
                <Input placeholder="@creator" {...field} />
              </FormControl>
              <FormDescription>Your public @handle.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button type="submit" size="sm">
          Save
        </Button>
      </form>
    </Form>
  )
}

function Showcase() {
  return (
    <div className="space-y-8">
      <Section title="Buttons (default = 36px, compact = 32px, touch = 44px)">
        <Button>Default</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Destructive</Button>
        <Button variant="link">Link</Button>
        <Button size="sm">sm</Button>
        <Button size="compact">compact</Button>
        <Button size="lg">lg</Button>
        <Button size="touch">touch</Button>
      </Section>

      <Section title="Inputs & controls">
        <Input placeholder="Text input" className="max-w-xs" />
        <Textarea placeholder="Textarea" className="max-w-xs" />
        <Select>
          <SelectTrigger className="w-[180px]">
            <SelectValue placeholder="Select…" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Option A</SelectItem>
            <SelectItem value="b">Option B</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Checkbox id="cb" />
          <Label htmlFor="cb">Checkbox</Label>
        </div>
        <RadioGroup defaultValue="1" className="flex gap-3">
          <div className="flex items-center gap-2">
            <RadioGroupItem value="1" id="r1" />
            <Label htmlFor="r1">One</Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="2" id="r2" />
            <Label htmlFor="r2">Two</Label>
          </div>
        </RadioGroup>
        <div className="flex items-center gap-2">
          <Switch id="sw" />
          <Label htmlFor="sw">Switch</Label>
        </div>
      </Section>

      <Section title="Form (react-hook-form)">
        <DemoForm />
      </Section>

      <Section title="Overlays (triggers)">
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Dialog</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Dialog title</DialogTitle>
              <DialogDescription>Dialog description.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button>Confirm</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive">Alert dialog</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Are you sure?</AlertDialogTitle>
              <AlertDialogDescription>
                The standardized destructive confirmation.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive">Delete</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline">Sheet</Button>
          </SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Sheet title</SheetTitle>
              <SheetDescription>Slide-out panel.</SheetDescription>
            </SheetHeader>
          </SheetContent>
        </Sheet>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">Dropdown</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel>Menu</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem>Item one</DropdownMenuItem>
            <DropdownMenuItem>Item two</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline">Popover</Button>
          </PopoverTrigger>
          <PopoverContent>Popover content.</PopoverContent>
        </Popover>

        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline">Tooltip</Button>
            </TooltipTrigger>
            <TooltipContent>Tooltip content</TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <Button
          variant="outline"
          onClick={() => toast("Sonner toast", { description: "Restyled to tokens." })}
        >
          Toast
        </Button>
      </Section>

      <Section title="Data display">
        <Table className="max-w-md">
          <TableHeader>
            <TableRow>
              <TableHead>Creator</TableHead>
              <TableHead>Posts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>@ripple</TableCell>
              <TableCell>128</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>@wave</TableCell>
              <TableCell>64</TableCell>
            </TableRow>
          </TableBody>
        </Table>

        <Card className="w-64">
          <CardHeader>
            <CardTitle>Card title</CardTitle>
            <CardDescription>Card description.</CardDescription>
          </CardHeader>
          <CardContent>Card body content.</CardContent>
          <CardFooter>
            <Button size="sm">Action</Button>
          </CardFooter>
        </Card>

        <div className="flex flex-wrap gap-2">
          <Badge>Default</Badge>
          <Badge variant="secondary">Secondary</Badge>
          <Badge variant="outline">Outline</Badge>
          <Badge variant="destructive">Destructive</Badge>
        </div>
      </Section>

      <Section title="Navigation & structure">
        <Tabs defaultValue="one" className="w-64">
          <TabsList>
            <TabsTrigger value="one">One</TabsTrigger>
            <TabsTrigger value="two">Two</TabsTrigger>
          </TabsList>
          <TabsContent value="one">Tab one content.</TabsContent>
          <TabsContent value="two">Tab two content.</TabsContent>
        </Tabs>

        <Accordion type="single" collapsible className="w-64">
          <AccordionItem value="a">
            <AccordionTrigger>Section A</AccordionTrigger>
            <AccordionContent>Accordion A content.</AccordionContent>
          </AccordionItem>
          <AccordionItem value="b">
            <AccordionTrigger>Section B</AccordionTrigger>
            <AccordionContent>Accordion B content.</AccordionContent>
          </AccordionItem>
        </Accordion>

        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="#">Home</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>Design Lab</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        <Pagination>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious href="#" />
            </PaginationItem>
            <PaginationItem>
              <PaginationLink href="#">1</PaginationLink>
            </PaginationItem>
            <PaginationItem>
              <PaginationNext href="#" />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </Section>

      <Section title="Command palette">
        <Command className="max-w-sm rounded-lg border">
          <CommandInput placeholder="Search…" />
          <CommandList>
            <CommandEmpty>No results.</CommandEmpty>
            <CommandGroup heading="Actions">
              <CommandItem>
                <Search className="mr-2 h-4 w-4" /> Search
              </CommandItem>
              <CommandItem>
                <Bell className="mr-2 h-4 w-4" /> Notifications
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </Section>

      <Section title="Feedback & misc">
        <Alert className="max-w-md">
          <AlertTitle>Heads up</AlertTitle>
          <AlertDescription>An informational alert.</AlertDescription>
        </Alert>
        <div className="w-64 space-y-2">
          <Progress value={62} />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <Separator className="my-2" />
        <Avatar>
          <AvatarFallback>RG</AvatarFallback>
        </Avatar>
        <ScrollArea className="h-24 w-48 rounded-md border p-2 text-sm">
          <p>Scrollable region.</p>
          {Array.from({ length: 8 }).map((_, i) => (
            <p key={i}>Row {i + 1}</p>
          ))}
        </ScrollArea>
        <Toggle aria-label="Toggle bold">B</Toggle>
        <ToggleGroup type="single">
          <ToggleGroupItem value="l">L</ToggleGroupItem>
          <ToggleGroupItem value="c">C</ToggleGroupItem>
          <ToggleGroupItem value="r">R</ToggleGroupItem>
        </ToggleGroup>
      </Section>

      <Section title="Compact density (32px rows / 36px controls / dense form)">
        <Table dense className="max-w-md">
          <TableHeader>
            <TableRow>
              <TableHead>Creator</TableHead>
              <TableHead>Views</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {["@one", "@two", "@three", "@four"].map((h, i) => (
              <TableRow key={h}>
                <TableCell>{h}</TableCell>
                <TableCell className="nums">{(i + 1) * 1234}</TableCell>
                <TableCell>
                  <Check className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-col gap-2">
          <Input className="w-56" placeholder="36px control" />
          <div className="flex gap-2">
            <Button size="compact">Compact 32px</Button>
            <Button>Default 36px</Button>
            <Button size="touch">Touch 44px</Button>
          </div>
        </div>
      </Section>

      <Section title="RippleLoader — inline variant">
        <RippleLoader variant="inline" />
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          in a button:
          <Button disabled>
            <RippleLoader variant="inline" label="SAVING" className="mr-1" />
          </Button>
        </span>
      </Section>

      <Section title="RippleLoader — full-screen drop (bounded preview)">
        <div className="relative h-64 w-full max-w-md overflow-hidden rounded-lg border">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      </Section>
    </div>
  )
}

function ThemePanel({ theme }: { theme: "light" | "dark" }) {
  return (
    <div className={theme}>
      <div className="rounded-xl border border-border bg-background p-6 text-foreground">
        <div className="mb-6 flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {theme} theme
          </span>
          <Separator className="flex-1" />
        </div>
        <Showcase />
      </div>
    </div>
  )
}

export default function DesignLabPage() {
  const [showDrop, setShowDrop] = React.useState(false)

  // The managed drop overlay outlives its component and finishes with the
  // reveal wipe — auto-dismiss so the preview demonstrates the whole cycle
  // (drop → crest train → wipe) without relying on a click target.
  React.useEffect(() => {
    if (!showDrop) return
    const timer = setTimeout(() => setShowDrop(false), 4500)
    return () => clearTimeout(timer)
  }, [showDrop])

  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <Toaster />
      <header className="mb-8 space-y-2">
        <h1 className="text-2xl font-bold text-foreground">Design Lab</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          shadcn primitive kit mapped onto today&apos;s palette (R0 redesign,
          additive). Every primitive in both themes, compact-density demo, and
          both RippleLoader variants. The deferred visual-language pass (plan
          §§1–3) is not applied here.
        </p>
        <Button variant="outline" size="sm" onClick={() => setShowDrop(true)}>
          <ChevronRight className="mr-1 h-4 w-4" /> Preview full-screen drop
        </Button>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <ThemePanel theme="light" />
        <ThemePanel theme="dark" />
      </div>

      {showDrop ? (
        <div onClick={() => setShowDrop(false)}>
          <RippleLoader variant="drop" />
        </div>
      ) : null}
    </div>
  )
}
