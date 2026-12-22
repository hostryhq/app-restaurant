import { fireEvent } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { addLine, openTableCheck, sendKot, settle, startShift } from "../data/trading";
import { assertStationNameFree } from "../domain/stations";
import { createAppTranslator, en } from "../i18n";
import { errorKey } from "./app-state";
import { byId, find, mountApp, queryById, text, until, type Ui } from "../test/ui";
import { rows, world } from "../test/world";

/** Behaviour fixed after the 2026-12-22 demo UX review (findings UX-1 to UX-13). */

type Check = { id: string; order_type: string; served_only?: boolean; discount_value?: number; status: string };
type Line = { id: string; check_id: string; item_id: string; qty_milli: number; state: string };

const key = (el: Element, k: string): boolean => {
  const notCancelled = fireEvent.keyDown(el, { key: k });
  flush();
  return !notCancelled;
};

async function cashier(): Promise<Ui> {
  const w = await world();
  await w.signIn("Asha");
  await startShift(w.rt.ctx, 0);
  w.rt.setSession(undefined);
  const ui = await mountApp({ world: w });
  await ui.login("Asha");
  await find("counter-screen");
  return ui;
}

describe("cash entry (UX-2)", () => {
  it("the first key replaces the prefilled due, change is formatted money and large change is questioned", async () => {
    const ui = await cashier();
    await ui.tap("item-12"); // due ₹84
    await ui.tap("pay");
    await find("tender-screen");
    expect(text("tender-exact")).toContain("₹84.00");
    for (const k of ["5", "0", "0"]) key(document.body, k);
    expect(text("tender-amount-value")).toBe("₹500.00"); // not ₹84,500.00
    expect(text("tender-change")).toContain("₹416.00");
    expect(queryById("tender-check")).toBeNull();
    key(document.body, "0");
    expect(text("tender-change")).toContain("₹4,916.00");
    expect(queryById("tender-check")).not.toBeNull();
    expect(text("tender-settle")).toContain("₹4,916.00");
    await ui.tap("tender-settle");
    await until(() => expect(rows(ui.rt, "payment")[0]).toMatchObject({ amount_paise: 8400, tendered_paise: 500_000, change_paise: 491_600 }));
  });

  it("an amount below the due says how much is short and cannot settle", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await ui.tap("pay");
    await find("tender-screen");
    key(document.body, "5");
    expect(text("tender-short")).toContain("₹79.00");
    expect((byId("tender-settle") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("kitchen ticket content (UX-1)", () => {
  it("shows the variant in the item name, every modifier and the note", async () => {
    const w = await world({ deviceKind: "kds" });
    await w.signIn("Ravi");
    const { checkId } = await openTableCheck(w.rt.ctx, "tb-1");
    await addLine(w.rt.ctx, checkId, { itemId: "it-parotta", variantId: "v-parotta-half", qtyMilli: 2000 });
    await addLine(w.rt.ctx, checkId, { itemId: "it-chicken", modifierIds: ["md-mild", "md-gravy"], note: "no onion", qtyMilli: 1000 });
    await sendKot(w.rt.ctx, checkId);
    w.rt.setSession(undefined);
    await mountApp({ world: w });
    await find("kds-screen");
    await until(() => {
      const screen = text("kds-screen");
      for (const s of ["PAROTTA (Half)", "+ Mild", "+ Extra gravy", "Note: no onion"]) expect(screen).toContain(s);
    });
  });
});

describe("cashier reaches Bills and Shift from the counter (UX-3)", () => {
  it("opens both, and the order on the counter is still there on return", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await until(() => expect(rows(ui.rt, "order_line")).toHaveLength(1));
    await ui.tap("open-bills");
    await find("bills-screen");
    await ui.tap("back");
    await ui.tap("open-shift");
    await find("shiftclose-screen");
    await ui.tap("back");
    await until(() => expect(text("order-total")).toBe("₹84.00"));
  });

  it("a waiter on a counter device sees neither", async () => {
    await mountApp({ signedIn: "Ravi" });
    await find("counter-screen");
    expect(queryById("open-bills")).toBeNull();
    expect(queryById("open-shift")).toBeNull();
    expect(queryById("open-print")).toBeNull();
  });
});

describe("order screen actions (UX-4, UX-6)", () => {
  it("Send and Pay sit in the pinned action bar, outside the scrolling panel, and only Send is primary while drafts exist", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await until(() => expect(queryById("send")).not.toBeNull());
    for (const id of ["send", "pay"]) {
      expect(byId("order-actions").contains(byId(id))).toBe(true);
      expect(byId("order-panel").contains(byId(id))).toBe(false);
    }
    expect(byId("send").classList.contains("hy-btn--primary")).toBe(true);
    expect(byId("pay").classList.contains("hy-btn--primary")).toBe(false);
  });
});

describe("new bill (UX-8)", () => {
  it("is selected at once, so the next item goes on it", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await until(() => expect(rows(ui.rt, "order_line")).toHaveLength(1));
    const first = rows<Line>(ui.rt, "order_line")[0]!.check_id;
    await ui.tap("table-actions");
    await ui.tap("act-newbill");
    await until(() => expect(text("order-panel-title")).toContain("Bill 2"));
    expect(document.body.textContent).toContain("New items go on Bill 2");
    await ui.tap("item-31");
    await until(() => expect(rows<Line>(ui.rt, "order_line")).toHaveLength(2));
    expect(rows<Line>(ui.rt, "order_line").find((l) => l.item_id !== "it-dosa")?.check_id).not.toBe(first);
  });
});

describe("Present (UX-9)", () => {
  it("opens the slip with a printed status and marks the bill", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await ui.tap("present");
    await find("prebill-sheet");
    expect(text("prebill-sheet")).toContain("Not a tax invoice");
    await until(() => expect(byId("prebill-status").dataset.status).toBe("printed"));
    await ui.tap("prebill-close");
    await until(() => expect(text("bill-tabs")).toContain("Pre-bill 1"));
  });

  it("keeps the slip on screen with a retry when the printer fails", async () => {
    const ui = await cashier();
    ui.rt.fakes.bill.failWith = "offline";
    await ui.tap("item-12");
    await ui.tap("present");
    await until(() => expect(byId("prebill-status").dataset.status).toBe("failed"));
    expect(queryById("prebill-retry")).not.toBeNull();
  });
});

describe("counter totals and action bar (UX-11, UX-12)", () => {
  it("shows the discount above the total and takes it off again", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await ui.tap("discount");
    const value = (await find("discount-value")) as HTMLInputElement;
    value.value = "10";
    fireEvent.input(value);
    flush();
    await ui.tap("reason-rc-disc-regular");
    await ui.tap("discount-apply");
    await until(() => expect(text("order-total-discount")).toContain("-₹8.00"));
    expect(text("order-total-subtotal")).toContain("₹80.00");
    expect(queryById("order-total-tax")).not.toBeNull();
    await ui.tap("order-total-discount-remove");
    await until(() => expect(queryById("order-total-discount")).toBeNull());
    expect(text("order-total")).toBe("₹84.00");
  });

  it("an empty order shows Hold, Discount and Pay disabled", async () => {
    await cashier();
    for (const id of ["hold", "discount", "pay"]) expect((byId(id) as HTMLButtonElement).disabled).toBe(true);
    expect(queryById("new-order")).not.toBeNull();
    expect(queryById("customer")).not.toBeNull();
    expect(queryById("pay-later")).toBeNull();
  });

  it("a Parcel paid later sends a TAKEAWAY ticket and leaves the order held", async () => {
    const ui = await cashier();
    await ui.tap("order-type-takeaway");
    await ui.tap("item-12");
    await ui.tap("pay-later");
    await until(() => expect(rows<{ table_name: string }>(ui.rt, "kot")[0]?.table_name).toContain("TAKEAWAY"));
    expect(rows<Check>(ui.rt, "check")[0]).toMatchObject({ order_type: "takeaway", status: "open" });
    await until(() => expect(text("open-held")).toContain("1"));
    expect(queryById("order-empty")).not.toBeNull();
    await ui.tap("open-held");
    await ui.tap("held-1");
    await ui.tap("open-bills");
    await ui.tap("back"); // the recalled order is still the counter's open order
    await until(() => expect(text("order-total")).toBe("₹84.00"));
  });

  it("an order marked already served is settled with no kitchen ticket", async () => {
    const ui = await cashier();
    fireEvent.click(byId("order-served"));
    flush();
    await ui.tap("item-12");
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.served_only).toBe(true));
    expect(queryById("send")).toBeNull();
    await ui.tap("pay");
    await ui.tap("tender-exact");
    await until(() => expect(rows(ui.rt, "bill")).toHaveLength(1));
    expect(rows(ui.rt, "kot")).toHaveLength(0);
  });
});

