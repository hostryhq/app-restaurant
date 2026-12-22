import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Dialog, PreBillPreview } from "@hostry/ui-kit";
import { lineTotalPaise } from "../../domain/lines";
import type { Check } from "../../domain/rows";
import { present, sendKot } from "../../data/trading";
import { BILL_PRINTER } from "../../data/trading/bill-printer";
import { useApp } from "../app-state";
import { draftCount, linesOf, totalRows, totals } from "../selectors";

/**
 * RS12 Present (UX-9): the sheet opens at once with the slip, then says what happened to the paper. Each opening is one
 * Present. It never waits on the printer to open, and a failed print keeps the slip on screen with a retry.
 */
export function PreBillSheet(props: { checkId: string | undefined; onClose: () => void; onPay: () => void }): JSX.Element {
  const app = useApp();
  const [jobId, setJobId] = createSignal<string | undefined>(undefined);
  const hasPrinter = () => app.rt.fakes.hub.has(BILL_PRINTER);

  createEffect(
    () => props.checkId,
    (id) => {
      setJobId(undefined);
      if (!id) return;
      void app
        .run(
          () => present(app.rt.ctx, id, hasPrinter() ? "printed" : "displayed"),
          (r) => {
            // The print job carries the id of the check_present row just written.
            if (r.kind === "pre_bill") setJobId(app.rt.data.snapshot().list("check_present").find((x) => x.check_id === id && x.present_count === r.count)?.id);
          },
        )
        .then((ok) => {
          if (!ok) props.onClose();
        });
    },
  );

  const lines = createMemo(() => linesOf(app, props.checkId));
  const sum = createMemo(() => totals(app, props.checkId));
  const unsent = () => draftCount(lines());
  const served = () => (props.checkId ? app.snap().get<Check>("check", props.checkId)?.served_only === true : false);
  const status = (): "show" | "printing" | "printed" | "failed" => {
    if (!hasPrinter()) return "show";
    const id = jobId();
    if (!id) return "printing";
    const job = app.jobs().find((j) => j.id === id);
    return job ? (job.lastError ? "failed" : "printing") : "printed";
  };
  const retry = () => {
    const id = jobId();
    if (!id) return;
    app.rt.fakes.hub.retry(BILL_PRINTER, id);
    void app.rt.fakes.hub.flush();
  };

  return (
    <Dialog open={props.checkId !== undefined} title={app.t("prebill.title")} onClose={props.onClose} data-testid="prebill-sheet">
      <PreBillPreview
        label={app.t("prebill.title")}
        lines={lines().map((l) => ({ id: l.id, name: l.name, qty: l.qty_milli / 1000, totalPaise: lineTotalPaise(l) }))}
        rows={totalRows(app, sum()?.c)}
        totalPaise={sum()?.total ?? 0}
      />
      <p role="status" data-testid="prebill-status" data-status={status()}>
        <Show when={status() === "failed"} fallback={app.t(`prebill.${status()}`)}>
          <Button data-testid="prebill-retry" onClick={retry}>
            {app.t("prebill.failed")}
          </Button>
        </Show>
      </p>
      {/* Pinned under a long slip: the unsent warning and every action stay in view (RC-12). */}
      <div class="app-prebill__foot">
        <Show when={unsent() > 0 && !served()}>
          <p data-testid="prebill-unsent">{app.t("prebill.unsent", { n: unsent() })}</p>
          <Show when={app.can("order.edit")}>
            <Button data-testid="prebill-send" onClick={() => void app.run(() => sendKot(app.rt.ctx, props.checkId as string))}>
              {app.t("order.send", { n: unsent() })}
            </Button>
          </Show>
        </Show>
        <div class="app-actions">
          <Show when={app.can("bill.finalize")}>
            <Button
              variant="primary"
              size="large"
              data-autofocus=""
              data-testid="prebill-pay"
              onClick={() => {
                props.onPay();
                props.onClose();
              }}
            >
              {app.t("order.pay")}
            </Button>
          </Show>
          <Button data-testid="prebill-close" onClick={() => props.onClose()}>
            {app.t("prebill.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
