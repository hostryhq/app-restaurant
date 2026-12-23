import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { PaymentInput, Tender as TenderKind } from "@hostry/client-core";
import { AmountBreakdown, AmountField, Button, formatMoney, InlineAlert, Input, PaymentRow, QuickAmountChips, ShareList, Stepper, TenderTabs, toasts, type Share } from "@hostry/ui-kit";
import { openShift, settle, settingsFrom, validGstin } from "../../data/trading";
import { lineTotalPaise } from "../../domain/lines";
import type { Check } from "../../domain/rows";
import { useApp, type TenderRow as Pay } from "../app-state";
import { BackButton } from "../common";
import { OpenShiftSheet } from "../shell/OpenShiftSheet";
import { linesOf, tableOfSeating, totalRows, totals } from "../selectors";

/** Change above this asks the cashier to check the amount received (RS15): ₹2,000. */
const IMPLAUSIBLE_CHANGE_PAISE = 200_000;
/** Always this order, whatever was used last (UX-27). */
const TENDER_ORDER = ["cash", "upi", "card", "other"];
const rank = (kind: string) => (TENDER_ORDER.indexOf(kind) + 1 || TENDER_ORDER.length + 1);

/** Quick cash amounts above the due amount: the next 100, 500 and 2,000 notes (paise). */
export function quickCash(due: number): number[] {
  const up = (step: number) => Math.ceil(due / step) * step;
  return [...new Set([due, up(10_000), up(50_000), up(200_000)].filter((n) => n >= due))];
}

/**
 * RS15: settle. Cash is preselected; the one primary button reads "Exact" until something is typed, then "Settle and print".
 * F9 is cash only: exact, or the typed amount. Several tender rows or N equal shares can make up one invoice. The invoice number is taken when this
 * settles (ADR-0014 A1.5) and printing never holds the screen: a failed print is queued (RS17) and the bill is settled anyway.
 * From 600 px it is two columns that fit 1366 x 650 without page scroll (UX-7); on a phone the primary button is pinned.
 */