describe("keyboard (UX-10, UX-13)", () => {
  it("PIN digits typed with no click sign the member in", async () => {
    const ui = await mountApp();
    await ui.tap("login-user-m-asha");
    await find("login-pin");
    for (const k of ["1", "1", "1", "1"]) key(document.body, k);
    key(document.body, "Enter");
    await until(() => expect(queryById("app-header")).not.toBeNull());
  });

  it("a manager's PIN can be typed on the approval dialog and focus returns to search (UX-10, UX-13)", async () => {
    const ui = await cashier();
    const search = byId("code-input");
    await until(() => expect(document.activeElement).toBe(search));
    await ui.enter("12");
    await ui.tap("discount");
    const value = (await find("discount-value")) as HTMLInputElement;
    value.value = "30";
    fireEvent.input(value);
    flush();
    byId("reason-chips").querySelector("button")!.click();
    flush();
    await ui.tap("discount-apply");
    await find("approval-dialog");
    const manager = await find("approval-user-m-meena");
    manager.focus();
    fireEvent.click(manager);
    flush();
    for (const k of ["3", "3", "3", "3"]) key(manager, k);
    key(manager, "Enter");
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.discount_value).toBe(3000));
    await until(() => expect(document.activeElement).toBe(byId("code-input")));
  });

  it("arrows, plus, minus and Delete in the empty search field act on the selected line", async () => {
    const ui = await cashier();
    const search = byId("code-input") as HTMLInputElement;
    await until(() => expect(document.activeElement).toBe(search));
    await ui.enter("12");
    await ui.enter("31");
    await until(() => expect(rows(ui.rt, "order_line")).toHaveLength(2));
    const qty = (item: string) => rows<Line>(ui.rt, "order_line").find((l) => l.item_id === item)?.qty_milli;
    const added = () => rows<Line>(ui.rt, "order_line").find((l) => l.item_id !== "it-dosa")!;
    await until(() => expect(byId(`order-line-${added().id}`).dataset.selected).toBe("true"));
    expect(key(search, "+")).toBe(true); // swallowed, not typed
    await until(() => expect(qty(added().item_id)).toBe(2000));
    key(search, "-");
    await until(() => expect(qty(added().item_id)).toBe(1000));
    key(search, "ArrowUp");
    key(search, "+");
    await until(() => expect(qty("it-dosa")).toBe(2000));
    key(search, "Delete");
    await until(() => expect(text("order-total")).toBe("₹32.00"));
  });

  it("F5 is always taken from the browser, also away from the counter", async () => {
    await cashier();
    byId("open-bills").click();
    flush();
    await find("bills-screen");
    expect(key(document.body, "F5")).toBe(true);
  });
});

