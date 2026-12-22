import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, ChecklistPanel, Dialog, formatMoney, InlineAlert, toasts, type ChecklistItem } from "@hostry/ui-kit";
import { lineTotalPaise } from "../../domain/lines";
import type { Check } from "../../domain/rows";
import { carryOver, closeDay, closeShift, dayBlockersNow, lateDays, openDayOf, paidOf, printRevision, removeDraft } from "../../data/trading";
import { useApp } from "../app-state";
import { ScreenHeader } from "../common";
import { CancelDialog } from "../order/CancelDialog";
import { linesOf, tableOfSeating } from "../selectors";

/**
 * RS21: close the day. Blocked by an open shift (close or force close with a reason) and by checks with unbilled lines (Bill,
 * Cancel with approval, or Carry over). Unpaid numbered bills never block: they are listed on the Z-report. No reopen: a
 * correction is a credit note dated when made (ADR-0014 A1.1).
 */
export function DayClose(): JSX.Element {
  const app = useApp();
  const [carried, setCarried] = createSignal<string[]>([]);
  const [z, setZ] = createSignal<{ zNumber: string; totalPaise: number; billCount: number } | undefined>(undefined);
  const day = createMemo(() => openDayOf((e) => app.snap().list(e)));
  // Carried marks are stored locally, so they survive a visit to the bill and back.
  const blockers = createMemo(() => {
    const stored = app.snap().list<{ id: string; kind?: string; check_id?: string }>("_local").filter((r) => r.kind === "carry").map((r) => r.check_id as string);
    return dayBlockersNow((e) => app.snap().list(e), [...stored, ...carried()]);
  });
  const label = (checkId: string) => {
    const c = app.snap().get<Check>("check", checkId);
    return tableOfSeating(app, c?.seating_id)?.name ?? app.t("counter.token", { n: c?.token_no ?? 0 });
  };
  const [cancelLine, setCancelLine] = createSignal<string | undefined>(undefined);
  const [forcing, setForcing] = createSignal<string | undefined>(undefined);
  // One row per unbilled line, each with Bill, Cancel and Carry over; none of the three is the primary.
  const items = createMemo<ChecklistItem[]>(() =>
    blockers().flatMap((b): ChecklistItem[] => {
      if (b.kind === "open_shift") {
        return [
          {
            id: `shift-${b.shiftId}`,
            label: app.t("dayclose.openshift"),
            status: "blocking",
            actions: (
              <>
                <Button data-testid={`check-shift-${b.shiftId}-fix`} onClick={() => app.go({ id: "shiftclose" })}>
                  {app.t("dayclose.closeshift")}
                </Button>
                <Show when={app.can("shift.close.any")}>
                  <Button variant="danger-outline" data-testid={`force-close-${b.shiftId}`} onClick={() => setForcing(b.shiftId)}>
                    {app.t("dayclose.force")}
                  </Button>
                </Show>
              </>
            ),
          },
        ];
      }
      return linesOf(app, b.checkId).map((l): ChecklistItem => ({
        id: `line-${l.id}`,
        status: "blocking",
        label: app.t(b.kind === "presented_unbilled" ? "dayclose.presented" : "dayclose.unresolved", { table: label(b.checkId) }),
        detail: `${l.qty_milli / 1000} x ${l.name} - ${formatMoney(lineTotalPaise(l))}`,
        actions: (
          <>
            <Button data-testid={`dayclose-bill-${l.id}`} onClick={() => app.go({ id: "review", checkId: b.checkId })}>
              {app.t("dayclose.bill")}
            </Button>
            <Button data-testid={`dayclose-cancel-${l.id}`} onClick={() => (l.state === "sent" ? setCancelLine(l.id) : void app.run(() => removeDraft(app.rt.ctx, l.id)))}>
              {app.t("dayclose.cancel")}
            </Button>
            <Button data-testid={`dayclose-carry-${l.id}`} onClick={() => void app.run(() => carryOver(app.rt.ctx, b.checkId), () => setCarried([...carried(), b.checkId]))}>
              {app.t("dayclose.carry")}
            </Button>
          </>
        ),
      }));
    }),
  );
  const unbilled = createMemo(() => blockers().flatMap((b) => (b.kind === "open_shift" ? [] : linesOf(app, b.checkId))));
  const unpaid = createMemo(() => app.snap().list<{ id: string; total_paise: number }>("bill").filter((b) => b.total_paise > paidOf((e) => app.snap().list(e), b.id)).length);

  const late = createMemo(() => lateDays((e) => app.snap().list(e)));

  const close = () => void app.run(() => closeDay(app.rt.ctx), (r) => (setZ(r), toasts.show(app.t("dayclose.done", { z: r.zNumber }))));

  return (
    <section data-testid="dayclose-screen">
      <ScreenHeader title={app.t("dayclose.title")} />
      <Show when={day()} fallback={<p data-testid="dayclose-none">{app.t("dayclose.none")}</p>}>
        <p data-testid="dayclose-date">{day()?.business_date}</p>
        <Show when={unbilled().length > 0}>
          <p data-testid="dayclose-unbilled">{app.t("dayclose.unbilled", { n: unbilled().length, amount: formatMoney(unbilled().reduce((sum, l) => sum + lineTotalPaise(l), 0)) })}</p>
        </Show>
        <ChecklistPanel label={app.t("dayclose.checks")} items={items().length ? items() : [{ id: "clear", label: app.t("dayclose.clear"), status: "done" }]} />
                <Show when={unpaid() > 0}>
          <InlineAlert kind="info" data-testid="dayclose-unpaid">
            {app.t("dayclose.unpaid")}
          </InlineAlert>
        </Show>
        <Button variant="primary" data-testid="dayclose-submit" disabled={blockers().length > 0} onClick={close}>
          {app.t("dayclose.submit")}
        </Button>
      </Show>
      <Show when={late().length > 0}>
        <h2>{app.t("dayclose.late.title")}</h2>
        <For each={late()}>
          {(d) => (
            <div data-testid={`late-day-${d.date}`}>
              <InlineAlert kind="info" data-testid={`late-docs-${d.date}`}>
                {app.t("dayclose.late", { n: d.billNumbers.length + d.noteNumbers.length, date: d.date, device: d.devices.join(", ") })}
              </InlineAlert>
              <For each={d.revisions}>
                {(r) => (
                  <p data-testid={`revision-${r.revision}`}>
                    {app.t("dayclose.revision", { n: r.revision, number: r.display_number })}{" "}
                    <Button variant="secondary" data-testid={`revision-print-${r.revision}`} onClick={() => void app.run(() => printRevision(app.rt.ctx, r.id))}>
                      {app.t("dayclose.revision.print")}
                    </Button>
                  </p>
                )}
              </For>
            </div>
          )}
        </For>
      </Show>
      <Show when={z()}>
        <p data-testid="dayclose-z">
          {z()?.zNumber} - {z()?.billCount} - {formatMoney(z()?.totalPaise ?? 0)}
        </p>
      </Show>
      <CancelDialog lineId={cancelLine()} onClose={() => setCancelLine(undefined)} />
      <Dialog open={forcing() !== undefined} title={app.t("dayclose.force")} onClose={() => setForcing(undefined)} data-testid="force-dialog">
        <p>{app.t("dayclose.force.body")}</p>
        <Button data-autofocus="" data-testid="force-back" onClick={() => setForcing(undefined)}>
          {app.t("common.back")}
        </Button>
        <Button
          variant="danger"
          data-testid="force-confirm"
          onClick={() => {
            const id = forcing();
            setForcing(undefined);
            if (id) void app.run(() => closeShift(app.rt.ctx, id, 0, { force: true }));
          }}
        >
          {app.t("dayclose.force")}
        </Button>
      </Dialog>
    </section>
  );
}
