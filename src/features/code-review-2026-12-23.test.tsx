import { fireEvent } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import * as T from "../data/trading";
import { byId, find, mountApp, queryById, text, until, type Ui } from "../test/ui";
import { Net, rows, world, type World } from "../test/world";

/** The findings of the 2026-12-23 code review of the UX fixes (docs/reviews/2026-12-23-ux-fixes-code-review.md). */

type Check = { id: string; status: string; discount_value?: number; customer_gstin?: string; seating_id?: string };
type Line = { id: string; check_id: string; item_id: string; qty_milli: number; state: string };
type Shift = { id: string; status: string; opened_by: string };
type Bill = { id: string; discount_paise: number; customer_gstin?: string };

const GSTIN = "32ABCDE1234F1Z5";

const key = (k: string, init: KeyboardEventInit = {}) => {
  fireEvent.keyDown(document.body, { key: k, ...init });
  flush();
};
const type = (id: string, value: string) => {
  const el = byId(id) as HTMLInputElement;
  el.value = value;
  fireEvent.input(el);
  flush();
};

async function cashierWorld(): Promise<World> {
  const w = await world();
  await w.signIn("Asha");
  await T.startShift(w.rt.ctx, 0);
  w.rt.setSession(undefined);
  return w;
}
async function cashier(): Promise<Ui> {
  const ui = await mountApp({ world: await cashierWorld() });
  await ui.login("Asha");
  await find("counter-screen");
  return ui;
}
/** Asha at the tender screen with one masala dosa on the counter (due ₹84). */
async function atTender(): Promise<Ui> {
  const ui = await cashier();
  await ui.tap("item-12");
  await ui.tap("pay");
  await find("tender-screen");
  return ui;
}

const list = (w: World) => (e: string) => w.rt.data.snapshot().list(e);
async function approve(w: World, b: T.ApprovalBinding): Promise<string> {
  const ap = await w.rt.identity.approve("m-meena", "3333", b.permission, "m-asha", b);
  if (!ap.ok) throw new Error("approval");
  return ap.approvalId;
}

describe("H1: only the member who opened a shift, or a manager, closes it or moves its cash", () => {
  async function meenasShift() {
    const w = await world();
    await w.signIn("Meena");
    const shiftId = await T.startShift(w.rt.ctx, 100_000);
    return { w, shiftId };
  }

  it("refuses another cashier's close and cash movement", async () => {
    const { w, shiftId } = await meenasShift();
    await w.signIn("Asha");
    await expect(T.closeShift(w.rt.ctx, shiftId, 0)).rejects.toThrow("shift.close.any");
    await expect(T.cashMove(w.rt.ctx, "cash_out", 5000, "x")).rejects.toThrow("shift.close.any");
    expect(rows(w.rt, "shift_close")).toHaveLength(0);
    expect(rows(w.rt, "cash_event")).toHaveLength(0);
  });

  it("lets the opener close their own, and a manager close another's", async () => {
    const w = await cashierWorld();
    await w.signIn("Meena");
    const id = rows<Shift>(w.rt, "shift")[0]!.id;
    await T.cashMove(w.rt.ctx, "cash_in", 5000, "x");
    await T.closeShift(w.rt.ctx, id, 5000);
    await w.signIn("Asha");
    const own = await T.startShift(w.rt.ctx, 0);
    await T.closeShift(w.rt.ctx, own, 0);
    expect(rows<Shift>(w.rt, "shift").map((s) => s.status)).toEqual(["closed", "closed"]);
  });

  it("tells another cashier whose shift it is and offers no close or cash buttons", async () => {
    const { w } = await meenasShift();
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Asha");
    await ui.tap("open-shift");
    await find("shiftclose-screen");
    expect(text("shiftclose-other")).toContain("Meena");
    for (const id of ["shift-count-open", "shift-cash-in", "shift-cash-out"]) expect(queryById(id)).toBeNull();
  });
});

