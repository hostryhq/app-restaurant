import { fireEvent } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as T from "../data/trading";
import { byId, find, mountApp, queryById, text, until, type Ui } from "../test/ui";
import { Net, rows, world, type World } from "../test/world";

/**
 * The conditions of the 2026-12-23 code re-review (M1b, N1 to N3) and the defects of the second browser re-check (R2-1 to
 * R2-3).
 */

type Seating = { id: string; status: string };
type Bill = { id: string; total_paise: number; customer_gstin?: string };

const GSTIN = "32ABCDE1234F1Z5";

/** A key press where the browser would send it: to whatever holds focus. */
const press = (k: string, init: KeyboardEventInit = {}) => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...init });
  flush();
};
/** A mouse click: the browser focuses the button, and the click has a click count. */
const click = (id: string) => {
  const el = byId(id);
  el.focus();
  fireEvent.click(el, { detail: 1 });
  flush();
};
const type = (id: string, value: string) => {
  const el = byId(id) as HTMLInputElement;
  el.value = value;
  fireEvent.input(el);
  flush();
};

async function cashierWorld(shift = true): Promise<World> {
  const w = await world();
  await w.signIn("Asha");
  if (shift) await T.startShift(w.rt.ctx, 0);
  w.rt.setSession(undefined);
  return w;
}
/** Asha at the tender screen with one masala dosa on the counter (due ₹84). */
async function atTender(shift = true): Promise<Ui> {
  const ui = await mountApp({ world: await cashierWorld(shift) });
  await ui.login("Asha");
  await find("counter-screen");
  await ui.tap("item-12");
  await ui.tap("pay");
  await find("tender-screen");
  return ui;
}

async function approve(w: World, b: T.ApprovalBinding): Promise<string> {
  const ap = await w.rt.identity.approve("m-meena", "3333", b.permission, "m-asha", b);
  if (!ap.ok) throw new Error("approval");
  return ap.approvalId;
}

describe("M1b: a shift and a day close once", () => {
  it("records one shift_close when the count is submitted twice", async () => {
    const w = await world();
    await w.signIn("Meena");
    const shiftId = await T.startShift(w.rt.ctx, 0);
    const r = await Promise.allSettled([T.closeShift(w.rt.ctx, shiftId, 100), T.closeShift(w.rt.ctx, shiftId, 100)]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(rows(w.rt, "shift_close")).toHaveLength(1);
  });

  it("records one day_close when the day is closed twice", async () => {
    const w = await world();
    await w.signIn("Meena");
    const r = await Promise.allSettled([T.closeDay(w.rt.ctx), T.closeDay(w.rt.ctx)]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(rows(w.rt, "day_close")).toHaveLength(1);
  });
});

describe("N1: a repeated Enter never opens a shift", () => {
  it("opens nothing on Enter, Enter, Enter at the tender screen", async () => {
    const ui = await atTender(false);
    press("Enter");
    await find("open-shift-sheet");
    press("Enter");
    ui.clock.advance(300);
    press("Enter");
    ui.clock.advance(300);
    press("Enter");
    // A write would need a few turns: give it the chance before saying there is none.
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    expect(rows(ui.rt, "shift")).toHaveLength(0);
    expect(rows(ui.rt, "payment")).toHaveLength(0);
    expect(queryById("open-shift-sheet")).not.toBeNull();
  });

  it("takes Enter after a pause, and at once after the float was typed", async () => {
    for (const typed of [false, true]) {
      const ui = await atTender(false);
      press("Enter");
      await find("open-shift-sheet");
      if (typed) press("5");
      else ui.clock.advance(1000);
      press("Enter");
      await until(() => expect(rows(ui.rt, "payment")).toHaveLength(1));
      expect(rows(ui.rt, "shift")).toMatchObject([{ opening_float_paise: typed ? 500 : 0 }]);
      document.body.innerHTML = "";
    }
  });
});

describe("N2: Enter settles after a click on the tender screen", () => {
  it.each(["quick-amount-10000", "tender-upi"])("settles after a click on %s", async (id) => {
    const ui = await atTender();
    click(id);
    press("Enter");
    await until(() => expect(rows(ui.rt, "bill")).toHaveLength(1));
  });

  it("does not add a second part payment after a click on Add payment", async () => {
    const ui = await atTender();
    click("tender-upi");
    press("4");
    press("0");
    click("tender-add");
    press("Enter");
    await until(() => expect(rows(ui.rt, "bill")).toHaveLength(1));
    expect(rows(ui.rt, "payment").map((p) => [p.tender, p.amount_paise]).sort()).toEqual([
      ["upi", 4000],
      ["upi", 4400],
    ]);
  });

  it("leaves focus on a button that was worked from the keyboard", async () => {
    await atTender();
    const tab = byId("tender-upi");
    tab.focus();
    fireEvent.click(tab, { detail: 0 });
    flush();
    expect(document.activeElement).toBe(tab);
  });
});

describe("N3: a typed GSTIN survives a screen lock", () => {
  async function typedAndLocked() {
    const ui = await atTender();
    type("tender-gstin", GSTIN);
    await ui.tap("lock");
    return ui;
  }

  it("is on the invoice the same member settles", async () => {
    const ui = await typedAndLocked();
    await ui.login("Asha");
    await find("tender-screen");
    expect((byId("tender-gstin") as HTMLInputElement).value).toBe(GSTIN);
    await ui.tap("tender-exact");
    await until(() => expect(rows(ui.rt, "bill")).toHaveLength(1));
    expect(rows<Bill>(ui.rt, "bill")[0]?.customer_gstin).toBe(GSTIN);
  });

  it("is dropped for another member", async () => {
    const ui = await typedAndLocked();
    await ui.login("Meena");
    await find("counter-screen");
    await ui.tap("pay");
    await find("tender-screen");
    expect((byId("tender-gstin") as HTMLInputElement).value).toBe("");
  });
});

describe("R2-2: the exceptions list shows the approved amount", () => {
  /** 30% approved on three dosas (₹72), then removed, the lines replaced and the bill settled smaller. */
  async function replaced(w: World) {
    await w.signIn("Asha");
    const checkId = await T.newCounterCheck(w.rt.ctx);
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 3000 });
    const approvalId = await approve(w, T.discountBinding(checkId, "percent", 3000, "rc-disc-regular"));
    await T.applyDiscount(w.rt.ctx, { checkId, kind: "percent", value: 3000, reasonCodeId: "rc-disc-regular", approvalId });
    await T.removeDiscount(w.rt.ctx, checkId);
    await T.removeDraft(w.rt.ctx, rows<{ id: string }>(w.rt, "order_line")[0]!.id);
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    await T.settle(w.rt.ctx, checkId, { payments: [] });
  }
  async function exceptions(w: World) {
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Meena");
    await ui.tap("mode-owner");
    await ui.tap("owner-exceptions");
    await find("exceptions-screen");
  }

  it("keeps ₹72.00 whatever the bill became", async () => {
    const w = await world();
    await replaced(w);
    await exceptions(w);
    await until(() => expect(text("exceptions-screen")).toContain("gave 30% (-₹72.00)"));
  });

  it("shows the percent alone on a device that did not take the approval", async () => {
    const net = await Net.create();
    const one = await net.add({ deviceKind: "pos", deviceCode: "A07" });
    const two = await net.add({ deviceKind: "pos", deviceCode: "B3K", openDay: false });
    await net.links({ hub: true });
    await replaced(one);
    await net.sync();
    await exceptions(two);
    await until(() => expect(text("exceptions-screen")).toContain("gave 30% on"));
    expect(text("exceptions-screen")).not.toContain("-₹");
  });
});

