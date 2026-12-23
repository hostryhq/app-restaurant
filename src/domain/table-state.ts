import { linesOfCheck } from "./lines";
import type { Check, CheckPresent, BillRequest, DiningTable, Kot, KotLine, OrderLine, OrderLineCancel, Seating, SeatingMerge, SeatingMove } from "./rows";

export type TableTileState = "free" | "occupied" | "billed" | "ready" | "attention";

export type TableView = {
  table: DiningTable;
  state: TableTileState;
  /** Open seating, when occupied. */
  seating?: Seating;
  checks: Check[];
  /** The waiter pressed Bill please and no one has presented since. */
  billRequested: boolean;
  /** Minutes since the seating opened (0 when free). */
  minutes: number;
};

/** Table a seating sits at now: the latest move (ids are time-sortable), else where it opened. */
export function effectiveTableId(seating: Seating, moves: readonly SeatingMove[]): string {
  const m = moves.filter((x) => x.seating_id === seating.id).sort((a, b) => a.id.localeCompare(b.id));
  return m.length ? m[m.length - 1]!.to_table_id : seating.table_id;
}

/** absorbed seating id -> kept seating id (ADR-0014: merge is an append; the absorbed seating is closed by rank). */
export function mergeMap(merges: readonly SeatingMerge[]): Map<string, string> {
  return new Map(merges.map((m) => [m.absorbed_seating_id, m.kept_seating_id]));
}

export type OccupancyInput = {
  seatings: readonly Seating[];
  /** Checks that are still real: not cancelled and not merged away. */
  checks: readonly Check[];
  merges: readonly SeatingMerge[];
  lines: readonly OrderLine[];
  cancels: readonly OrderLineCancel[];
  bills: ReadonlyArray<{ id: string; total_paise: number; replaces_bill_id?: string }>;
  payments: ReadonlyArray<{ bill_id?: string; amount_paise: number }>;
  creditNotes: ReadonlyArray<{ bill_id: string; total_paise: number }>;
};

export function occupancyInput(list: (entity: string) => readonly unknown[]): OccupancyInput {
  const of = <R>(entity: string) => list(entity) as unknown as R[];
  const gone = new Set(of<{ check_id: string }>("check_cancel").map((c) => c.check_id));
  return {
    seatings: of("seating"),
    checks: of<Check>("check").filter((c) => !gone.has(c.id)),
    merges: of("seating_merge"),
    lines: of("order_line"),
    cancels: of("order_line_cancel"),
    bills: of("bill"),
    payments: of("payment"),
    creditNotes: of("credit_note"),
  };
}

/** A seating with every seating merged into it, at any depth. */
export type SeatingGroup = {
  seating: Seating;
  ids: string[];
  checks: Check[];
  /** An open check holds lines. */
  live: boolean;
  /** A bill (or its re-bill replacement) is not fully paid. */
  owed: boolean;
  occupied: boolean;
};

/** Where a seating's merges end. Two offline devices can merge into each other: the cycle resolves to its lowest id. */
function rootOf(id: string, merged: ReadonlyMap<string, string>): string {
  const path = [id];
  for (let next = merged.get(id); next !== undefined; next = merged.get(next)) {
    if (path.includes(next)) return path.slice(path.indexOf(next)).sort()[0]!;
    path.push(next);
  }
  return path[path.length - 1]!;
}

function billOwed(billId: string | undefined, i: OccupancyInput): boolean {
  const first = i.bills.find((b) => b.id === billId);
  if (!first) return true;
  // The original and its replacements are netted together: a re-bill after payment leaves nothing to collect.
  const chain = [first];
  for (const b of chain) chain.push(...i.bills.filter((x) => x.replaces_bill_id === b.id && !chain.includes(x)));
  const due = chain.reduce((sum, b) => {
    const credited = i.creditNotes.filter((n) => n.bill_id === b.id).reduce((s, n) => s + n.total_paise, 0);
    const paid = i.payments.filter((p) => p.bill_id === b.id).reduce((s, p) => s + p.amount_paise, 0);
    return sum + b.total_paise - credited - paid;
  }, 0);
  return due > 0;
}

/**
 * Occupancy comes from the checks, not from the seating's status (RM-O15): `closed` is forward-only and is written from
 * what one device held then, so a line or a bill that arrives later must still hold the table. A seating with no bill at
 * all is occupied until it is closed ("Free table").
 */
export function seatingGroups(i: OccupancyInput): SeatingGroup[] {
  const merged = mergeMap(i.merges);
  const rootId = new Map(i.seatings.map((s) => [s.id, rootOf(s.id, merged)]));
  return i.seatings
    .filter((s) => rootId.get(s.id) === s.id)
    .map((seating) => {
      const ids = i.seatings.filter((s) => rootId.get(s.id) === seating.id).map((s) => s.id);
      const checks = i.checks.filter((c) => c.seating_id !== undefined && ids.includes(c.seating_id));
      const live = checks.some((c) => c.status === "open" && linesOfCheck(c.id, i.lines, i.cancels).length > 0);
      const owed = checks.some((c) => c.status === "billed" && billOwed(c.bill_id, i));
      const settled = checks.some((c) => c.status !== "open");
      return { seating, ids, checks, live, owed, occupied: live || owed || (!settled && seating.status !== "closed") };
    });
}

export type FloorInput = OccupancyInput & {
  tables: readonly DiningTable[];
  presents: readonly CheckPresent[];
  requests: readonly BillRequest[];
  kots: readonly Kot[];
  kotLines: readonly KotLine[];
  moves?: readonly SeatingMove[];
  nowMs: number;
};

/**
 * Tile state of every table (RS03, RM-F2), derived from the rows, never stored. Order of precedence: attention (two
 * occupied seatings on one table), ready (a kitchen item is ready and not served), billed (presented, or a bill not fully
 * paid), occupied, free. State is shown as icon + text + colour by the tile; this function only decides which.
 */
export function floorView(i: FloorInput): TableView[] {
  const occupied = seatingGroups(i).filter((g) => g.occupied);
  return [...i.tables]
    .filter((t) => t.active !== false)
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
    .map((table) => {
      const here = occupied.filter((g) => effectiveTableId(g.seating, i.moves ?? []) === table.id);
      const group = here[0];
      const seating = group?.seating;
      // Every open check on the table is reachable, also when a second seating holds it.
      const checks = here.flatMap((g) => g.checks).filter((c) => c.status === "open");
      const checkIds = new Set(here.flatMap((g) => g.checks).map((c) => c.id));
      const kotIds = new Set(i.kots.filter((k) => checkIds.has(k.check_id)).map((k) => k.id));
      const ready = i.kotLines.some((l) => kotIds.has(l.kot_id) && l.status === "ready");
      const presented = checks.length > 0 && checks.every((c) => i.presents.some((p) => p.check_id === c.id));
      const requested = checks.some((c) => i.requests.some((r) => r.check_id === c.id) && !i.presents.some((p) => p.check_id === c.id));
      const billed = group !== undefined && (presented || (group.owed && (!group.live || group.seating.status === "billed")));
      const state: TableTileState = here.length > 1 ? "attention" : !seating ? "free" : ready && !billed ? "ready" : billed ? "billed" : "occupied";
      const opened = seating?.opened_at ? Date.parse(seating.opened_at) : i.nowMs;
      return {
        table,
        state,
        ...(seating ? { seating } : {}),
        checks,
        billRequested: requested,
        minutes: seating ? Math.max(0, Math.floor((i.nowMs - opened) / 60_000)) : 0,
      };
    });
}
