import { createEffect, createMemo, createSignal, For, Show, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Menu, type LineSelection } from "@hostry/client-core";
import {
  BillTabs,
  Button,
  CategoryTabs,
  CheckRow,
  Dialog,
  formatMoney,
  InlineAlert,
  EmptyState,
  ItemTile,
  OrderPanel,
  OrderTypeToggle,
  QuickItemGrid,
  toasts,
  type OrderLineData,
  type OrderTotalRow,
  type SentLevel,
  type VegMark,
} from "@hostry/ui-kit";
import { parseCodeEntry, shortcutFor, SHORTCUT_SHEET } from "../../domain/keys";
import type { Check, Item, KotHandover, KotLine, OpRow, OrderLine } from "../../domain/rows";
import { lineTotalPaise } from "../../domain/lines";
import { menuFrom, settingsFrom } from "../../data/context";
import { addLine, billPlease, handover, newCounterCheck, openTableCheck, present, removeDiscount, removeDraft, removeServiceCharge, sendKot, setCustomer, setLineQty } from "../../data/trading";
import { useApp } from "../app-state";
import { BackButton, Empty } from "../common";
import { checksOfTable, draftCount, floor, linesOf, liveChecks, openCounterChecks, presentedAt, totalRows, totals } from "../selectors";
import { PreBillSheet } from "../billing/PreBillSheet";
import { CustomerDialog, type Customer } from "./CustomerDialog";
import { CancelDialog } from "./CancelDialog";
import { DiscountSheet } from "./DiscountSheet";
import { ItemSheet } from "./ItemSheet";
import { TableActions } from "./TableActions";

const VEG: Record<string, VegMark | undefined> = { veg: "veg", non_veg: "nonveg", egg: "egg", none: undefined };

/**
 * RS04 (table order screen) and RS13 (counter order screen): one component, two targets. A table's seating, check and order
 * exist only once the first item is added (AC 39); the counter's order does too. Add, send and settle write locally and
 * return; no spinner (principle 1).
 */
