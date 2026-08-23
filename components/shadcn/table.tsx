import * as React from "react"

import { cn } from "@/lib/utils"

// Density context (redesign plan §1). `dense` tables use 32px rows via a
// data-attribute the cell/row/head styles react to — additive, opt-in, and
// leaves the default (comfortable) table untouched.
const TableDensityContext = React.createContext<boolean>(false)

interface TableProps extends React.HTMLAttributes<HTMLTableElement> {
  dense?: boolean
}

const Table = React.forwardRef<HTMLTableElement, TableProps>(
  ({ className, dense = false, ...props }, ref) => (
    <TableDensityContext.Provider value={dense}>
      <div className="table-scroll relative w-full overflow-auto">
        <table
          ref={ref}
          data-density={dense ? "dense" : "default"}
          className={cn("w-full caption-bottom border-collapse text-[13px] tracking-[-0.006em]", className)}
          {...props}
        />
      </div>
    </TableDensityContext.Provider>
  )
)
Table.displayName = "Table"

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead ref={ref} className={cn("[&_tr]:border-b [&_tr]:border-[var(--glass-border)]", className)} {...props} />
))
TableHeader.displayName = "TableHeader"

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tbody
    ref={ref}
    className={cn("[&_tr:last-child]:border-0", className)}
    {...props}
  />
))
TableBody.displayName = "TableBody"

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn(
      "border-t border-[var(--glass-border)] bg-[var(--surface-hover)] font-medium [&>tr]:last:border-b-0",
      className
    )}
    {...props}
  />
))
TableFooter.displayName = "TableFooter"

const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement>
>(({ className, ...props }, ref) => {
  const dense = React.useContext(TableDensityContext)
  return (
    <tr
      ref={ref}
      className={cn(
        "border-b border-[var(--glass-border)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] data-[state=selected]:bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]",
        dense && "h-8",
        className
      )}
      {...props}
    />
  )
})
TableRow.displayName = "TableRow"

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => {
  const dense = React.useContext(TableDensityContext)
  return (
    <th
      ref={ref}
      className={cn(
        "h-9 px-3 text-left align-middle text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-faint)] [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        dense && "h-8 py-1",
        className
      )}
      {...props}
    />
  )
})
TableHead.displayName = "TableHead"

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => {
  const dense = React.useContext(TableDensityContext)
  return (
    <td
      ref={ref}
      className={cn(
        "px-3 py-2 align-middle text-[var(--text-body)] [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        dense && "py-1",
        className
      )}
      {...props}
    />
  )
})
TableCell.displayName = "TableCell"

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption
    ref={ref}
    className={cn("mt-3 text-[12px] text-[var(--text-muted)]", className)}
    {...props}
  />
))
TableCaption.displayName = "TableCaption"

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