describe("H2: F9 never records cash while another tender is selected", () => {
  it("does nothing on UPI, and the primary button shows Enter, not F9", async () => {
    const ui = await atTender();
    await ui.tap("tender-upi");
    expect(text("tender-settle")).not.toContain("F9");
    expect(text("tender-settle")).toContain("Enter");
    key("F9");
    await until(() => expect(text("tender-screen")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 100));
    expect(rows(ui.rt, "payment")).toHaveLength(0);
    key("Enter");
    await until(() => expect(rows(ui.rt, "payment")[0]).toMatchObject({ tender: "upi", amount_paise: 8400 }));
  });

  it("keeps the typed cash amount when F9 settles", async () => {
    const ui = await atTender();
    for (const k of ["1", "0", "0"]) key(k);
    key("F9");
    await until(() => expect(rows(ui.rt, "payment")[0]).toMatchObject({ tender: "cash", amount_paise: 8400, tendered_paise: 10_000, change_paise: 1600 }));
  });
});

describe("H3: a discount approval covers only the discount it approved", () => {
  async function three() {
    const w = await world();
    await w.signIn("Asha");
    const checkId = await T.newCounterCheck(w.rt.ctx);
    const lineId = await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 3000 });
    const discount = async (kind: "percent" | "amount", value: number, approved = false) => {
      const approvalId = approved ? await approve(w, T.discountBinding(checkId, kind, value, "rc-disc-regular")) : undefined;
      await T.applyDiscount(w.rt.ctx, { checkId, kind, value, reasonCodeId: "rc-disc-regular", ...(approvalId ? { approvalId } : {}) });
    };
    const settle = () => T.settle(w.rt.ctx, checkId, { payments: [] });
    return { w, lineId, discount, settle };
  }

  it("removing the discount ends the approval", async () => {
    const { w, lineId, discount, settle } = await three();
    await discount("percent", 3000, true);
    const [check] = rows<Check>(w.rt, "check");
    await T.removeDiscount(w.rt.ctx, check!.id);
    await discount("amount", 2400); // 10%: within the limit, no approval asked
    await T.setLineQty(w.rt.ctx, lineId, 1000); // now ₹24 off ₹80
    await expect(settle()).rejects.toThrow();
    expect(rows(w.rt, "bill")).toHaveLength(0);
  });

  it("the same value applied again after a removal is not the approved discount", async () => {
    const { w, lineId, discount, settle } = await three();
    await T.setLineQty(w.rt.ctx, lineId, 1000);
    await discount("amount", 2400, true);
    await T.removeDiscount(w.rt.ctx, rows<Check>(w.rt, "check")[0]!.id);
    await T.setLineQty(w.rt.ctx, lineId, 3000);
    await discount("amount", 2400);
    await T.setLineQty(w.rt.ctx, lineId, 1000);
    await expect(settle()).rejects.toThrow();
  });

  it("replacing the discount ends the approval, and an untouched approval survives a quantity change", async () => {
    const replaced = await three();
    await replaced.discount("percent", 3000, true);
    await replaced.discount("amount", 2400);
    await T.setLineQty(replaced.w.rt.ctx, replaced.lineId, 1000);
    await expect(replaced.settle()).rejects.toThrow();

    const kept = await three();
    await kept.discount("percent", 3000, true);
    await T.setLineQty(kept.w.rt.ctx, kept.lineId, 1000);
    await expect(kept.settle()).resolves.toMatchObject({ totalPaise: expect.any(Number) });
  });
});

describe("H4: a cleared customer GSTIN is cleared, and the invoice does not carry it", () => {
  it("from the counter's customer dialog", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await until(() => expect(rows(ui.rt, "order_line")).toHaveLength(1));
    await ui.tap("customer");
    await find("customer-dialog");
    type("customer-gstin", GSTIN);
    await ui.tap("customer-save");
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.customer_gstin).toBe(GSTIN));
    await ui.tap("customer");
    await find("customer-dialog");
    type("customer-gstin", "");
    await ui.tap("customer-save");
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.customer_gstin || "").toBe(""));
    await ui.tap("pay");
    await ui.tap("tender-exact");
    await until(() => expect(rows(ui.rt, "bill")).toHaveLength(1));
    expect(rows<Bill>(ui.rt, "bill")[0]!.customer_gstin).toBeUndefined();
  });

  it("from the check review screen", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    const { checkId } = await T.openTableCheck(ui.rt.ctx, "tb-2");
    await T.addLine(ui.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    await T.setCustomer(ui.rt.ctx, checkId, { gstin: GSTIN });
    await ui.tap("mode-owner");
    await ui.tap("owner-dayclose");
    const line = rows<Line>(ui.rt, "order_line")[0]!.id;
    await ui.tap(`dayclose-bill-${line}`);
    await find("review-screen");
    type("review-gstin", "");
    await ui.tap("review-save");
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.customer_gstin || "").toBe(""));
  });
});