export function Order(props: { tableId?: string | undefined; checkId?: string | undefined }): JSX.Element {
  const app = useApp();
  const counter = () => props.tableId === undefined;
  const [current, setCurrentId] = createSignal<string | undefined>(props.checkId ?? (props.tableId === undefined ? app.counterCheck() : undefined));
  const setCurrent = (id: string | undefined) => {
    setCurrentId(id);
    if (counter()) app.setCounterCheck(id);
  };
  // Counter or Parcel, and "Already served", are chosen before the first item: the check records them once (RM-C1, RM-O29).
  const [newType, setNewType] = createSignal<"counter" | "takeaway">("counter");
  const [newServed, setNewServed] = createSignal<boolean | undefined>(undefined);
  const [selectedLine, setSelectedLine] = createSignal<string | undefined>(undefined);
  const [preview, setPreview] = createSignal<string | undefined>(undefined);
  const [customer, setCustomerOpen] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  const [more, setMore] = createSignal(false);
  const [category, setCategory] = createSignal<string | undefined>(undefined);
  const [search, setSearch] = createSignal("");
  const [sheetItem, setSheetItem] = createSignal<string | undefined>(undefined);
  const [cancelLine, setCancelLine] = createSignal<string | undefined>(undefined);
  const [actions, setActions] = createSignal(false);
  const [discount, setDiscount] = createSignal(false);
  const [help, setHelp] = createSignal(false);
  const [unsent, setUnsent] = createSignal(false);
  const [noCode, setNoCode] = createSignal<string | undefined>(undefined);
  let searchEl!: HTMLInputElement;

  const menu = createMemo(() => menuFrom((e) => app.snap().list(e)));
  const table = createMemo(() => (props.tableId ? app.snap().get("dining_table", props.tableId) : undefined));
  const checks = createMemo(() => checksOfTable(app, props.tableId));
  // The selected check: explicit choice, else the table's first open check, else none yet.
  const checkId = createMemo(() => {
    const c = current();
    if (c && app.snap().get<Check>("check", c)?.status === "open" && liveChecks(app).some((x) => x.id === c)) return c;
    return counter() ? undefined : checks()[0]?.id;
  });
  const check = createMemo(() => (checkId() ? app.snap().get<Check>("check", checkId()) : undefined));
  const lines = createMemo(() => linesOf(app, checkId()));
  const sum = createMemo(() => totals(app, checkId()));
  const orderType = () => (check()?.order_type === "takeaway" || (!check() && newType() === "takeaway") ? "takeaway" : "counter");
  const served = () => {
    const c = check();
    if (c) return c.served_only === true;
    return newServed() ?? (newType() === "counter" && settingsFrom((e) => app.snap().list(e)).served_default_counter);
  };
  const selected = createMemo(() => lines().find((l) => l.id === selectedLine()) ?? lines().at(-1));
  const heldCount = createMemo(() => openCounterChecks(app).filter((c) => c.id !== checkId() && linesOf(app, c.id).length > 0).length);
  // Keyboard focus belongs in the search field on a counter; on touch screens it would raise the on-screen keyboard.
  const focusSearch = () => {
    if (counter() && !(typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches)) searchEl?.focus();
  };
  onSettled(() => {
    // A recalled order becomes the counter's open order.
    if (counter() && props.checkId) app.setCounterCheck(props.checkId);
    focusSearch();
  });
  // Only this table's own seating: a bill issued elsewhere says nothing about a free table (RC-6).
  const tableBilled = createMemo(() => !counter() && checks().length === 0 && floor(app).some((v) => v.table.id === props.tableId && v.state === "billed"));
  const categories = createMemo(() => app.snap().list<{ id: string; name_en: string; sort_order: number; status: string }>("category").filter((c) => c.status === "active").sort((a, b) => a.sort_order - b.sort_order));
  const items = createMemo<Item[]>(() => {
    const q = search().trim().toLowerCase();
    const m: Menu = menu();
    if (q) {
      return app
        .snap()
        .list<Item>("item")
        .filter((i) => m.isSellable(i.id) && (i.name_en.toLowerCase().includes(q) || (i.code ?? "").toLowerCase() === q))
        .sort((a, b) => a.sort_order - b.sort_order);
    }
    const c = category();
    return c ? m.itemsIn(c) : m.quickItems();
  });

  const ensureCheck = async (): Promise<string | undefined> => {
    const have = checkId();
    if (have) return have;
    let id: string | undefined;
    const ok = await app.run(async () => {
      id = props.tableId ? (await openTableCheck(app.rt.ctx, props.tableId)).checkId : await newCounterCheck(app.rt.ctx, newType(), served());
    });
    if (ok && id) setCurrent(id);
    return id;
  };

  // Adds run one after another: a fast second tap or key press must find the check the first one opened, never open another.
  let chain: Promise<unknown> = Promise.resolve();
  const add = (sel: LineSelection): Promise<void> => {
    const next = chain.then(async () => {
      const id = await ensureCheck();
      if (!id) return;
      await app.run(() => addLine(app.rt.ctx, id, sel), setSelectedLine);
    });
    chain = next.catch(() => undefined);
    return next;
  };

  const tapItem = (item: Item) => {
    const m = menu();
    const needsSheet = m.variantsOf(item.id).length > 0 || m.modifierGroupsOf(item.id).length > 0;
    if (needsSheet) setSheetItem(item.id);
    else void add({ itemId: item.id, qtyMilli: 1000 });
  };

  const typeSearch = (text: string) => {
    setSearch(text);
    setNoCode(undefined);
  };
  const submitCode = () => {
    const text = search().trim();
    const entry = parseCodeEntry(text);
    const item = entry ? app.snap().list<Item>("item").find((i) => i.code === entry.code) : undefined;
    if (entry && !item && /\d/.test(entry.code) && (items().length === 0 || /^\d+$/.test(entry.code))) {
      // Selected, so the next key replaces it.
      setNoCode(entry.code);
      searchEl?.select();
    } else if (entry && item && !menu().isSellable(item.id)) {
      toasts.show(app.t("error.item_unavailable"));
    } else if (entry && item) {
      setSearch("");
      if (menu().variantsOf(item.id).length > 0 || menu().modifierGroupsOf(item.id).length > 0) setSheetItem(item.id);
      else void add({ itemId: item.id, qtyMilli: entry.qtyMilli });
    }
  };

  const sentLevel = (l: OrderLine): SentLevel => {
    const snap = app.snap();
    const kl = snap.list<KotLine>("kot_line").find((k) => k.order_line_id === l.id);
    if (!kl) return "local";
    if (snap.list<KotHandover>("kot_handover").some((h) => h.kot_id === kl.kot_id)) return "hand";
    const op = snap.list<OpRow>("_op").find((o) => o.intent === "kot.send" && o.muts.some((m) => m.e === "kot" && m.id === kl.kot_id));
    return op?.delivery === "in_cloud" ? "cloud" : op?.delivery === "at_hub" ? "hub" : "local";
  };

  const panelLines = createMemo<OrderLineData[]>(() =>
    lines().map((l) => ({
      id: l.id,
      name: l.name,
      qty: l.qty_milli / 1000,
      totalPaise: lineTotalPaise(l),
      state: l.state,
      ...(l.state === "sent" ? { sent: sentLevel(l) } : {}),
      ...(l.modifiers_text ? { modifiers: [l.modifiers_text] } : {}),
      ...(l.note ? { note: l.note } : {}),
    })),
  );

  const sendNow = () => {
    const id = checkId();
    if (id) void app.run(() => sendKot(app.rt.ctx, id));
  };
  const drafts = () => draftCount(lines());
  const pay = (exact = false) => {
    const id = checkId();
    if (!id || lines().length === 0) return;
    if (!counter() && draftCount(lines()) > 0 && !unsent()) return setUnsent(true);
    app.go({ id: "tender", checkId: id, exact });
  };
  const doPresent = () => {
    const id = checkId();
    if (!id || lines().length === 0) return;
    if (!printMode()) return void setPreview(id);
    void app.run(
      () => present(app.rt.ctx, id),
      (r) => {
        if (r.kind === "invoice") app.go({ id: "bills" });
      },
    );
  };
  const newOrder = () => {
    setCurrent(undefined);
    setCategory(undefined);
    typeSearch("");
    setSelectedLine(undefined);
    setNewType("counter");
    setNewServed(undefined);
    focusSearch();
  };
  const hold = () => {
    if (lines().length > 0) newOrder();
  };
  // Parcel to be paid at pickup: the kitchen gets its ticket now and the order waits with the held ones (RM-C6).
  const payLater = () => {
    const id = checkId();
    if (!id || lines().length === 0) return;
    if (drafts() === 0 || served()) return newOrder();
    void app.run(() => sendKot(app.rt.ctx, id), newOrder);
  };
  // Behind the adds: saving while the first item is still being written must not open a second check.
  const saveCustomer = (c: Customer): Promise<void> => {
    const next = chain.then(async () => {
      const id = await ensureCheck();
      if (id && (await app.run(() => setCustomer(app.rt.ctx, id, c)))) setCustomerOpen(false);
    });
    chain = next.catch(() => undefined);
    return next;
  };
  const onNewBill = (id: string) => {
    setCurrent(id);
    setSelectedLine(undefined);
    const n = /(\d+)$/.exec(app.snap().get<Check>("check", id)?.label ?? "")?.[1] ?? String(checks().length);
    toasts.show(app.t("order.newbill.added", { n }));
  };

  /** Selected-line keys (UX-13). True when the key was one of them, so it is not typed into the empty search field. */
  const lineKey = (e: KeyboardEvent): boolean => {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const l = selected();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const all = lines();
      const i = all.findIndex((x) => x.id === l?.id) + (e.key === "ArrowUp" ? -1 : 1);
      setSelectedLine(all[Math.max(0, Math.min(all.length - 1, i))]?.id);
    } else if (e.key === "+" || e.key === "-") {
      if (l?.state === "draft") void app.run(() => setLineQty(app.rt.ctx, l.id, l.qty_milli + (e.key === "+" ? 1000 : -1000)));
    } else if (e.key === "Delete") {
      if (l?.state === "draft") void app.run(() => removeDraft(app.rt.ctx, l.id));
      else if (l) setCancelLine(l.id);
    } else return false;
    return true;
  };

  const onKey = (e: KeyboardEvent) => {
    if (!counter()) return;
    const target = e.target as HTMLElement | null;
    const inField = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
    const a = shortcutFor(e, inField);
    if (!a) {
      if (!inField && !e.defaultPrevented && !document.querySelector('[role="dialog"]') && !target?.closest?.('[role="radiogroup"]') && lineKey(e)) e.preventDefault();
      return;
    }
    e.preventDefault();
    if (a === "new_order") newOrder();
    else if (a === "search") searchEl?.focus();
    else if (a === "discount" && app.can("bill.discount.apply") && lines().length > 0) setDiscount(true);
    else if (a === "hold") hold();
    else if (a === "held") app.go({ id: "held" });
    else if (a === "pay") pay(false);
    else if (a === "exact_cash") pay(true);
    else if (a === "print") doPresent();
    else if (a === "lock") app.lock();
    else if (a === "help") setHelp(true);
    else if (a === "escape") {
      setHelp(false);
      setDiscount(false);
    }
  };
  document.addEventListener("keydown", onKey);
  onCleanup(() => document.removeEventListener("keydown", onKey));

  const billTabs = createMemo(() =>
    checks().map((c, i) => {
      const shown = presentedAt(app, c.id);
      return { id: c.id, label: c.label ?? app.t("order.bill", { n: i + 1 }), totalPaise: totals(app, c.id)?.total ?? 0, ...(shown ? { note: app.t("order.prebill.tab", { n: shown.count }) } : {}) };
    }),
  );
  const total = () => sum()?.total ?? lines().reduce((s, l) => s + lineTotalPaise(l), 0);
  const panelTotals = createMemo<OrderTotalRow[]>(() => {
    const id = checkId();
    const open = check()?.status === "open";
    return totalRows(app, sum()?.c).map((r) => {
      if (id && open && r.id === "discount" && sum()?.c.billDiscount && app.can("bill.discount.apply")) {
        return { ...r, removeLabel: app.t("order.discount.remove"), onRemove: () => void app.run(() => removeDiscount(app.rt.ctx, id)) };
      }
      if (id && open && r.id === "service" && app.can("bill.service_charge.remove")) {
        return { ...r, removeLabel: app.t("order.service.remove"), onRemove: () => void app.run(() => removeServiceCharge(app.rt.ctx, id)) };
      }
      return r;
    });
  });

  // Focus returns to the search field when the last dialog or sheet of this screen closes (UX-13).
  createEffect(
    () => Boolean(sheetItem() || cancelLine() || discount() || help() || customer() || preview()),
    (open, wasOpen) => {
      if (wasOpen && !open) setTimeout(focusSearch);
    },
  );
  const printMode = () => settingsFrom((e) => app.snap().list(e)).number_at === "print";
  const title = () => (counter() ? app.t("counter.title") : (table() as { name?: string } | undefined)?.name ?? "");
  const tokenLabel = () => (check()?.token_no ? app.t("counter.token", { n: check()?.token_no ?? 0 }) : "");
  // RS06: KOTs of this check the kitchen printer has not taken. Never a modal, never blocks the next order.
  const failedKots = createMemo(() => {
    const snap = app.snap();
    return app.jobs().filter((j) => j.kind === "kot" && j.lastError && snap.get<{ check_id: string }>("kot", j.id)?.check_id === checkId());
  });
  const giveByHand = (mode: "by_hand" | "verbal") => {
    for (const j of failedKots()) {
      void app.run(async () => {
        await handover(app.rt.ctx, j.id, mode);
        app.rt.fakes.hub.remove(j.printerId, j.id);
      });
    }
  };
  const retryKots = () => {
    for (const j of failedKots()) app.rt.fakes.hub.retry(j.printerId, j.id);
    void app.rt.fakes.hub.flush();
  };

  return (
    <section class={`app-order${expanded() ? " app-order--expanded" : ""}`} data-testid={counter() ? "counter-screen" : "order-screen"}>
      <header class="app-order__head">
        <Show when={!counter()}>
          <BackButton />
        </Show>
        <h1 data-testid="order-title">{title()}</h1>
        <span data-testid="order-token">{tokenLabel()}</span>
        <Show when={!counter()}>
          <Button variant="secondary" data-testid="table-actions" onClick={() => setActions(true)}>
            {app.t("order.actions")}
          </Button>
        </Show>
        <Show when={counter()}>
          <OrderTypeToggle
            label={app.t("counter.type")}
            options={(["counter", "takeaway"] as const).map((k) => ({ id: k, label: app.t(`counter.type.${k}`), disabled: check() !== undefined && orderType() !== k }))}
            selected={orderType()}
            onSelect={(k) => {
              setNewType(k as "counter" | "takeaway");
              setNewServed(undefined);
            }}
          />
          <CheckRow label={app.t("counter.served")} checked={served()} disabled={check() !== undefined} data-testid="order-served" onChange={setNewServed} />
          <Button class="app-more-button" aria-expanded={more() ? "true" : "false"} data-testid="counter-more" onClick={() => setMore(!more())}>
            {app.t("counter.more")}
          </Button>
          <div class={`app-counter-nav${more() ? " app-counter-nav--open" : ""}`} data-testid="counter-nav">
            <Show when={app.can("order.create")}>
              <Button data-testid="open-held" onClick={() => app.go({ id: "held" })}>
                {app.t("counter.held", { n: heldCount() })}
              </Button>
            </Show>
            <Show when={app.can("bill.reprint")}>
              <Button data-testid="open-bills" onClick={() => app.go({ id: "bills" })}>
                {app.t("counter.bills")}
              </Button>
            </Show>
            <Show when={app.can("shift.close")}>
              <Button data-testid="open-shift" onClick={() => app.go({ id: "shiftclose" })}>
                {app.t("counter.shift")}
              </Button>
            </Show>
            <Show when={app.jobs().length > 0 && app.can("bill.reprint")}>
              <Button data-testid="open-print" onClick={() => app.go({ id: "print" })}>
                {app.t("counter.printjobs", { n: app.jobs().length })}
              </Button>
            </Show>
          </div>
        </Show>
      </header>

      <Show when={!counter() && billTabs().length > 0}>
        <BillTabs label={app.t("order.bills")} bills={billTabs()} selected={checkId()} onSelect={setCurrent} data-testid="bill-tabs" />
      </Show>
      <Show when={tableBilled()}>
        <InlineAlert kind="info" data-testid="billed-notice">
          {app.t("order.billed.notice")}
        </InlineAlert>
      </Show>
      <Show when={failedKots().length > 0}>
        <InlineAlert kind="danger" data-testid="send-notdelivered">
          {app.t("send.notdelivered")}
          <Button variant="secondary" data-testid="send-retry" onClick={retryKots}>
            {app.t("send.retry")}
          </Button>
          <Button variant="secondary" data-testid="send-by-hand" onClick={() => giveByHand("by_hand")}>
            {app.t("send.byhand")}
          </Button>
          <Button variant="secondary" data-testid="send-verbal" onClick={() => giveByHand("verbal")}>
            {app.t("send.verbal")}
          </Button>
        </InlineAlert>
      </Show>

      <div class="app-order__body">
        <div class="app-order__menu">
          <label class="hy-field">
            <span class="hy-field__label">{app.t("order.search")}</span>
            <input
              ref={searchEl}
              class="hy-input"
              type="text"
              autocomplete="off"
              // On a phone the visible label is hidden to leave room for items (RC-2).
              placeholder={app.t("order.search")}
              data-testid="code-input"
              value={search()}
              onInput={(e) => typeSearch(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") typeSearch("");
                else if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  submitCode();
                } else if (counter() && search() === "" && lineKey(e)) e.preventDefault();
              }}
            />
          </label>
          <Show when={noCode()}>
            <InlineAlert kind="warning" data-testid="code-nomatch">
              {app.t("order.nocode", { code: noCode() ?? "" })}
            </InlineAlert>
          </Show>
          <CategoryTabs
            label={app.t("order.categories")}
            categories={[{ id: "", label: app.t("order.quick") }, ...categories().map((c) => ({ id: c.id, label: c.name_en }))]}
            selected={category() ?? ""}
            onSelect={(id) => {
              typeSearch("");
              setCategory(id || undefined);
            }}
          />
          <Show when={search().trim() && items().length === 0}>
            <EmptyState title={app.t("order.nomatch", { query: search().trim() })} data-testid="search-empty">
              <Button
                data-testid="search-clear"
                onClick={() => {
                  typeSearch("");
                  focusSearch();
                }}
              >
                {app.t("order.clearsearch")}
              </Button>
            </EmptyState>
          </Show>
          <QuickItemGrid label={app.t("order.items")}>
            <For each={items()}>
              {(i) => (
                <ItemTile
                  name={i.name_en}
                  pricePaise={menuPrice(menu(), i.id)}
                  {...(i.code ? { code: i.code } : {})}
                  {...(VEG[i.veg_mark] ? { veg: VEG[i.veg_mark] as VegMark } : {})}
                  onAdd={() => tapItem(i)}
                />
              )}
            </For>
          </QuickItemGrid>
        </div>

        <div class="app-order__panel">
          <OrderPanel
            label={app.t("order.panel")}
            {...(!counter() && billTabs().length > 0 ? { title: billTabs().find((x) => x.id === checkId())?.label ?? "" } : {})}
            lines={panelLines()}
            totals={panelTotals()}
            totalPaise={total()}
            selectedId={counter() ? selected()?.id : undefined}
            empty={<Empty text={app.t("order.empty")} testid="order-empty" />}
            onQtyChange={(id, q) => void app.run(() => setLineQty(app.rt.ctx, id, Math.round(q * 1000)))}
            onRemove={(id) => void app.run(() => removeDraft(app.rt.ctx, id))}
            onCancel={(id) => setCancelLine(id)}
          />
        </div>
      </div>

      <button type="button" class="app-order__summary" aria-expanded={expanded() ? "true" : "false"} data-testid="order-summary" onClick={() => setExpanded(!expanded())}>
        {app.t("order.summary", { n: lines().reduce((s, l) => s + l.qty_milli / 1000, 0), amount: formatMoney(total()) })}
      </button>
      <div class="app-order__bar" data-testid="order-actions">
        <Show when={counter()}>
          <Button keyHint="F2" data-testid="new-order" onClick={newOrder}>
            {app.t("counter.new")}
          </Button>
        </Show>
        <Show when={drafts() > 0 && !(counter() && served())}>
          <Button variant={counter() ? "secondary" : "primary"} size="large" data-testid="send" onClick={sendNow}>
            {app.t("order.send", { n: drafts() })}
          </Button>
        </Show>
        <Show when={counter()}>
          <Button keyHint="F5" data-testid="hold" disabled={lines().length === 0} onClick={hold}>
            {app.t("counter.hold")}
          </Button>
        </Show>
        <Show when={!counter() && lines().length > 0 && app.can("bill.request") && !app.can("bill.finalize")}>
          <Button
            variant={drafts() > 0 ? "secondary" : "primary"}
            size="large"
            data-testid="bill-please"
            onClick={() => {
              const id = checkId();
              if (id) void app.run(() => billPlease(app.rt.ctx, id));
            }}
          >
            {app.t("order.billplease")}
          </Button>
        </Show>
        <Show when={lines().length > 0 && app.can("bill.present")}>
          <Button variant="secondary" data-testid="present" onClick={doPresent}>
            {printMode() ? app.t("order.printbill") : app.t("order.present")}
          </Button>
        </Show>
        <Show when={(counter() || lines().length > 0) && app.can("bill.discount.apply")}>
          <Button {...(counter() ? { keyHint: "F4" } : {})} data-testid="discount" disabled={lines().length === 0} onClick={() => setDiscount(true)}>
            {app.t("order.discount")}
          </Button>
        </Show>
        <Show when={counter() && app.can("bill.customer_details.edit")}>
          <Button data-testid="customer" onClick={() => setCustomerOpen(true)}>
            {app.t("counter.customer")}
          </Button>
        </Show>
        <Show when={counter() && orderType() === "takeaway"}>
          <Button data-testid="pay-later" disabled={lines().length === 0} onClick={payLater}>
            {app.t("counter.paylater")}
          </Button>
        </Show>
        <Show when={(counter() || lines().length > 0) && app.can("bill.finalize")}>
          <Button
            variant={counter() || drafts() === 0 ? "primary" : "secondary"}
            size="large"
            class="app-order__pay"
            {...(counter() ? { keyHint: "F8" } : {})}
            data-testid="pay"
            disabled={lines().length === 0}
            onClick={() => pay(false)}
          >
            {app.t("order.pay")}
          </Button>
        </Show>
      </div>

      <PreBillSheet checkId={preview()} onClose={() => setPreview(undefined)} onPay={() => pay(false)} />
      <CustomerDialog open={customer()} check={check()} onSave={(c) => void saveCustomer(c)} onClose={() => setCustomerOpen(false)} />
      <ItemSheet itemId={sheetItem()} onClose={() => setSheetItem(undefined)} onAdd={(sel) => void add(sel).then(() => setSheetItem(undefined))} />
      <CancelDialog lineId={cancelLine()} onClose={() => setCancelLine(undefined)} />
      <Show when={checkId()}>
        <DiscountSheet checkId={checkId() as string} open={discount()} onClose={() => setDiscount(false)} />
        <TableActions open={actions()} onClose={() => setActions(false)} onNewBill={onNewBill} checkId={checkId() as string} seatingId={check()?.seating_id} />
      </Show>
      <Dialog open={unsent()} title={app.t("pay.unsent.title")} onClose={() => setUnsent(false)} data-testid="unsent-dialog">
        <p>{app.t("pay.unsent.body", { n: draftCount(lines()) })}</p>
        <Button
          data-testid="unsent-continue"
          onClick={() => {
            const id = checkId();
            if (!id) return;
            setUnsent(false);
            app.go({ id: "tender", checkId: id });
          }}
        >
          {app.t("pay.unsent.continue")}
        </Button>
        <Button
          variant="primary"
          data-testid="unsent-send-pay"
          onClick={() => {
            const id = checkId();
            if (!id) return;
            void app.run(
              () => sendKot(app.rt.ctx, id),
              () => {
                setUnsent(false);
                app.go({ id: "tender", checkId: id });
              },
            );
          }}
        >
          {app.t("pay.unsent.send")}
        </Button>
      </Dialog>
      <Dialog open={help()} title={app.t("keys.title")} onClose={() => setHelp(false)} data-testid="shortcuts-dialog">
        <ul>
          <For each={SHORTCUT_SHEET}>
            {(s) => (
              <li>
                <kbd>{s.keys}</kbd> {app.t(`keys.${s.action}`)}
              </li>
            )}
          </For>
        </ul>
      </Dialog>
    </section>
  );
}

function menuPrice(m: Menu, itemId: string): number {
  try {
    const v = m.defaultVariant(itemId);
    return m.unitPrice(itemId, v?.id);
  } catch {
    return 0;
  }
}
