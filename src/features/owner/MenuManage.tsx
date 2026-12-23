import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { itemOutletId } from "@hostry/client-core";
import { formatMoney, Input, StatusBadge, Toggle } from "@hostry/ui-kit";
import { menuFrom } from "../../data/context";
import type { Item } from "../../domain/rows";
import { setAvailability } from "../../data/trading";
import { useApp } from "../app-state";
import { ScreenHeader } from "../common";

/** RS29: mark an item sold out or available (menu.availability.set). Search first, then one tap per item. Prices change online. */
export function MenuManage(): JSX.Element {
  const app = useApp();
  const [q, setQ] = createSignal("");
  const items = createMemo(() => {
    const snap = app.snap();
    const text = q().trim().toLowerCase();
    return snap
      .list<Item>("item")
      .filter((i) => !text || i.name_en.toLowerCase().includes(text) || (i.code ?? "") === text)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((i) => ({ item: i, available: snap.get<{ available?: boolean }>("item_outlet", itemOutletId(app.rt.pack.outletId, i.id))?.available !== false }));
  });
  const menu = createMemo(() => menuFrom((e) => app.snap().list(e)));
  // "₹80", or each size with its price.
  const price = (itemId: string): string => {
    const m = menu();
    const one = (variantId?: string) => {
      try {
        return formatMoney(m.unitPrice(itemId, variantId));
      } catch {
        return app.t("menu.noprice");
      }
    };
    const variants = m.variantsOf(itemId);
    return variants.length ? variants.map((v) => `${v.name} ${one(v.id)}`).join(" / ") : one();
  };
  return (
    <section data-testid="menu-screen">
      <ScreenHeader title={app.t("menu.title")} />
      <Input label={app.t("order.search")} value={q()} data-testid="menu-search" onInput={(e) => setQ(e.currentTarget.value)} />
      <ul class="app-list">
        <For each={items()}>
          {(r) => (
            <li class={`app-menu-row${r.available ? "" : " app-menu-row--soldout"}`} data-testid={`menu-item-${r.item.id}`}>
              <span class="app-menu-row__name">
                {r.item.name_en}
                <span class="hy-num">{price(r.item.id)}</span>
                <Show when={!r.available}>
                  <StatusBadge kind="warning" label={app.t("order.soldout")} />
                </Show>
              </span>
              <Toggle
                label={app.t("order.soldout")}
                subject={r.item.name_en}
                checked={!r.available}
                disabled={!app.can("menu.availability.set")}
                data-testid={`soldout-${r.item.id}`}
                onChange={(soldOut) => void app.run(() => setAvailability(app.rt.ctx, r.item.id, !soldOut))}
              />
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}