/** Findings UX-14 to UX-35. */

describe("unknown code and empty search (UX-14)", () => {
  it("names the code that does not exist, adds nothing, and offers to clear a search with no match", async () => {
    const ui = await cashier();
    await ui.enter("999");
    await until(() => expect(text("code-nomatch")).toContain("No item with code 999"));
    expect(text("search-empty")).toContain("No items match '999'");
    expect(rows(ui.rt, "order_line")).toHaveLength(0);
    await ui.tap("search-clear");
    expect(queryById("code-nomatch")).toBeNull();
    expect(queryById("search-empty")).toBeNull();
  });
});

describe("sent lines are cancelled from the line (UX-15)", () => {
  it("opens the cancel dialog from the line menu, with focus on the safe button (UX-20)", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await ui.tap("send");
    await until(() => expect(rows<Line>(ui.rt, "order_line")[0]?.state).toBe("sent"));
    const id = rows<Line>(ui.rt, "order_line")[0]!.id;
    await ui.tap(`order-line-${id}-menu`);
    await ui.tap(`cancel-line-${id}`);
    await find("cancel-dialog");
    await until(() => expect(document.activeElement).toBe(byId("cancel-back")));
  });
});

describe("tender tabs and non-cash clamp (UX-27, UX-28)", () => {
  it("keeps Cash, UPI, Card in that order and holds a UPI amount at the amount due", async () => {
    const ui = await cashier();
    await ui.tap("item-12"); // due ₹84
    await ui.tap("pay");
    await find("tender-screen");
    const order = () => Array.from(byId("tender-tabs").querySelectorAll<HTMLElement>('[role="radio"]')).map((e) => e.dataset.testid);
    expect(order().slice(0, 3)).toEqual(["tender-cash", "tender-upi", "tender-card"]);
    await ui.tap("tender-upi");
    for (const k of ["3", "8", "9"]) key(document.body, k);
    expect(text("tender-amount-value")).toBe("₹84.00");
    expect(text("tender-amount-max")).toBe("UPI cannot be more than the amount due");
    await ui.tap("tender-settle");
    await until(() => expect(rows(ui.rt, "payment")[0]).toMatchObject({ tender: "upi", amount_paise: 8400 }));
  });
});

