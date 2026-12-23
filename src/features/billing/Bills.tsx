import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { BillRow } from "@hostry/client-core";
import { Button, Card, formatIst, formatMoney, Input, StatusBadge, toasts } from "@hostry/ui-kit";
import { paidOf, recordPayment, reprintBill } from "../../data/trading";
import type { Check } from "../../domain/rows";
import { useApp } from "../app-state";
import { tableOfSeating, writtenBy } from "../selectors";
import { Empty, ScreenHeader } from "../common";

/** RS18: the day's bills, search by number, reprint (DUPLICATE, copy count), take payment on an unpaid bill, credit note. */
export function Bills(props: { billId?: string | undefined }): JSX.Element {
  const app = useApp();
  const [q, setQ] = createSignal("");
  const [selected, setSelected] = createSignal<string | undefined>(props.billId);
  // Time, table or token and tender of a bill, as the row shows them.
  const time = (b: BillRow) => {
    const at = writtenBy(app, "bill", b.id)?.at;
    return at ? formatIst(at) : b.invoice_date;
  };
  const where = (b: BillRow) => {
    const check = b.check_id ? app.snap().get<Check>("check", b.check_id) : undefined;
    return tableOfSeating(app, check?.seating_id)?.name ?? app.t("counter.token", { n: b.token_no ?? 0 });
  };
  const tenders = (b: BillRow) => [...new Set(app.snap().list<{ bill_id: string; tender: string }>("payment").filter((p) => p.bill_id === b.id).map((p) => app.t(`tender.kind.${p.tender}`)))].join(", ");
  const bills = createMemo(() =>
    app
      .snap()
      .list<BillRow & { id: string }>("bill")
      .filter((b) => !q().trim() || b.number.toLowerCase().includes(q().trim().toLowerCase()) || String(b.token_no ?? "") === q().trim())
      .sort((a, b) => b.number.localeCompare(a.number)),
  );
  const sel = createMemo(() => bills().find((b) => b.id === selected()));
  const due = (b: BillRow) => b.total_paise - paidOf((e) => app.snap().list(e), b.id);
  const credited = (b: BillRow) => app.snap().list<{ bill_id: string }>("credit_note").some((n) => n.bill_id === b.id);

  return (
    <section data-testid="bills-screen">
      <ScreenHeader title={app.t("bills.title")} />
      <Input label={app.t("bills.search")} value={q()} data-testid="bills-search" onInput={(e) => setQ(e.currentTarget.value)} />
      <Show when={bills().length > 0} fallback={<Empty text={app.t("bills.empty")} testid="bills-empty" />}>
        <ul class="app-list">
          <For each={bills()}>
            {(b) => (
              <li>
                <Button class={`app-record__open${selected() === b.id ? " app-selected" : ""}`} aria-pressed={selected() === b.id ? "true" : "false"} data-testid={`bill-row-${b.number}`} onClick={() => setSelected(b.id)}>
                  <span>
                    <strong>{b.number}</strong> {time(b)} - {where(b)}
                  </span>
                  <span>
                    <span class="hy-num">{formatMoney(b.total_paise)}</span> {tenders(b)} - {app.t(due(b) > 0 ? "bills.unpaid" : "bills.paid")}
                    {credited(b) ? ` - ${app.t("bills.credited")}` : ""}
                  </span>
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={sel()}>
        <Card title={sel()?.number ?? ""} data-testid="bill-detail">
          <p>
            {formatMoney(sel()?.total_paise ?? 0)} <StatusBadge kind={(sel() ? due(sel() as BillRow) : 0) > 0 ? "warning" : "success"} label={(sel() ? due(sel() as BillRow) : 0) > 0 ? app.t("bills.unpaid") : app.t("bills.paid")} />
          </p>
          <p>{sel()?.invoice_date}</p>
          <Show when={app.can("bill.reprint")}>
            <Button
              data-testid="bill-reprint"
              onClick={() =>
                void app.run(
                  () => reprintBill(app.rt.ctx, selected() as string),
                  (copy) => toasts.show(app.t("bills.reprinted", { n: copy })),
                )
              }
            >
              {app.t("bills.reprint")}
            </Button>
          </Show>
          <Show when={sel() && due(sel() as BillRow) > 0 && app.can("payment.record")}>
            <Button variant="secondary" data-testid="bill-pay-upi" onClick={() => void app.run(() => recordPayment(app.rt.ctx, selected() as string, [{ tender: "upi", amount_paise: due(sel() as BillRow) }]))}>
              {app.t("bills.payupi")}
            </Button>
            <Button variant="secondary" data-testid="bill-pay-cash" onClick={() => void app.run(() => recordPayment(app.rt.ctx, selected() as string, [{ tender: "cash", amount_paise: due(sel() as BillRow) }]))}>
              {app.t("bills.paycash")}
            </Button>
          </Show>
          <Show when={app.can("bill.credit_note.create") || app.can("bill.rebill") || app.can("payment.refund")}>
            <Button variant="secondary" data-testid="bill-credit" onClick={() => app.go({ id: "credit", billId: selected() as string })}>
              {app.t("bills.credit")}
            </Button>
          </Show>
        </Card>
      </Show>
    </section>
  );
}
