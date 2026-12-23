import { describe, expect, it } from "vitest";
import * as T from "../data/trading";
import { floorView } from "../domain/table-state";
import type { Check, DiningTable, Kot, KotLine, OrderLine, OrderLineCancel, Seating, SeatingMerge, SeatingMove } from "../domain/rows";
import { byId, mountApp, until } from "../test/ui";
import { Net, rows, world, type World } from "../test/world";

/** Code review 2026-12-23, final check: F1 and F2. A table's occupancy comes from its checks (RM-F2, RM-O15). */

const tile = (w: World, id = "tb-1") =>
  floorView({
    seatings: rows<Seating>(w.rt, "seating"),
    checks: rows<Check>(w.rt, "check").filter((c) => !rows<{ check_id: string }>(w.rt, "check_cancel").some((x) => x.check_id === c.id)),
    merges: rows<SeatingMerge>(w.rt, "seating_merge"),
    lines: rows<OrderLine>(w.rt, "order_line"),
    cancels: rows<OrderLineCancel>(w.rt, "order_line_cancel"),
    bills: rows<{ id: string; total_paise: number }>(w.rt, "bill"),
    payments: rows<{ bill_id: string; amount_paise: number }>(w.rt, "payment"),
    creditNotes: rows<{ bill_id: string; total_paise: number }>(w.rt, "credit_note"),
    tables: rows<DiningTable>(w.rt, "dining_table"),
    presents: [],
    requests: [],
    kots: rows<Kot>(w.rt, "kot"),
    kotLines: rows<KotLine>(w.rt, "kot_line"),
    moves: rows<SeatingMove>(w.rt, "seating_move"),
    nowMs: w.clock.now(),
  }).find((v) => v.table.id === id)!;

const dosa = (w: World, checkId: string) => T.addLine(w.rt.ctx, checkId, { itemId: "it-dosa", qtyMilli: 1000 });
const upi = { payments: [{ tender: "upi" as const, amount_paise: 8400 }] };

async function table(w: World) {
  await w.signIn("Asha");
  const t = await T.openTableCheck(w.rt.ctx, "tb-1");
  await dosa(w, t.checkId);
  return t;
}
/** Tapping T1 on the floor opens the check that is still due. */
async function reachable(w: World) {
  w.rt.setSession(undefined);
  const ui = await mountApp({ world: w });
  await ui.login("Asha");
  await ui.tap("mode-tables");
  await until(() => expect(byId("table-T1").textContent).toContain("Seated"));
  await ui.tap("table-T1");
  await until(() => expect(document.body.textContent).toContain("Masala Dosa"));
}

describe("F1: an open bill with lines keeps its table, whatever order the ops arrive in", () => {
  it("Bill 2 added and sent on a second device offline, Bill 1 paid on the first, then sync", async () => {
    const net = await Net.create();
    const a = await net.add();
    const b = await net.add({ deviceKind: "waiter", deviceCode: "B3K", billing: false });
    const { seatingId, checkId } = await table(a);
    await net.links({ hub: true });
    await b.signIn("Ravi");
    await net.links({ hub: false });
    const second = await T.newBill(b.rt.ctx, seatingId);
    await dosa(b, second);
    await T.sendKot(b.rt.ctx, second);
    await T.settle(a.rt.ctx, checkId, upi);
    await net.settle();
    for (const w of [a, b]) {
      expect(tile(w).state).toBe("occupied");
      expect(tile(w).checks.map((c) => c.id)).toEqual([second]);
    }
  });

  it("an item added to an empty Bill 2 after Bill 1 was paid", async () => {
    const w = await world();
    const { seatingId, checkId } = await table(w);
    const second = await T.newBill(w.rt.ctx, seatingId);
    await T.settle(w.rt.ctx, checkId, upi);
    expect(tile(w).state).toBe("free");
    await dosa(w, second);
    await T.sendKot(w.rt.ctx, second);
    expect(tile(w).state).toBe("occupied");
    expect((await T.openTableCheck(w.rt.ctx, "tb-1")).checkId).toBe(second);
    await reachable(w);
  });

  it("a late bill stays reachable when the table was already taken again", async () => {
    const w = await world();
    const { seatingId, checkId } = await table(w);
    const second = await T.newBill(w.rt.ctx, seatingId);
    await T.settle(w.rt.ctx, checkId, upi);
    const next = await T.openTableCheck(w.rt.ctx, "tb-1");
    expect(next.seatingId).not.toBe(seatingId);
    await dosa(w, next.checkId);
    await dosa(w, second);
    expect(tile(w).state).toBe("attention");
    expect(tile(w).checks.map((c) => c.id).sort()).toEqual([second, next.checkId].sort());
  });

  it("a table merged twice stays occupied while the first table's bill is unpaid", async () => {
    const w = await world();
    const a = await table(w);
    const b = await T.openTableCheck(w.rt.ctx, "tb-2");
    const c = await T.openTableCheck(w.rt.ctx, "tb-5");
    await dosa(w, b.checkId);
    await dosa(w, c.checkId);
    await T.mergeTables(w.rt.ctx, b.seatingId, a.seatingId);
    await T.mergeTables(w.rt.ctx, c.seatingId, b.seatingId);
    await T.settle(w.rt.ctx, b.checkId, upi);
    await T.settle(w.rt.ctx, c.checkId, upi);
    expect(tile(w, "tb-5").state).toBe("occupied");
    expect(tile(w, "tb-5").checks.map((x) => x.id)).toEqual([a.checkId]);
    await T.settle(w.rt.ctx, a.checkId, upi);
    expect(tile(w, "tb-5").state).toBe("free");
  });
});

describe("F2: a fully paid table is free without a seating close", () => {
  it("a single bill paid by split tender", async () => {
    const w = await world();
    const { checkId } = await table(w);
    await T.settle(w.rt.ctx, checkId, { payments: [{ tender: "upi", amount_paise: 4000 }, { tender: "upi", amount_paise: 4400 }] });
    expect(tile(w).state).toBe("free");
  });

  it("the paying member lacks order.edit", async () => {
    const w = await world();
    const { seatingId, checkId } = await table(w);
    const { billId } = await T.settle(w.rt.ctx, checkId, { payments: [] });
    expect(tile(w).state).toBe("billed");
    const s = w.rt.ctx.session()!;
    w.rt.setSession({ ...s, grants: s.grants.map((g) => ({ ...g, perms: g.perms.filter((p) => p !== "order.edit") })) });
    await T.recordPayment(w.rt.ctx, billId, upi.payments);
    expect(rows<{ id: string; status: string }>(w.rt, "seating").find((x) => x.id === seatingId)?.status).toBe("billed");
    expect(tile(w).state).toBe("free");
    await w.signIn("Asha");
    expect((await T.openTableCheck(w.rt.ctx, "tb-1")).seatingId).not.toBe(seatingId);
  });

  it("an unpaid re-bill holds the table until its replacement is paid", async () => {
    const w = await world();
    const { checkId } = await table(w);
    const { billId } = await T.settle(w.rt.ctx, checkId, { payments: [] });
    await w.signIn("Meena");
    const { bills } = await T.rebillBill(w.rt.ctx, { billId, gstin: "32ABCDE1234F1Z5", reasonCodeId: "rc-1" });
    expect(tile(w).state).toBe("billed");
    const replacement = rows<{ id: string; number: string; total_paise: number }>(w.rt, "bill").find((x) => x.number === bills[0])!;
    await T.recordPayment(w.rt.ctx, replacement.id, [{ tender: "upi", amount_paise: replacement.total_paise }]);
    expect(tile(w).state).toBe("free");
  });
});