describe("R2-3: a fully paid table is free (RM-F2, RM-O15)", () => {
  async function table() {
    const w = await world();
    await w.signIn("Asha");
    await T.startShift(w.rt.ctx, 0);
    const { seatingId, checkId } = await T.openTableCheck(w.rt.ctx, "tb-1");
    await T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
    const status = () => rows<Seating>(w.rt, "seating").find((s) => s.id === seatingId)?.status;
    return { w, seatingId, checkId, status };
  }

  it("closes the seating when a split payment settles the bill in full", async () => {
    const { w, checkId, status } = await table();
    await T.settle(w.rt.ctx, checkId, { payments: [{ tender: "upi", amount_paise: 4000 }, { tender: "cash", amount_paise: 4400 }] });
    expect(status()).toBe("closed");
    w.rt.setSession(undefined);
    const ui = await mountApp({ world: w });
    await ui.login("Asha");
    await ui.tap("mode-tables");
    await until(() => expect(byId("table-T1").textContent).toContain("Free"));
  });

  it("stays billed until the last payment on an issued bill", async () => {
    const { w, checkId, status } = await table();
    const { billId } = await T.settle(w.rt.ctx, checkId, { payments: [] });
    expect(status()).toBe("billed");
    await T.recordPayment(w.rt.ctx, billId, [{ tender: "upi", amount_paise: 4000 }]);
    expect(status()).toBe("billed");
    await T.recordPayment(w.rt.ctx, billId, [{ tender: "upi", amount_paise: 4400 }]);
    expect(status()).toBe("closed");
  });

  it("stays occupied while another bill on the table is unpaid", async () => {
    const { w, seatingId, checkId, status } = await table();
    const second = await T.newBill(w.rt.ctx, seatingId);
    await T.addLine(w.rt.ctx, second, { itemId: "it-dosa", qtyMilli: 1000 });
    const first = await T.settle(w.rt.ctx, checkId, { payments: [{ tender: "upi", amount_paise: 8400 }] });
    expect(first.totalPaise).toBe(8400);
    expect(status()).toBe("open");
    await T.settle(w.rt.ctx, second, { payments: [] });
    expect(status()).toBe("billed");
  });
});

describe("R2-1: Pay mounted narrow and then widened", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("shows the bill lines and totals", async () => {
    let wide = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query.includes("min-width") ? wide : false;
      },
      addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
    }));
    await atTender();
    const details = byId("tender-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    wide = true;
    listeners.forEach((fn) => fn());
    flush();
    expect(details.open).toBe(true);
  });
});