describe("H5: typed PIN digits approve a discount over the discount sheet", () => {
  it("fills the pad of the approval dialog", async () => {
    const ui = await cashier();
    await ui.tap("item-12");
    await ui.tap("discount");
    await find("discount-value");
    type("discount-value", "30");
    await ui.tap("reason-rc-disc-regular");
    await ui.tap("discount-apply");
    await ui.tap("approval-user-m-meena");
    for (const k of ["3", "3", "3", "3"]) key(k);
    await until(() => expect(rows<Check>(ui.rt, "check")[0]?.discount_value).toBe(3000));
  });
});

describe("M1: Enter twice records once", () => {
  it("one cash-out", async () => {
    const ui = await cashier();
    await ui.tap("open-shift");
    await ui.tap("shift-cash-out");
    await find("cash-sheet");
    for (const k of ["5", "0"]) key(k);
    await ui.tap("reason-owner");
    key("Enter");
    key("Enter");
    await until(() => expect(queryById("cash-sheet")).toBeNull());
    await new Promise((r) => setTimeout(r, 100));
    expect(rows(ui.rt, "cash_event")).toHaveLength(1);
  });

  it("one kitchen ticket and one bill from the tender screen", async () => {
    const ui = await atTender();
    key("Enter");
    key("Enter");
    await until(() => expect(queryById("tender-screen")).toBeNull());
    await new Promise((r) => setTimeout(r, 100));
    expect(rows(ui.rt, "kot")).toHaveLength(1);
    expect(rows(ui.rt, "bill")).toHaveLength(1);
  });

  it("two sends of the same draft lines at once make one ticket", async () => {
    const w = await world();
    await w.signIn("Ravi");
    const { checkId } = await T.openTableCheck(w.rt.ctx, "tb-1");
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    await Promise.allSettled([T.sendKot(w.rt.ctx, checkId), T.sendKot(w.rt.ctx, checkId)]);
    expect(rows(w.rt, "kot")).toHaveLength(1);
    expect(rows(w.rt, "kot_line")).toHaveLength(1);
  });
});

