import { featureOn, tradingStanding, type TradingStanding } from "../domain/entitlements";
import { createContext, createMemo, createSignal, onCleanup, useContext, type Accessor } from "solid-js";
import { can as coreCan, type LateTicket, type PaymentInput, type Session } from "@hostry/client-core";
import { toasts, type Translator } from "@hostry/ui-kit";
import type { QueueJob } from "../devices/print-hub";
import type { Snapshot } from "../data/app-data";
import type { SyncView } from "../data/ports";
import { PermissionError, TradingError } from "../data/trading/ctx";
import { ensureDayOpen } from "../data/trading/orders";
import type { Runtime } from "../runtime";

export type Mode = "tables" | "counter" | "kitchen" | "owner";

/** Screens, by id from docs/design/restaurant-app-flows.md. Sheets and dialogs are local to their screen. */
export type View =
  | { id: "floor" }
  | { id: "order"; tableId?: string; checkId?: string }
  | { id: "review"; checkId: string }
  | { id: "tender"; checkId: string; exact?: boolean }
  | { id: "held" }
  | { id: "bills"; billId?: string }
  | { id: "credit"; billId: string }
  | { id: "print" }
  | { id: "shiftclose" }
  | { id: "dayclose" }
  | { id: "sync" }
  | { id: "exceptions" }
  | { id: "late" }
  | { id: "kds" }
  | { id: "owner" }
  | { id: "reports" }
  | { id: "settings" }
  | { id: "menu" }
  | { id: "setup" };

/**
 * What an approval is asked for. `intent`, `target` (`<entity>:<row id>` of the row the op inserts or sets), `reason` (a
 * reason code id) and `values` (what the op will record for the intent's `proof.binds`) are recorded on the approval and
 * bound into its action hash: the op that cites it must record exactly these (ADR-0014 A3.3).
 */
export type ProofRequest = { permission: string; title: string; summary?: string; intent?: string; target?: string; reason?: string; values?: Record<string, unknown> };
/** A tender row not yet settled, and the rows of one check as the tender screen last held them. */
export type TenderRow = PaymentInput & { key: number };
export type TenderDraft = { checkId: string; pays: TenderRow[]; shares: number; paidShares: number[]; gstin: string };

export type ProofResult = { ok: true; approvalId?: string } | { ok: false };

export type App = {
  rt: Runtime;
  t: Translator["t"];
  snap: Accessor<Snapshot>;
  nowMs: Accessor<number>;
  session: Accessor<Session | undefined>;
  sync: Accessor<SyncView>;
  jobs: Accessor<QueueJob[]>;
  late: Accessor<readonly LateTicket[]>;
  mode: Accessor<Mode>;
  setMode(m: Mode): void;
  view: Accessor<View>;
  go(v: View): void;
  back(): void;
  /** The order open on the counter: it stays when the cashier visits Pay, Bills or Shift and comes back. */
  counterCheck: Accessor<string | undefined>;
  setCounterCheck(id: string | undefined): void;
  /** Unsettled tender rows, kept across a screen lock until they settle, the screen is left or another member signs in (UX-35). */
  tenderDraft(checkId: string): TenderDraft | undefined;
  keepTender(draft: TenderDraft): void;
  can(permission: string): boolean;
  /** Optional feature offered by the entitlement snapshot (no snapshot: none). Core billing is never asked. */
  feature(key: string): boolean;
  /** Whether new trading may start: false only for a suspended or closed organisation with no day in progress (ADR-0014 A1.2). */
  tradingStanding: Accessor<TradingStanding>;
  nameOf(memberId: string): string;
  /** Whether the signed-in member's role and this device may use a mode. */
  modeAllowed(m: Mode, session?: Session): boolean;
  /** Runs a trading action; a refusal becomes a message, never a crash. Returns true when it succeeded. */
  run<T>(fn: () => Promise<T>, then?: (r: T) => void): Promise<boolean>;
  /** Ask for a manager's approval, or the member's own PIN, before a sensitive action (RS08). */
  proof: Accessor<ProofRequest | undefined>;
  askProof(r: ProofRequest): Promise<ProofResult>;
  resolveProof(r: ProofResult): void;
  signIn(r: { memberId: string; pin: string }): Promise<{ ok: true } | { ok: false; reason: string; waitSeconds?: number }>;
  lock(): void;
  touch(): void;
};