describe("shift count and cash movements (UX-25)", () => {
  it("holds no cash movement controls on the count view, and a cash out is recorded with its reason", async () => {
    const ui = await cashier();
    await ui.tap("open-shift");
    await ui.tap("shift-cash-out");
    await find("cash-sheet");
    for (const k of ["5", "0"]) key(document.body, k);
    await ui.tap("reason-owner");
    await ui.tap("move-submit");
    await until(() => expect(rows(ui.rt, "cash_event")[0]).toMatchObject({ kind: "owner_cash_drop", amount_paise: 5000, note: "cash.reason.owner" }));
    await ui.tap("shift-count-open");
    await find("blind-count");
    expect(queryById("shift-cash-in")).toBeNull();
    expect(queryById("shift-cash-out")).toBeNull();
  });
});

describe("Kitchen mode needs kds.view (UX-17)", () => {
  it("is offered to a manager, on the dark kitchen theme, and not to a cashier", async () => {
    await cashier();
    expect(queryById("mode-kitchen")).toBeNull();
    document.body.innerHTML = "";
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-kitchen");
    await find("kds-screen");
    expect(byId("kds-screen").dataset.theme).toBe("kds");
    const chips = Array.from(byId("station-select").querySelectorAll('[role="radio"]')).map((e) => e.textContent);
    expect(chips).toContain("Station: All");
    expect(new Set(chips).size).toBe(chips.length);
  });
});

describe("station names (UX-17)", () => {
  it("refuses a name another station of the outlet has, ignoring case and spaces, and allows renaming itself", () => {
    const stations = [{ id: "a", name: "Tandoor" }, { id: "b", name: "Juice Bar" }];
    expect(() => assertStationNameFree(stations, { name: "  juice   BAR " })).toThrowError(expect.objectContaining({ code: "station_name_taken" }));
    expect(() => assertStationNameFree(stations, { id: "b", name: "Juice bar" })).not.toThrow();
    expect(errorKey({ code: "station_name_taken" })).toBe("error.station_name_taken");
  });
});

