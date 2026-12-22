import type { Computation } from "@hostry/client-core";
import { formatBasisPoints, formatIst, type BreakdownRow } from "@hostry/ui-kit";
import { linesOfCheck, lineTotalPaise } from "../domain/lines";
import { floorView, effectiveTableId, type TableView } from "../domain/table-state";
import type { BillRequest, Check, CheckPresent, DiningTable, Kot, KotLine, OpRow, OrderLine, OrderLineCancel, Seating, SeatingMerge, SeatingMove } from "../domain/rows";
import { previewCheck } from "../data/trading/billing";
import type { App } from "./app-state";

/** Checks that are still real: not cancelled and not merged away. */
export function liveChecks(app: App): Check[] {
  const snap = app.snap();
  const gone = new Set(snap.list("check_cancel").map((c) => c.check_id as string));
  return snap.list<Check>("check").filter((c) => !gone.has(c.id));
}

export function floor(app: App): TableView[] {
  const snap = app.snap();
  return floorView({
    tables: snap.list<DiningTable>("dining_table"),
    seatings: snap.list<Seating>("seating"),
    checks: liveChecks(app),
    presents: snap.list<CheckPresent>("check_present"),
    requests: snap.list<BillRequest>("bill_request"),
    kots: snap.list<Kot>("kot"),
    kotLines: snap.list<KotLine>("kot_line"),
    moves: snap.list<SeatingMove>("seating_move"),
    merges: snap.list<SeatingMerge>("seating_merge"),
    nowMs: app.nowMs(),
  });
}

export function linesOf(app: App, checkId: string | undefined): OrderLine[] {
  if (!checkId) return [];
  const snap = app.snap();
  return linesOfCheck(checkId, snap.list<OrderLine>("order_line"), snap.list<OrderLineCancel>("order_line_cancel"));
}

export function draftCount(lines: readonly OrderLine[]): number {
  return lines.filter((l) => l.state === "draft").length;
}

/** Total and tax breakdown of a check from the same calculation the bill will use; undefined for an empty check. */
export function totals(app: App, checkId: string | undefined): { c: Computation; total: number } | undefined {
  if (!checkId) return undefined;
  try {
    const p = previewCheck((e) => app.snap().list(e), app.rt.ctx.outletId, checkId, app.nowMs());
    return p ? { c: p.c, total: p.c.result.total_paise } : undefined;
  } catch {
    return undefined; // no rule set yet on this device: show lines at menu price instead of a wrong tax figure
  }
}

/** The rows above a total, from the same calculation the bill uses (RS13 totals block, RS15 breakdown). */
export function totalRows(app: App, c: Computation | undefined): BreakdownRow[] {
  const r = c?.result;
  if (!r) return [];
  const out: BreakdownRow[] = [{ id: "subtotal", label: app.t("tender.subtotal"), amountPaise: r.gross_paise }];
  const disc = r.line_discount_paise + r.bill_discount_paise;
  if (disc > 0) {
    // The percent names the bill discount only: not when line discounts are part of the sum.
    const pct = c.billDiscount?.kind === "percent" && r.line_discount_paise === 0 ? ` ${formatBasisPoints(c.billDiscount.value)}%` : "";
    out.push({ id: "discount", label: `${app.t("tender.discount")}${pct}`, amountPaise: -disc });
  }
  if (r.service_charge_paise > 0) out.push({ id: "service", label: app.t("tender.service"), amountPaise: r.service_charge_paise });
  if (r.packing_paise > 0) out.push({ id: "packing", label: app.t("tender.packing"), amountPaise: r.packing_paise });
  const tax = r.cgst_paise + r.sgst_paise;
  if (tax > 0) out.push({ id: "tax", label: app.t(c.input.price_mode === "inclusive" ? "tender.tax.included" : "tender.tax"), amountPaise: tax });
  if (r.round_off_paise !== 0) out.push({ id: "round", label: app.t("tender.roundoff"), amountPaise: r.round_off_paise });
  return out;
}

/** How often a check's pre-bill was shown and when last (the time comes from the op that recorded it). */
export function presentedAt(app: App, checkId: string | undefined): { count: number; time: string } | undefined {
  if (!checkId) return undefined;
  const snap = app.snap();
  const mine = snap.list<CheckPresent>("check_present").filter((p) => p.check_id === checkId);
  if (mine.length === 0) return undefined;
  const ids = new Set(mine.map((p) => p.id));
  const at = snap
    .list<OpRow>("_op")
    .filter((o) => o.muts.some((m) => m.e === "check_present" && ids.has(m.id)))
    .map((o) => o.at)
    .sort()
    .at(-1);
  return { count: mine.length, time: at ? formatIst(at) : "" };
}

export function menuTotal(lines: readonly OrderLine[]): number {
  return lines.reduce((s, l) => s + lineTotalPaise(l), 0);
}

export function tableOfSeating(app: App, seatingId: string | undefined): DiningTable | undefined {
  if (!seatingId) return undefined;
  const snap = app.snap();
  const s = snap.get<Seating>("seating", seatingId);
  if (!s) return undefined;
  return snap.get<DiningTable>("dining_table", effectiveTableId(s, snap.list<SeatingMove>("seating_move")));
}

/** The open check a table's order screen works on: the selected bill tab, else the first open one. */
export function checksOfTable(app: App, tableId: string | undefined): Check[] {
  if (!tableId) return [];
  const v = floor(app).find((x) => x.table.id === tableId);
  return v?.checks ?? [];
}

/** Counter checks still open (held orders and pending pickups). */
export function openCounterChecks(app: App): Check[] {
  return liveChecks(app).filter((c) => !c.seating_id && c.status === "open");
}

/** The bill as a person says it: its number once issued, else the table or token (with the bill label). */
export function billName(app: App, checkId: string | undefined): string {
  if (!checkId) return "";
  const snap = app.snap();
  const check = snap.get<Check>("check", checkId);
  if (!check) return "";
  const bill = check.bill_id ? snap.get<Check & { number?: string }>("bill", check.bill_id) : undefined;
  if (bill?.number) return bill.number;
  const table = tableOfSeating(app, check.seating_id)?.name;
  if (table) return check.label ? `${table} ${check.label}` : table;
  return app.t("counter.token", { n: check.token_no ?? 0 });
}

/** The op that first wrote a row: when, and by whom. */
export function writtenBy(app: App, entity: string, id: string): OpRow | undefined {
  return app.snap().list<OpRow>("_op").find((o) => o.muts.some((m) => m.e === entity && m.id === id));
}

export function minutesAgo(app: App, iso: string | undefined): number {
  return iso ? Math.max(0, Math.floor((app.nowMs() - Date.parse(iso)) / 60_000)) : 0;
}