const AppContext = createContext<App>();

export const AppProvider = AppContext;

export function useApp(): App {
  const a = useContext(AppContext);
  if (!a) throw new Error("App context missing");
  return a;
}

/** Message key for an error from a trading action. */
export function errorKey(e: unknown): string {
  if (e instanceof PermissionError) return "error.permission";
  if (e instanceof TradingError) return `error.${e.code}`;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string") return `error.${code}`;
  return "error.generic";
}

export const IDLE_SECONDS: Record<Runtime["deviceKind"], number> = { pos: 300, waiter: 120, personal: 120, kds: 0 };

export function createApp(rt: Runtime, t: Translator["t"], initial?: { session?: Session }): App {
  const [snap, setSnap] = createSignal<Snapshot>(rt.data.snapshot(), { equals: false });
  const [nowMs, setNow] = createSignal(rt.now());
  const [session, setSession] = createSignal<Session | undefined>(initial?.session ?? rt.session());
  const [sync, setSync] = createSignal<SyncView>(rt.sync.status(), { equals: false });
  const [jobs, setJobs] = createSignal<QueueJob[]>(rt.fakes.hub.jobs(), { equals: false });
  const [late, setLate] = createSignal<readonly LateTicket[]>(rt.fakes.hub.lateTickets(), { equals: false });
  const initialMode: Mode = rt.deviceKind === "kds" ? "kitchen" : rt.deviceKind === "waiter" || rt.deviceKind === "personal" ? "tables" : "counter";
  const [mode, setModeSig] = createSignal<Mode>(initialMode);
  const [stack, setStack] = createSignal<View[]>([defaultView(initialMode)]);
  const [proof, setProof] = createSignal<ProofRequest | undefined>(undefined);
  const [counterCheck, setCounterCheck] = createSignal<string | undefined>(undefined);
  let proofResolve: ((r: ProofResult) => void) | undefined;
  let tender: TenderDraft | undefined;
  let lastActive = rt.now();
  let lastMember = initial?.session?.memberId ?? rt.session()?.memberId;

  const offData = rt.data.subscribe(() => {
    setSnap(rt.data.snapshot());
    setNow(rt.now());
  });
  const [ent, setEnt] = createSignal(rt.entitlements(), { equals: false });
  const offEnt = rt.onEntitlements(() => setEnt(rt.entitlements()));
  const offSync = rt.sync.onStatus((s) => setSync(s));
  const offPrint = rt.fakes.hub.subscribe(() => {
    setJobs(rt.fakes.hub.jobs());
    setLate(rt.fakes.hub.lateTickets());
  });
  const tick = setInterval(() => {
    setNow(rt.now());
    const limit = IDLE_SECONDS[rt.deviceKind];
    if (limit > 0 && rt.session() && rt.now() - lastActive > limit * 1000) app.lock();
  }, 5_000);
  onCleanup(() => {
    offData();
    offSync();
    offEnt();
    offPrint();
    clearInterval(tick);
  });

  const holds = createMemo(() => session());
  const standing = createMemo(() =>
    tradingStanding(
      ent(),
      snap().list<{ business_date: string; status: string }>("business_day").filter((d) => d.status === "open").map((d) => d.business_date),
      nowMs(),
    ),
  );
  const allowed = (p: string, s: Session | undefined) => coreCan(s, p, rt.ctx.outletId, new Date(rt.now()));
  const app: App = {
    rt,
    t,
    snap,
    nowMs,
    session,
    sync,
    jobs,
    late,
    mode,
    counterCheck,
    setCounterCheck: (id) => void setCounterCheck(id),
    tenderDraft: (checkId) => (tender?.checkId === checkId ? tender : undefined),
    keepTender: (draft) => void (tender = draft),
    setMode(m) {
      tender = undefined;
      setModeSig(m);
      setStack([defaultView(m)]);
    },
    view: () => stack()[stack().length - 1]!,
    go(v) {
      setStack((s) => [...s, v]);
    },
    back() {
      if (app.view().id === "tender") tender = undefined;
      setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
    },
    can: (p) => allowed(p, holds()),
    feature: (key) => featureOn(ent(), key),
    tradingStanding: standing,
    nameOf: (id) => rt.names.get(id) ?? id,
    modeAllowed(m, s = holds()) {
      if (m === "kitchen") return allowed("kds.view", s);
      if (m === "owner") return allowed("report.view", s) || allowed("*", s);
      return allowed("order.create", s) && (m === "counter" ? rt.deviceKind === "pos" : rt.deviceKind !== "kds");
    },
    async run(fn, then) {
      try {
        const r = await fn();
        then?.(r);
        return true;
      } catch (e) {
        toasts.show(t(errorKey(e)));
        return false;
      }
    },
    proof,
    askProof(r) {
      return new Promise<ProofResult>((resolve) => {
        proofResolve = resolve;
        setProof(r);
      });
    },
    resolveProof(r) {
      setProof(undefined);
      proofResolve?.(r);
      proofResolve = undefined;
    },
    async signIn({ memberId, pin }) {
      const r = await rt.identity.signIn(memberId, pin);
      if (!r.ok) return { ok: false, reason: r.reason, ...(r.waitSeconds !== undefined ? { waitSeconds: r.waitSeconds } : {}) };
      rt.setSession(r.session);
      // A different member never gets the previous one's screen (UX-35); read the stack before the screens mount again.
      const next = lastMember !== undefined && lastMember !== memberId;
      lastMember = memberId;
      const before = stack();
      setSession(r.session);
      if (next) {
        tender = undefined;
        land(before, r.session);
      }
      lastActive = rt.now();
      // A counter device opens the business day when someone who may opens the app (day.open is pos-only).
      if (rt.deviceKind === "pos") await app.run(() => ensureDayOpen(rt.ctx));
      return { ok: true };
    },
    lock() {
      // An approval being asked for belongs to the person who is leaving.
      if (proofResolve) app.resolveProof({ ok: false });
      rt.setSession(undefined);
      setSession(undefined);
    },
    touch() {
      lastActive = rt.now();
    },
  };
  /** The order under the previous member's screens if the new role may use it, else the role's home. */
  // The new session is passed in: the signal does not show it until the next flush.
  function land(before: View[], s: Session): void {
    let order = [...before].reverse().find((v): v is Extract<View, { id: "order" }> => v.id === "order");
    const top = before[before.length - 1];
    if (!order && (top?.id === "tender" || top?.id === "review")) {
      const check = rt.data.snapshot().get<{ id: string; seating_id?: string }>("check", top.checkId);
      const seating = check?.seating_id ? rt.data.snapshot().get<{ id: string; table_id: string }>("seating", check.seating_id) : undefined;
      order = { id: "order", checkId: top.checkId, ...(seating ? { tableId: seating.table_id } : {}) };
    }
    const orderMode: Mode | undefined = !order ? undefined : order.tableId === undefined ? "counter" : "tables";
    if (order && orderMode && (app.modeAllowed(orderMode, s) || (orderMode === "tables" && app.modeAllowed("counter", s)))) {
      setModeSig(orderMode);
      setStack(order.tableId === undefined ? [{ id: "order" }] : [defaultView("tables"), order]);
      return;
    }
    const home = ([initialMode, "tables", "counter", "kitchen", "owner"] as Mode[]).find((m) => app.modeAllowed(m, s)) ?? initialMode;
    app.setMode(home);
  }
  return app;
}

export function defaultView(m: Mode): View {
  return m === "tables" ? { id: "floor" } : m === "counter" ? { id: "order" } : m === "kitchen" ? { id: "kds" } : { id: "owner" };
}
