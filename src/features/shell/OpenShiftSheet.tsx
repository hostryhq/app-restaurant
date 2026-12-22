import { createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { AmountField, Button, Dialog } from "@hostry/ui-kit";
import { lastClosingFloat, startShift } from "../../data/trading";
import { useApp } from "../app-state";

/** Enter counts only after this pause since the sheet opened or since the Enter before it. */
const ENTER_PAUSE_MS = 600;

/**
 * RS02: open the shift at the first cash payment, with the float prefilled from the last close: one tap when it is right.
 * It interrupts nothing already typed; the tender screen stays behind it and resumes (AC 145).
 */
export function OpenShiftSheet(props: { open: boolean; onOpened: () => void; onClose: () => void }): JSX.Element {
  const app = useApp();
  const last = () => lastClosingFloat((e) => app.snap().list(e));
  const [float, setFloat] = createSignal<number | undefined>(undefined);
  const value = () => float() ?? last();
  // Enter and the button do the same, once (RC-15).
  let busy = false;
  const submit = () => {
    if (busy) return;
    busy = true;
    void app
      .run(
        () => startShift(app.rt.ctx, value()),
        () => props.onOpened(),
      )
      .then(() => {
        busy = false;
      });
  };
  // A second Enter from the screen below must not open a shift with a float nobody looked at (N1). Typing the float, or a
  // pause, makes Enter deliberate; the button is always a deliberate tap.
  let lastEnter = 0;
  let typed = false;
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      lastEnter = app.rt.now();
      typed = false;
    },
  );
  const enter = () => {
    const now = app.rt.now();
    const soon = now - lastEnter < ENTER_PAUSE_MS;
    lastEnter = now;
    if (typed || !soon) submit();
  };
  return (
    <Dialog open={props.open} title={app.t("shift.open.title")} onClose={props.onClose} data-testid="open-shift-sheet">
      <AmountField label={app.t("shift.open.float")} valuePaise={value()} onChange={(v) => { typed = true; setFloat(v); }} onSubmit={enter} captureKeys data-testid="shift-float" />
      <p data-testid="shift-float-last">{app.t("shift.open.float.last")}</p>
      <Button
        variant="primary"
        size="large"
        data-testid="shift-open-submit"
        onClick={submit}
      >
        {app.t("shift.open.submit")}
      </Button>
    </Dialog>
  );
}