describe("day close rows (UX-22)", () => {
  it("shows each unbilled line with Bill, Cancel and Carry over, and force close asks first", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await until(() => expect(rows(ui.rt, "order_line")).toHaveLength(1));
    const id = rows<Line>(ui.rt, "order_line")[0]!.id;
    await startShift(ui.rt.ctx, 0);
    await ui.tap("mode-owner");
    await ui.tap("owner-dayclose");
    await find("dayclose-screen");
    const row = byId(`check-line-${id}`);
    expect(row.textContent).toContain("₹80.00");
    for (const action of ["bill", "cancel", "carry"]) expect(row.contains(byId(`dayclose-${action}-${id}`))).toBe(true);
    const shift = rows<{ id: string }>(ui.rt, "shift")[0]!.id;
    await ui.tap(`force-close-${shift}`);
    await find("force-dialog");
    expect(rows<{ status: string }>(ui.rt, "shift")[0]?.status).toBe("open");
    await ui.tap("force-back");
    await ui.tap(`dayclose-carry-${id}`);
    await until(() => expect(queryById(`check-line-${id}`)).toBeNull());
  });
});

describe("pre-bill with unsent items (UX-9)", () => {
  it("lists the unsent line on the slip and warns", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await ui.tap("present");
    await find("prebill-sheet");
    expect(text("prebill")).toContain("₹80.00");
    expect(text("prebill-unsent")).toContain("1 item(s) not sent");
  });
});

describe("continue without sending (UX-29)", () => {
  it("goes to payment with no kitchen ticket", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await ui.tap("pay");
    await ui.tap("unsent-continue");
    await find("tender-screen");
    expect(rows(ui.rt, "kot")).toHaveLength(0);
  });
});

describe("another member after a lock (UX-35)", () => {
  it("does not get the tender screen; the same member does", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await ui.tap("pay");
    await find("tender-screen");
    ui.press("l", { ctrlKey: true });
    // The tender screen has no Ctrl+L of its own.
    if (!queryById("lock-screen")) await ui.tap("lock");
    await ui.login("Asha");
    await find("tender-screen");
    await ui.tap("lock");
    await ui.login("Meena");
    await find("counter-screen");
    expect(queryById("tender-screen")).toBeNull();
    await until(() => expect(text("order-total")).toBe("₹84.00"));
  });
});

describe("+40% pseudo-locale (UX-26)", () => {
  it("lengthens every message by at least 40% and keeps its placeholders", () => {
    const plain = createAppTranslator();
    const long = createAppTranslator({ pseudo: true });
    for (const k of Object.keys(en)) {
      const a = plain.t(k);
      const b = long.t(k);
      expect(b.startsWith(a), k).toBe(true);
      expect(b.length, k).toBeGreaterThanOrEqual(Math.floor(a.length * 1.4));
    }
    expect(long.t("order.send", { n: 2 })).toContain("Send 2");
  });
});

describe("free and billed tables (RC-6)", () => {
  it("says the bill is issued only on the table whose bill was issued", async () => {
    const w = await world();
    await w.signIn("Meena");
    const { checkId } = await openTableCheck(w.rt.ctx, "tb-1");
    await addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    await settle(w.rt.ctx, checkId, { payments: [] });
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Meena");
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await find("order-screen");
    expect(queryById("billed-notice")).toBeNull();
    await ui.tap("back");
    await ui.tap("table-T1");
    await find("billed-notice");
  });
});

describe("open shift sheet (RC-15)", () => {
  it("Enter opens the shift once and the payment goes through", async () => {
    const ui = await mountApp({ signedIn: "Asha" });
    await ui.tap("item-12");
    await ui.tap("pay");
    await ui.tap("tender-exact");
    await find("open-shift-sheet");
    // A deliberate Enter, not the tail of the one that asked for the shift (N1).
    ui.clock.advance(1000);
    key(document.body, "Enter");
    key(document.body, "Enter");
    await until(() => expect(rows(ui.rt, "payment")).toHaveLength(1));
    expect(rows(ui.rt, "shift")).toHaveLength(1);
  });
});
