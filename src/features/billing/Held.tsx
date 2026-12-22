import { createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, formatIst, formatMoney, StatusBadge, Tabs } from "@hostry/ui-kit";
import type { Check } from "../../domain/rows";
import { useApp } from "../app-state";
import { Empty, ScreenHeader } from "../common";
import { linesOf, openCounterChecks, totals, writtenBy } from "../selectors";

/** RS14: held counter orders, and parcels waiting for pickup (AC 94, 95). Tap one to carry on; a pickup can be paid at once. */
export function Held(): JSX.Element {
  const app = useApp();
  const checks = () => openCounterChecks(app).filter((c) => linesOf(app, c.id).length > 0);
  const held = () => checks().filter((c) => c.order_type !== "takeaway");
  const pickup = () => checks().filter((c) => c.order_type === "takeaway");
  const [picked, setPicked] = createSignal<string | undefined>(undefined);
  const tab = () => picked() ?? (held().length === 0 && pickup().length > 0 ? "pickup" : "held");
  const count = (c: Check) => linesOf(app, c.id).reduce((s, l) => s + l.qty_milli / 1000, 0);
  // Time of day the order was opened (the date is today's).
  const time = (c: Check) => {
    const at = writtenBy(app, "check", c.id)?.at;
    return at ? formatIst(at).split(", ").at(-1) ?? "" : "";
  };

  const list = (rows: Check[], parcel: boolean): JSX.Element => (
    <Show when={rows.length > 0} fallback={<Empty text={app.t("held.empty")} testid="held-empty" />}>
      <ul class="app-list">
        <For each={rows}>
          {(c) => (
            <li class="app-record">
              <Button class="app-record__open" data-testid={`held-${c.token_no}`} onClick={() => app.go({ id: "order", checkId: c.id })}>
                <strong>{app.t("held.token", { n: c.token_no ?? 0 })}</strong>
                <Show when={parcel}>
                  <StatusBadge kind="neutral" label={app.t("counter.type.takeaway")} />
                </Show>
                <span>{app.t("held.items", { n: count(c) })}</span>
                <span class="hy-num">{formatMoney(totals(app, c.id)?.total ?? 0)}</span>
                <span class="hy-num">{time(c)}</span>
              </Button>
              <Show when={parcel && app.can("bill.finalize")}>
                <Button data-testid={`held-${c.token_no}-pay`} onClick={() => app.go({ id: "tender", checkId: c.id })}>
                  {app.t("order.pay")}
                </Button>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );

  return (
    <section data-testid="held-screen">
      <ScreenHeader title={app.t("held.title")} />
      <Tabs
        label={app.t("held.title")}
        tabs={[
          { id: "held", label: app.t("held.tab", { n: held().length }) },
          { id: "pickup", label: app.t("held.pickup", { n: pickup().length }) },
        ]}
        selected={tab()}
        onSelect={setPicked}
      >
        <Show when={tab() === "pickup"} fallback={list(held(), false)}>
          {list(pickup(), true)}
        </Show>
      </Tabs>
    </section>
  );
}
