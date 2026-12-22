import { createEffect, createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { AmountField, Button, Dialog, Input, ReasonChips, toasts } from "@hostry/ui-kit";
import { cashMove } from "../../data/trading";
import { useApp } from "../app-state";

/** RS20: one sheet each for cash in and cash out: amount, a reason, Save. "Owner took" is recorded as an owner drop. */
export function CashMoveSheet(props: { direction: "in" | "out" | undefined; onClose: () => void }): JSX.Element {
  const app = useApp();
  const [amount, setAmount] = createSignal(0);
  const [reason, setReason] = createSignal<string | undefined>(undefined);
  const [note, setNote] = createSignal("");

  createEffect(
    () => props.direction,
    () => {
      setAmount(0);
      setReason(undefined);
      setNote("");
    },
  );

  const reasons = () => (props.direction === "out" ? ["purchase", "owner", "float", "other"] : ["float", "other"]).map((id) => ({ id, label: app.t(`cash.reason.${id}`) }));
  const ready = () => amount() > 0 && reason() !== undefined && (reason() !== "other" || note().trim() !== "");
  const save = () => {
    const r = reason();
    if (!ready() || !r) return;
    const kind = props.direction === "in" ? "cash_in" : r === "owner" ? "owner_cash_drop" : "cash_out";
    const text = r === "other" ? note().trim() : app.t(`cash.reason.${r}`);
    void app.run(
      () => cashMove(app.rt.ctx, kind, amount(), text),
      () => {
        toasts.show(app.t("cash.saved"));
        props.onClose();
      },
    );
  };

  return (
    <Dialog open={props.direction !== undefined} title={app.t(props.direction === "in" ? "shiftclose.cash_in" : "shiftclose.cash_out")} onClose={props.onClose} data-testid="cash-sheet">
      <AmountField label={app.t("tender.amount")} valuePaise={amount()} onChange={setAmount} onSubmit={save} captureKeys data-testid="move-amount" />
      <ReasonChips label={app.t("discount.reason")} reasons={reasons()} selected={reason()} onSelect={setReason} />
      <Show when={reason() === "other"}>
        <Input label={app.t("item.note")} maxlength={100} value={note()} data-testid="move-note" onInput={(e) => setNote(e.currentTarget.value)} />
      </Show>
      <Button variant="primary" size="large" data-testid="move-submit" disabled={!ready()} onClick={save}>
        {app.t("counter.customer.save")}
      </Button>
    </Dialog>
  );
}