describe("M2: a check carried over blocks the next day close again", () => {
  it("is honoured only on the business date it was carried on", async () => {
    const w = await world();
    await w.signIn("Meena");
    const { checkId } = await T.openTableCheck(w.rt.ctx, "tb-2");
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    await T.carryOver(w.rt.ctx, checkId);
    await T.closeDay(w.rt.ctx);
    w.clock.advance(24 * 3_600_000);
    await w.signIn("Meena");
    await T.ensureDayOpen(w.rt.ctx);
    await expect(T.closeDay(w.rt.ctx)).rejects.toThrow("day_blocked");
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Meena");
    await ui.tap("mode-owner");
    await ui.tap("owner-dayclose");
    const line = rows<Line>(w.rt, "order_line")[0]!.id;
    await find(`check-line-${line}`);
    expect((byId("dayclose-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("M3: a different member lands on the table's order", () => {
  it("opens T2's order, not the counter and not the tender screen", async () => {
    const ui = await mountApp({ signedIn: "Meena" });
    await ui.tap("mode-tables");
    await ui.tap("table-T2");
    await ui.tap("item-12");
    await ui.tap("pay");
    await ui.tap("unsent-continue");
    await find("tender-screen");
    await ui.tap("lock");
    await ui.login("Asha");
    await find("order-screen");
    expect(text("order-title")).toBe("T2");
    expect(queryById("tender-screen")).toBeNull();
    await until(() => expect(text("order-total")).toBe("₹84.00"));
  });
});

describe("M4: the exceptions list shows the discount that was approved", () => {
  it("still reads 30% after it was removed", async () => {
    const w = await world();
    await w.signIn("Asha");
    const checkId = await T.newCounterCheck(w.rt.ctx);
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    const approvalId = await approve(w, T.discountBinding(checkId, "percent", 3000, "rc-disc-regular"));
    await T.applyDiscount(w.rt.ctx, { checkId, kind: "percent", value: 3000, reasonCodeId: "rc-disc-regular", approvalId });
    await T.removeDiscount(w.rt.ctx, checkId);
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Meena");
    await ui.tap("mode-owner");
    await ui.tap("owner-exceptions");
    await find("exceptions-screen");
    await until(() => expect(text("exceptions-screen")).toContain("gave 30% (-₹24.00)"));
    expect(text("exceptions-screen")).toContain("Discount on the bill now: ₹0.00");
  });
});

describe("M5: part payments survive a screen lock", () => {
  async function partPaid() {
    const ui = await atTender();
    await ui.tap("tender-upi");
    for (const k of ["4", "0"]) key(k);
    await ui.tap("tender-add");
    await until(() => expect(text("tender-screen")).toContain("₹40.00"));
    await ui.tap("lock");
    return ui;
  }

  it("the same member finds them again", async () => {
    const ui = await partPaid();
    await ui.login("Asha");
    await find("tender-screen");
    expect(queryById("tender-restore")).toBeNull();
    expect(text("tender-amount-value")).toBe("₹44.00");
    await ui.tap("tender-exact");
    await until(() => expect(rows(ui.rt, "payment")).toHaveLength(2));
    expect(rows(ui.rt, "payment").map((p) => [p.tender, p.amount_paise]).sort()).toEqual([
      ["cash", 4400],
      ["upi", 4000],
    ]);
  });

  it("another member's sign-in drops them", async () => {
    const ui = await partPaid();
    await ui.login("Meena");
    await find("counter-screen");
    await ui.tap("lock");
    await ui.login("Asha");
    await ui.tap("pay");
    await find("tender-screen");
    expect(text("tender-amount-value")).toBe("₹84.00");
  });
});

describe("M7: draft quantity changes converge across two devices", () => {
  async function twoWithQtyTwo() {
    const net = await Net.create();
    const one = await net.add({ deviceKind: "pos", deviceCode: "A07" });
    const two = await net.add({ deviceKind: "waiter", deviceCode: "B3K", billing: false });
    await net.links({ hub: true });
    await one.signIn("Asha");
    await two.signIn("Ravi");
    const { checkId } = await T.openTableCheck(one.rt.ctx, "tb-1");
    const lineId = await T.addLine(one.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 2000 });
    await net.links({ hub: true });
    await net.links({ hub: false });
    const liveQtyOn = (w: World) => T.liveLines(list(w), checkId).reduce((s, l) => s + l.qty_milli, 0);
    return { net, one, two, lineId, liveQtyOn };
  }

  it("+1 on one and -1 on the other, from 2, give 2 on both", async () => {
    const { net, one, two, lineId, liveQtyOn } = await twoWithQtyTwo();
    await T.setLineQty(one.rt.ctx, lineId, 3000);
    await T.setLineQty(two.rt.ctx, lineId, 1000); // before they meet, each shows its own change
    expect([liveQtyOn(one), liveQtyOn(two)]).toEqual([3000, 1000]);
    await net.links({ hub: true });
    expect(liveQtyOn(one)).toBe(2000);
    expect(liveQtyOn(two)).toBe(2000);
  });

  it("remove on one and +1 on the other, from 2, give 1 on both", async () => {
    const { net, one, two, lineId, liveQtyOn } = await twoWithQtyTwo();
    await T.removeDraft(one.rt.ctx, lineId);
    await T.setLineQty(two.rt.ctx, lineId, 3000);
    await net.links({ hub: true });
    expect(liveQtyOn(one)).toBe(1000);
    expect(liveQtyOn(two)).toBe(1000);
  });
});
