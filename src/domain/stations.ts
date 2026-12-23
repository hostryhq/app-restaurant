import type { Station } from "./rows";

/**
 * Station names are unique within one outlet (founder decision, UX-17): the kitchen screen picks a station by its name.
 * Compared without case and surrounding or repeated spaces. A device holds one outlet's stations, so the list is the scope.
 */
export const stationNameKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");

/** Call before saving a station: refuses a name another station of the outlet already has. */
export function assertStationNameFree(stations: readonly Pick<Station, "id" | "name">[], station: { id?: string; name: string }): void {
  const key = stationNameKey(station.name);
  if (stations.some((s) => s.id !== station.id && stationNameKey(s.name) === key)) {
    throw Object.assign(new Error("station name taken"), { code: "station_name_taken" });
  }
}

/** One chip per name; stations saved under one name before the rule are shown together. */
export function stationChoices(stations: readonly Station[]): Array<{ id: string; label: string; codes: string[] }> {
  const by = new Map<string, { id: string; label: string; codes: string[] }>();
  for (const s of stations) {
    const key = stationNameKey(s.name);
    const have = by.get(key);
    if (have) have.codes.push(s.code);
    else by.set(key, { id: s.code, label: s.name, codes: [s.code] });
  }
  return [...by.values()];
}
