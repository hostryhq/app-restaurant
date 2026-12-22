import { createMemo, For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { ChecklistPanel, formatBasisPoints, formatMoney, LockedRow, SettingsList, type ChecklistItem } from "@hostry/ui-kit";
import { settingsFrom } from "../../data/context";
import { BILL_PRINTER } from "../../data/trading/bill-printer";
import type { Station } from "../../domain/rows";
import { stationChoices } from "../../domain/stations";
import { IDLE_SECONDS, useApp } from "../app-state";
import { ScreenHeader } from "../common";

/**
 * RS27: settings, read only on this device. Every row of the design is listed, open ones included, because none has an editor
 * here yet; each value shows its unit (UX-23). `strong_only` items open only on the owner's device online (RM-A5, AC 176).
 */
export function Settings(): JSX.Element {
  const app = useApp();
  const s = createMemo(() => settingsFrom((e) => app.snap().list(e)));
  const percent = (bp: number) => `${formatBasisPoints(bp)}%`;
  const onOff = (on: boolean) => app.t(on ? "common.on" : "common.off");
  const fssai = () => (app.snap().list("outlet_tax_profile")[0]?.fssai_number as string | undefined) ?? "";
  const stations = () => stationChoices(app.snap().list<Station>("station")).map((c) => c.label).join(", ");
  const idle = () => IDLE_SECONDS[app.rt.deviceKind];
  const rows = (): Array<{ id: string; value: string; reason: "locked" | "online" | "staff" }> => [
    { id: "printers", value: app.t(app.rt.fakes.hub.has(BILL_PRINTER) ? "settings.printer.set" : "settings.notset"), reason: "online" },
    { id: "stations", value: stations() || app.t("settings.notset"), reason: "online" },
    { id: "service_charge", value: s().service_charge_bp ? percent(s().service_charge_bp) : app.t("common.off"), reason: "locked" },
    { id: "round_off", value: onOff(s().round_off), reason: "locked" },
    { id: "idle_lock", value: idle() ? app.t("settings.minutes", { n: idle() / 60 }) : app.t("common.off"), reason: "online" },
    // No field on this device holds the choice yet, so no value is claimed.
    { id: "fallback", value: app.t("settings.online.value"), reason: "online" },
    { id: "packing", value: s().packing_charge_paise ? formatMoney(s().packing_charge_paise) : app.t("common.off"), reason: "locked" },
    { id: "discount_limit", value: percent(s().discount_limit_bp), reason: "locked" },
    { id: "number_at", value: app.t(`settings.number_at.${s().number_at}`), reason: "locked" },
    { id: "tax", value: app.t(`settings.tax.${s().price_mode}`), reason: "locked" },
    { id: "fssai", value: fssai() || app.t("settings.fssai.missing"), reason: "locked" },
    { id: "staff", value: app.t("settings.staff.value"), reason: "staff" },
    { id: "plan", value: app.t("settings.online.value"), reason: "online" },
    { id: "access", value: app.t("settings.online.value"), reason: "online" },
  ];
  return (
    <section data-testid="settings-screen">
      <ScreenHeader title={app.t("settings.title")} />
      <SettingsList label={app.t("settings.title")}>
        <For each={rows()}>{(r) => <LockedRow id={r.id} label={app.t(`settings.${r.id}`)} value={r.value} reason={app.t(`settings.${r.reason}.reason`)} />}</For>
      </SettingsList>
    </section>
  );
}

/** RS28: ready-to-trade check, computed from what this device holds. Setup itself is online (members, printers, menu loading). */
export function Setup(): JSX.Element {
  const app = useApp();
  const items = createMemo<ChecklistItem[]>(() => {
    const snap = app.snap();
    const check = (id: string, ok: boolean, warn = false): ChecklistItem => ({ id, label: app.t(`setup.${id}`), status: ok ? "done" : warn ? "warning" : "blocking" });
    return [
      check("menu", snap.list("item").length > 0),
      check("tables", snap.list("dining_table").length > 0, true),
      check("rules", snap.list("tax_rule_set").length > 0),
      check("stations", snap.list("station").length > 0),
      check("printer", app.rt.fakes.hub.has("prn-bill")),
      check("business_day", snap.list("business_day").some((d) => d.status === "open")),
    ];
  });
  return (
    <section data-testid="setup-screen">
      <ScreenHeader title={app.t("setup.title")} />
      <ChecklistPanel label={app.t("setup.title")} items={items()} />
    </section>
  );
}
