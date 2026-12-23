import { createMemo, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { BillRow, CreditNoteRow, PaymentRow } from "@hostry/client-core";
import { Button, EmptyState, ExceptionRow, formatBasisPoints, formatIst, formatMoney, StatTile } from "@hostry/ui-kit";
import { zTotals } from "../../domain/shift-day";
import { lineTotalPaise } from "../../domain/lines";
import type { Check, DayClose, OpRow, OrderLine, OrderLineCancel, ReasonCode } from "../../domain/rows";
import { openDayOf } from "../../data/trading";
import { useApp, type View } from "../app-state";
import { billName, totals, writtenBy } from "../selectors";
import { ScreenHeader } from "../common";

/** Today's figures from this device (data as of now), computed from the document rows of the open business date. */
function useToday() {
  const app = useApp();
  return createMemo(() => {
    const snap = app.snap();
    const day = openDayOf((e) => snap.list(e));
    const date = day?.business_date ?? snap.list<BillRow>("bill").map((b) => b.business_date).sort().pop() ?? "";
    return { date, z: zTotals(date, snap.list<BillRow & { id: string }>("bill"), snap.list<PaymentRow & { id: string }>("payment"), snap.list<CreditNoteRow & { id: string }>("credit_note")) };
  });
}

/** RS25: owner home. Live day figures from this device, and the way to reports, exceptions, settings, menu and day close. */
export function OwnerHome(): JSX.Element {
  const app = useApp();
  const today = useToday();
  return (
    <section data-testid="owner-screen">
      <h1>{app.t("owner.title")}</h1>
      <p data-testid="owner-asof">{app.t("owner.asof", { date: today().date })}</p>
      <StatTile label={app.t("owner.sales")} value={formatMoney(today().z.total)} data-testid="owner-sales" />
      <StatTile label={app.t("owner.bills")} value={String(today().z.billCount)} data-testid="owner-bills" />
      <For each={Object.entries(today().z.tenders)}>{([k, v]) => <StatTile label={app.t(`tender.kind.${k}`)} value={formatMoney(v)} data-testid={`owner-tender-${k}`} />}</For>
      <div class="app-actions">
        <Button variant="secondary" data-testid="owner-reports" onClick={() => app.go({ id: "reports" })}>
          {app.t("owner.reports")}
        </Button>
        <Button variant="secondary" data-testid="owner-exceptions" onClick={() => app.go({ id: "exceptions" })}>
          {app.t("owner.exceptions")}
        </Button>
        <Button variant="secondary" data-testid="owner-bills-list" onClick={() => app.go({ id: "bills" })}>
          {app.t("bills.title")}
        </Button>
        <Button variant="secondary" data-testid="owner-menu" onClick={() => app.go({ id: "menu" })}>
          {app.t("owner.menu")}
        </Button>
        <Button variant="secondary" data-testid="owner-settings" onClick={() => app.go({ id: "settings" })}>
          {app.t("owner.settings")}
        </Button>
        <Button variant="secondary" data-testid="owner-setup" onClick={() => app.go({ id: "setup" })}>
          {app.t("owner.setup")}
        </Button>
        <Show when={app.can("day.close")}>
          <Button data-testid="owner-dayclose" onClick={() => app.go({ id: "dayclose" })}>
            {app.t("dayclose.title")}
          </Button>
        </Show>
        <Show when={app.can("shift.close")}>
          <Button variant="secondary" data-testid="owner-shiftclose" onClick={() => app.go({ id: "shiftclose" })}>
            {app.t("shiftclose.title")}
          </Button>
        </Show>
        <Button variant="secondary" data-testid="owner-print" onClick={() => app.go({ id: "print" })}>
          {app.t("print.title")}
        </Button>
      </div>
    </section>
  );
}

/** RS26: the open-day report from this device. A multi-day report needs the internet and says so (RM-X5). */
export function Reports(): JSX.Element {
  const app = useApp();
  const today = useToday();
  const items = createMemo(() => {
    const snap = app.snap();
    const date = today().date;
    const billIds = new Set(snap.list<BillRow & { id: string }>("bill").filter((b) => b.business_date === date).map((b) => b.id));
    const by = new Map<string, { qty: number; net: number }>();
    for (const l of snap.list<{ bill_id: string; item_name: string; qty_milli: number; net_paise: number }>("bill_line")) {
      if (!billIds.has(l.bill_id)) continue;
      const cur = by.get(l.item_name) ?? { qty: 0, net: 0 };
      by.set(l.item_name, { qty: cur.qty + l.qty_milli, net: cur.net + l.net_paise });
    }
    return [...by.entries()].sort((a, b) => b[1].net - a[1].net).slice(0, 10);
  });
  const zReports = createMemo(() => app.snap().list<DayClose & { tenders_json?: string }>("day_close").slice().sort((a, b) => b.z_number.localeCompare(a.z_number)));
  const tendersOf = (z: { tenders_json?: string }) => (z.tenders_json ? (JSON.parse(z.tenders_json) as Record<string, number>) : {});
  return (
    <section data-testid="reports-screen">
      <ScreenHeader title={app.t("reports.title")} />
      <p data-testid="reports-asof">{app.t("owner.asof", { date: today().date })}</p>
      <StatTile label={app.t("owner.sales")} value={formatMoney(today().z.total)} />
      <StatTile label={app.t("reports.tax")} value={formatMoney(today().z.cgst + today().z.sgst)} />
      <StatTile label={app.t("reports.creditnotes")} value={formatMoney(today().z.creditNoteTotal)} />
      <h2>{app.t("reports.tenders")}</h2>
      <For each={Object.entries(today().z.tenders)}>{([k, v]) => <StatTile label={app.t(`tender.kind.${k}`)} value={formatMoney(v)} data-testid={`reports-tender-${k}`} />}</For>
      <h2>{app.t("reports.top")}</h2>
      <ul class="app-list" data-testid="reports-items">
        <For each={items()}>
          {([name, v]) => (
            <li>
              {name} x{v.qty / 1000} - {formatMoney(v.net)}
            </li>
          )}
        </For>
      </ul>
      <h2>{app.t("reports.z")}</h2>
      <Show when={zReports().length > 0} fallback={<p data-testid="reports-z-empty">{app.t("reports.z.empty")}</p>}>
        <For each={zReports()}>
          {(z) => (
            <details data-testid={`z-${z.id}`}>
              <summary>
                {z.z_number} - {formatMoney(z.total_paise)}
              </summary>
              <p>
                {app.t("owner.bills")}: {z.bill_count}
              </p>
              <For each={Object.entries(tendersOf(z))}>
                {([k, v]) => (
                  <p>
                    {app.t(`tender.kind.${k}`)}: {formatMoney(v)}
                  </p>
                )}
              </For>
            </details>
          )}
        </For>
      </Show>
      <Show when={app.sync().upstream === "none" || app.sync().upstream === "hub"}>
        <p data-testid="reports-needs-internet">{app.t("reports.multiday.offline")}</p>
      </Show>
    </section>
  );
}

type Exception = { id: string; message: string; detail: string; kind: "warning" | "danger"; open?: View };

/** RS24: exceptions a manager should look at. Each row names the bill or table, amount, member, approver, time and reason. */
export function Exceptions(): JSX.Element {
  const app = useApp();
  const list = createMemo(() => {
    const snap = app.snap();
    const ops = snap.list<OpRow>("_op");
    const out: Exception[] = [];
    const time = (at: string | undefined) => (at ? formatIst(at) : "");
    const reason = (id: string | undefined) => {
      const key = id ? (snap.get<ReasonCode>("reason_code", id)?.label_key ?? "") : "";
      return key ? app.t(key) : "";
    };
    // The manager who approved the op (a member's own PIN is not a second person).
    const approver = (o: OpRow | undefined) => {
      const grant = o?.approval ? ops.find((g) => g.intent === "approval.grant" && g.approval === o.approval) : undefined;
      return grant ? app.t("exceptions.approvedby", { who: app.nameOf(grant.actor) }) : "";
    };
    const join = (...parts: string[]) => parts.filter(Boolean).join(" - ");
    const target = (checkId: string): View => {
      const billId = snap.get<Check>("check", checkId)?.bill_id;
      return billId ? { id: "bills", billId } : { id: "review", checkId };
    };
    for (const b of snap.list<BillRow & { id: string }>("bill")) {
      if (b.book_total_paise === undefined || b.book_total_paise === b.total_paise) continue;
      const o = writtenBy(app, "bill", b.id);
      out.push({ id: `book-${b.id}`, kind: "danger", message: app.t("exceptions.book", { number: b.number, book: formatMoney(b.book_total_paise), ours: formatMoney(b.total_paise) }), detail: join(o ? app.nameOf(o.actor) : "", time(o?.at)), open: { id: "bills", billId: b.id } });
    }
    for (const c of snap.list<OrderLineCancel>("order_line_cancel")) {
      if (c.kind !== "cancel" || !c.wastage) continue;
      const line = snap.get<OrderLine>("order_line", c.order_line_id);
      const o = writtenBy(app, "order_line_cancel", c.id);
      const amount = line ? lineTotalPaise({ ...line, qty_milli: c.qty_milli }) : 0;
      out.push({
        id: `waste-${c.id}`,
        kind: "warning",
        message: app.t("exceptions.wastage", { who: o ? app.nameOf(o.actor) : "", qty: c.qty_milli / 1000, item: line?.name ?? "" }),
        detail: join(billName(app, line?.check_id), formatMoney(amount), approver(o), time(o?.at), reason(c.reason_code_id)),
        ...(line ? { open: target(line.check_id) } : {}),
      });
    }
    for (const o of ops) {
      if (o.intent !== "bill.discount.over_limit") continue;
      const checkId = o.muts.find((m) => m.e === "check")?.id;
      const check = checkId ? snap.get<Check>("check", checkId) : undefined;
      if (!checkId || !check) continue;
      const bill = check.bill_id ? snap.get<BillRow & { id: string }>("bill", check.bill_id) : undefined;
      const mark = snap.list<{ id: string; kind?: string; approval_id?: string; amount_paise: number; bp: number }>("_local").find((r) => r.kind === "discount_approved" && r.approval_id === o.approval);
      const sum = totals(app, checkId)?.c.result;
      const amount = bill?.discount_paise ?? (sum ? sum.line_discount_paise + sum.bill_discount_paise : 0);
      // The figures this op recorded, not what the check holds since (it may have been removed or replaced).
      const f = o.muts.find((m) => m.e === "check")?.f;
      const value = Number(f?.discount_value ?? 0);
      // Never worked out from the bill as it is now: nobody approved that figure. An approval taken on another device has
      // only what it bound, a percent or an amount.
      const who = { who: app.nameOf(o.actor), bill: billName(app, checkId) };
      const message = mark
        ? app.t("exceptions.discount", { ...who, pct: formatBasisPoints(mark.bp), amount: formatMoney(mark.amount_paise) })
        : f?.discount_kind === "percent"
          ? app.t("exceptions.discount.percent", { ...who, pct: formatBasisPoints(value) })
          : app.t("exceptions.discount.amount", { ...who, amount: formatMoney(value) });
      const changed = f?.discount_kind !== check.discount_kind || value !== check.discount_value;
      out.push({
        id: `disc-${o.id}`,
        kind: "warning",
        message,
        detail: join(approver(o), time(o.at), reason(f?.discount_reason_code_id as string | undefined), changed ? app.t("exceptions.discount.now", { amount: formatMoney(amount) }) : ""),
        open: target(checkId),
      });
    }
    return out;
  });
  return (
    <section data-testid="exceptions-screen">
      <ScreenHeader title={app.t("exceptions.title")} />
      <Show when={list().length > 0} fallback={<EmptyState title={app.t("exceptions.empty")} />}>
        <ul class="app-list">
          <For each={list()}>
            {(x) => <ExceptionRow id={x.id} message={x.message} detail={x.detail} kind={x.kind} {...(x.open ? { onOpen: () => app.go(x.open as View) } : {})} />}
          </For>
        </ul>
      </Show>
    </section>
  );
}
