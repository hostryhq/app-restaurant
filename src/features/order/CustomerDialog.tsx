import { createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog, Input } from "@hostry/ui-kit";
import type { Check } from "../../domain/rows";
import { validGstin } from "../../data/trading";
import { useApp } from "../app-state";

export type Customer = { name?: string; phone?: string; gstin?: string };

/** RS13 "Customer": optional name, phone and GSTIN behind a small row; never on the kitchen ticket (AC 96). */
export function CustomerDialog(props: { open: boolean; check: Check | undefined; onSave: (c: Customer) => void; onClose: () => void }): JSX.Element {
  const app = useApp();
  const [name, setName] = createSignal("");
  const [phone, setPhone] = createSignal("");
  const [gstin, setGstin] = createSignal("");
  createEffect(
    () => props.open,
    () => {
      setName(props.check?.customer_name ?? "");
      setPhone(props.check?.customer_phone ?? "");
      setGstin(props.check?.customer_gstin ?? "");
    },
  );
  const bad = () => gstin().trim() !== "" && !validGstin(gstin());
  return (
    <Dialog open={props.open} title={app.t("counter.customer")} onClose={props.onClose} data-testid="customer-dialog">
      <Input label={app.t("counter.customer.name")} value={name()} data-autofocus="" data-testid="customer-name" onInput={(e) => setName(e.currentTarget.value)} />
      <Input label={app.t("counter.customer.phone")} inputmode="tel" value={phone()} data-testid="customer-phone" onInput={(e) => setPhone(e.currentTarget.value)} />
      <Input label={app.t("tender.gstin")} value={gstin()} data-testid="customer-gstin" {...(bad() ? { error: app.t("error.bad_gstin") } : {})} onInput={(e) => setGstin(e.currentTarget.value)} />
      <Button
        variant="primary"
        data-testid="customer-save"
        disabled={bad()}
        onClick={() => props.onSave({ name: name().trim(), phone: phone().trim(), ...(gstin().trim() ? { gstin: gstin() } : {}) })}
      >
        {app.t("counter.customer.save")}
      </Button>
    </Dialog>
  );
}
