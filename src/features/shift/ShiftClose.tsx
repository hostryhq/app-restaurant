import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { BlindCountForm, Button, formatMoney, toasts } from "@hostry/ui-kit";
import { countedTotal, INR_DENOMINATIONS } from "../../domain/shift-day";
import { closeShift, shiftFor } from "../../data/trading";
import { useApp } from "../app-state";
import { Empty, ScreenHeader } from "../common";
import { CashMoveSheet } from "./CashMoveSheet";

/**
 * RS20: the shift screen. Cash in and cash out each open their own sheet; "Close shift" opens the blind count, which holds no
 * cash movement controls (UX-25). The expected cash is never shown before the count is submitted (AC 147); the variance is
 * recorded, and only members who may close any shift (managers) see it afterwards (AC 148).
 */
export function ShiftClose(): JSX.Element {
  const app = useApp();
  const [counts, setCounts] = createSignal<Record<string, number>>({});
  const [result, setResult] = createSignal<number | undefined>(undefined);
  const [counting, setCounting] = createSignal(false);
  const [move, setMove] = createSignal<"in" | "out" | undefined>(undefined);
  const shift = () => shiftFor((e) => app.snap().list(e), app.session()?.memberId);
  const mine = () => shift()?.opened_by === app.session()?.memberId;
  const owner = () => ({ name: app.nameOf(shift()?.opened_by ?? "") });
  const printJobs = () => (
    <Button data-testid="shift-printjobs" onClick={() => app.go({ id: "print" })}>
      {app.t("print.title")}
    </Button>
  );

  // One count at a time: a second submit before the first write lands is ignored.
  let busy = false;
  const submit = () => {
    const s = shift();
    if (!s || busy) return;
    busy = true;
    void app
      .run(
        () => closeShift(app.rt.ctx, s.id, countedTotal(counts())),
        (r) => {
          setResult(r.variancePaise);
          setCounting(false);
          toasts.show(app.t("shiftclose.done"));
        },
      )
      .then(() => {
        busy = false;
      });
  };

  return (
    <section data-testid="shiftclose-screen">
      <ScreenHeader title={app.t(counting() ? "shiftclose.count" : "shiftclose.title")} />
      <Show when={shift()} fallback={<Empty text={result() === undefined ? app.t("shiftclose.none") : app.t("shiftclose.done")} testid="shiftclose-none" />}>
        <Show
          when={mine() || app.can("shift.close.any")}
          fallback={
            <>
              <p data-testid="shiftclose-other">{app.t("shiftclose.other", owner())}</p>
              <div class="app-actions">{printJobs()}</div>
            </>
          }
        >
          <Show when={!mine()}>
            <p data-testid="shiftclose-of">{app.t("shiftclose.of", owner())}</p>
          </Show>
          <Show
            when={counting()}
            fallback={
              <div class="app-actions">
                <Show when={app.can("drawer.cash_move")}>
                  <Button data-testid="shift-cash-in" onClick={() => setMove("in")}>
                    {app.t("shiftclose.cash_in")}
                  </Button>
                  <Button data-testid="shift-cash-out" onClick={() => setMove("out")}>
                    {app.t("shiftclose.cash_out")}
                  </Button>
                </Show>
                {printJobs()}
                <Button variant="primary" size="large" data-testid="shift-count-open" onClick={() => setCounting(true)}>
                  {app.t("shiftclose.title")}
                </Button>
              </div>
            }
          >
            <BlindCountForm denominations={INR_DENOMINATIONS.map((d) => ({ ...d, label: formatMoney(d.valuePaise).replace(".00", "") }))} counts={counts()} onChange={setCounts} onSubmit={submit} onCancel={() => setCounting(false)} />
          </Show>
        </Show>
      </Show>
      <Show when={result() !== undefined && app.can("shift.close.any")}>
        <p data-testid="shiftclose-variance">{app.t("shiftclose.variance", { amount: formatMoney(result() ?? 0) })}</p>
      </Show>
      <CashMoveSheet direction={move()} onClose={() => setMove(undefined)} />
    </section>
  );
}