export function Tender(props: { checkId: string; exact?: boolean }): JSX.Element {
  const app = useApp();
  // Rows not yet settled come back after a screen lock (UX-35): the guest may already have paid them.
  const kept = app.tenderDraft(props.checkId);
  const [pays, setPays] = createSignal<Pay[]>(kept?.pays ?? []);
  const [tender, setTender] = createSignal<TenderKind>("cash");
  const [entered, setEntered] = createSignal<number | undefined>(undefined);
  // Bumped when a chip sets the amount, so the field shows it as selected again.
  const [chip, setChip] = createSignal(0);
  const [gstin, setGstin] = createSignal(kept?.gstin ?? "");
  const [shares, setShares] = createSignal(kept?.shares ?? 1);
  const [paidShares, setPaidShares] = createSignal<number[]>(kept?.paidShares ?? []);
  const [shiftOpen, setShiftOpen] = createSignal(false);
  const [pending, setPending] = createSignal<PaymentInput[] | undefined>(undefined);
  const [key, setKey] = createSignal(Math.max(0, ...(kept?.pays ?? []).map((p) => p.key)));
  createEffect(
    () => ({ checkId: props.checkId, pays: pays(), shares: shares(), paidShares: paidShares(), gstin: gstin() }),
    (draft) => app.keepTender(draft),
  );
  const sum = createMemo(() => totals(app, props.checkId));
  const due = () => sum()?.total ?? 0;
  const paid = () => pays().reduce((s, p) => s + p.amount_paise, 0);
  const remaining = () => Math.max(0, due() - paid());
  const kinds = createMemo(() => app.snap().list<{ id: string; kind: string; name: string; enabled: boolean }>("tender_kind").filter((k) => k.enabled).sort((a, b) => rank(a.kind) - rank(b.kind)));
  const gstinBad = () => gstin().trim() !== "" && !validGstin(gstin());
  const lines = createMemo(() => linesOf(app, props.checkId));
  const where = () => {
    const c = app.snap().get<Check>("check", props.checkId);
    return tableOfSeating(app, c?.seating_id)?.name ?? app.t("counter.token", { n: c?.token_no ?? 0 });
  };
  // Followed, not read once: a tablet turned or a window widened shows the lines and totals again (R2-1).
  const wideQuery = typeof matchMedia === "function" ? matchMedia("(min-width: 600px)") : undefined;
  const [wide, setWide] = createSignal(wideQuery?.matches ?? true);
  const onWidth = () => setWide(wideQuery?.matches ?? true);
  wideQuery?.addEventListener("change", onWidth);
  onCleanup(() => wideQuery?.removeEventListener("change", onWidth));

  const methodLabel = (t: string) => app.t(`tender.kind.${t}`);

  // One settle at a time: a second Enter before the first write lands records nothing.
  let busy = false;
  const finish = (list: PaymentInput[]) => {
    if (busy) return;
    const needShift = list.some((p) => p.tender === "cash") && settingsFrom((e) => app.snap().list(e)).shift_required && !openShift((e) => app.snap().list(e));
    if (needShift) {
      setPending(list);
      setShiftOpen(true);
      return;
    }
    busy = true;
    void app
      .run(
        () => settle(app.rt.ctx, props.checkId, { payments: list, ...(gstin().trim() ? { customerGstin: gstin() } : {}) }),
        (r) => {
          toasts.show(app.t("tender.done", { number: r.number }));
          app.back();
        },
      )
      .then((ok) => {
        busy = ok;
      });
  };

  const payment = (t: TenderKind, amount: number, tendered?: number): Pay => {
    setKey(key() + 1);
    return {
      key: key(),
      tender: t,
      amount_paise: amount,
      ...(t === "cash" && tendered !== undefined && tendered > amount ? { tendered_paise: tendered, change_paise: tendered - amount } : {}),
    };
  };
  const bare = (list: Pay[]): PaymentInput[] => list.map(({ key: _k, ...p }) => (void _k, p));

  const clearEntry = () => {
    setEntered(undefined);
    setChip(chip() + 1);
  };
  const exactCash = () => finish(bare(remaining() > 0 ? [...pays(), payment("cash", remaining())] : pays()));

  const zero = () => due() === 0;
  const covered = () => pays().length > 0 && remaining() === 0;
  const exactMode = () => !zero() && !covered() && tender() === "cash" && entered() === undefined;
  const received = () => entered() ?? remaining();
  const short = () => !zero() && !covered() && received() < remaining();
  const change = () => (tender() === "cash" && remaining() > 0 ? Math.max(0, received() - remaining()) : 0);
  const implausible = () => change() > IMPLAUSIBLE_CHANGE_PAISE;
  const primaryLabel = () => {
    if (zero()) return app.t("tender.settle.nopay");
    if (exactMode()) return app.t("tender.exact.settle", { amount: formatMoney(remaining()) });
    if (implausible()) return app.t("tender.settle.change", { amount: formatMoney(change()) });
    return app.t("tender.settle.print");
  };
  const primary = () => {
    if (zero() || covered()) return finish(bare(pays()));
    if (short()) return;
    if (exactMode()) return exactCash();
    finish(bare([...pays(), payment(tender(), remaining(), tender() === "cash" ? received() : undefined)]));
  };
  const addRow = () => {
    const amount = Math.min(received(), remaining());
    if (amount <= 0) return;
    setPays([...pays(), payment(tender(), amount, tender() === "cash" ? entered() : undefined)]);
    clearEntry();
  };
  const shareList = createMemo<Share[]>(() => {
    const n = shares();
    const base = Math.floor(due() / n);
    return Array.from({ length: n }, (_, i) => ({ id: String(i), label: app.t("tender.share", { n: i + 1 }), amountPaise: i === n - 1 ? due() - base * (n - 1) : base, paid: paidShares().includes(i) }));
  });

  onSettled(() => {
    // Not after a lock: coming back must never settle by itself.
    if (props.exact && sum() && !kept) exactCash();
  });

  // F9 settles the due amount in cash (never while another tender is selected); Esc goes back (it never discards the order). Counter keys, AC 92.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "F9") {
      e.preventDefault();
      if (e.repeat) return;
      if (tender() !== "cash") toasts.show(app.t("tender.f9.cash"));
      else if (!covered()) primary();
    } else if (e.key === "Escape" && !shiftOpen()) app.back();
  };
  document.addEventListener("keydown", onKey);
  onCleanup(() => document.removeEventListener("keydown", onKey));

  // A mouse or touch press leaves focus on the button, where Enter would press it again instead of settling as the primary
  // button says (N2): give focus back to the amount. Keyboard presses (no click count) keep their place.
  let screen!: HTMLElement;
  const refocusAmount = (e: MouseEvent) => {
    const button = (e.target as Element).closest("button");
    const amount = screen.querySelector<HTMLElement>('[data-testid="tender-amount"]');
    if (e.detail === 0 || !button || !amount || !screen.contains(button) || amount.contains(button) || button.closest(".app-tender__primary")) return;
    amount.focus({ preventScroll: true });
  };

  return (
    <section ref={screen} class="app-tender" data-testid="tender-screen" onClick={refocusAmount}>
      <header class="app-tender__head">
        <BackButton />
        <h1>
          {app.t("tender.title")} - {where()}
        </h1>
        <p class="app-tender__due hy-num" data-testid="tender-due">
          {app.t("tender.due")} {formatMoney(due())}
        </p>
      </header>
      <div class="app-tender__grid">
        <div class="app-tender__bill">
          <details data-testid="tender-details" open={wide()}>
            <summary>{app.t("tender.details")}</summary>
            <ul class="app-list" aria-label={app.t("tender.lines")} data-testid="tender-lines">
              <For each={lines()}>
                {(l) => (
                  <li class="app-tender__line">
                    <span>
                      {l.qty_milli / 1000} x {l.name}
                    </span>
                    <span class="hy-num">{formatMoney(lineTotalPaise(l))}</span>
                  </li>
                )}
              </For>
            </ul>
            <AmountBreakdown label={app.t("tender.title")} rows={totalRows(app, sum()?.c)} totalPaise={due()} totalLabel={app.t("tender.due")} data-testid="tender-breakdown" />
          </details>
          <For each={pays()}>
            {(p) => <PaymentRow id={String(p.key)} method={methodLabel(p.tender)} amountPaise={p.amount_paise} onRemove={() => setPays(pays().filter((x) => x.key !== p.key))} />}
          </For>
          <div class="app-actions">
            <Button data-testid="tender-add" disabled={remaining() <= 0} onClick={addRow}>
              {app.t("tender.add")}
            </Button>
            <Show when={app.can("bill.finalize")}>
              <Button data-testid="tender-issue" disabled={pays().length > 0} onClick={() => finish([])}>
                {app.t("tender.issue")}
              </Button>
            </Show>
          </div>
          <details open={Boolean(kept?.gstin)}>
            <summary>{app.t("tender.customer")}</summary>
            <Input label={app.t("tender.gstin")} value={gstin()} data-testid="tender-gstin" {...(gstinBad() ? { error: app.t("error.bad_gstin") } : {})} onInput={(e) => setGstin(e.currentTarget.value)} />
          </details>
          <details>
            <summary>{app.t("tender.split")}</summary>
            <Stepper label={app.t("tender.shares")} value={shares()} min={1} max={8} onChange={(n) => { setShares(n); setPaidShares([]); setPays([]); }} data-testid="tender-shares" />
            <Show when={shares() > 1}>
              <ShareList
                label={app.t("tender.split")}
                shares={shareList()}
                onPay={(id) => {
                  const s = shareList().find((x) => x.id === id);
                  if (!s || s.paid) return;
                  setPays([...pays(), payment(tender(), s.amountPaise)]);
                  setPaidShares([...paidShares(), Number(id)]);
                }}
              />
            </Show>
          </details>
        </div>
        <div class="app-tender__pay">
          <TenderTabs
            label={app.t("tender.method")}
            tenders={kinds().map((k) => ({ id: k.kind, label: methodLabel(k.kind) }))}
            selected={tender()}
            onSelect={(id) => {
              setTender(id as TenderKind);
              clearEntry();
            }}
          />
          <AmountField
            label={app.t("tender.received")}
            valuePaise={received()}
            onChange={setEntered}
            onSubmit={primary}
            resetKey={`${tender()}:${pays().length}:${chip()}`}
            {...(tender() === "cash" ? {} : { maxPaise: remaining(), maxMessage: app.t("tender.over", { tender: methodLabel(tender()) }) })}
            captureKeys
            data-testid="tender-amount"
          />
          <Show when={tender() === "cash"}>
            <div class="app-tender__cash">
            <p class="app-tender__change" data-testid="tender-change">
              <span>{app.t("tender.change")}</span> <strong class="hy-num">{formatMoney(change())}</strong>
            </p>
            <div class="app-actions">
              <Show when={!exactMode() && !covered() && !zero()}>
                <Button data-testid="tender-restore" onClick={clearEntry}>
                  {app.t("tender.exact")}
                </Button>
              </Show>
              <QuickAmountChips
                amountsPaise={quickCash(remaining())}
                onPick={(a) => {
                  setEntered(a);
                  setChip(chip() + 1);
                }}
              />
            </div>
            </div>
          </Show>
          <Show when={tender() !== "cash" && !covered() && !zero()}>
            <Button
              data-testid="tender-restore"
              onClick={() => {
                setTender("cash");
                clearEntry();
              }}
            >
              {app.t("tender.exact")}
            </Button>
          </Show>
          <Show when={short()}>
            <p class="app-tender__short" data-testid="tender-short">
              {app.t("tender.short", { amount: formatMoney(remaining() - received()) })}
            </p>
          </Show>
          <div class="app-tender__primary">
            {/* Pinned with the button, so a short screen cannot scroll the warning away (UX-7). */}
            <Show when={implausible()}>
              <InlineAlert kind="warning" data-testid="tender-check">
                {app.t("tender.check")}
              </InlineAlert>
            </Show>
            <Button variant="primary" size="large" keyHint={exactMode() ? "F9" : "Enter"} data-testid={exactMode() ? "tender-exact" : "tender-settle"} disabled={short()} onClick={primary}>
              {primaryLabel()}
            </Button>
          </div>
        </div>
      </div>
      <OpenShiftSheet
        open={shiftOpen()}
        onClose={() => setShiftOpen(false)}
        onOpened={() => {
          setShiftOpen(false);
          const list = pending();
          setPending(undefined);
          if (list) finish(list);
        }}
      />
    </section>
  );
}
