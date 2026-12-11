// Registry of jurisdiction packs bundled with the backend. A pack version is
// immutable once shipped: a change to law or wording is a new version
// directory, so an evaluation can always name the exact rules it used.

import type { JurisdictionPack, LoadedPack } from "./types";
import wiChips010 from "./packs/us-wi-chips/0.1.0/pack.json";
import wiChips010Manifest from "./packs/us-wi-chips/0.1.0/manifest.jdm.json";
import wiChips010Flags from "./packs/us-wi-chips/0.1.0/flags.jdm.json";
import wiEviction010 from "./packs/us-wi-eviction/0.1.0/pack.json";
import wiEviction010Manifest from "./packs/us-wi-eviction/0.1.0/manifest.jdm.json";
import wiEviction010Flags from "./packs/us-wi-eviction/0.1.0/flags.jdm.json";

const BUNDLED: LoadedPack[] = [
  {
    // Shape is checked by __tests__/packIntegrity.test.ts, not at runtime.
    pack: wiChips010 as unknown as JurisdictionPack,
    manifestDecision: wiChips010Manifest,
    flagsDecision: wiChips010Flags,
  },
  {
    // Unverified skeleton for housing eviction cases (docs/nora-case-types.md).
    pack: wiEviction010 as unknown as JurisdictionPack,
    manifestDecision: wiEviction010Manifest,
    flagsDecision: wiEviction010Flags,
  },
];

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function listPacks(): Array<{ id: string; version: string; status: string }> {
  return BUNDLED.map(({ pack }) => ({ id: pack.id, version: pack.version, status: pack.status }));
}

/** The named version, or the highest bundled version when none is given. */
export function getPack(id: string, version?: string): LoadedPack | null {
  const candidates = BUNDLED.filter(({ pack }) => pack.id === id);
  if (version) return candidates.find(({ pack }) => pack.version === version) ?? null;
  return candidates.sort((a, b) => compareVersions(b.pack.version, a.pack.version))[0] ?? null;
}

/** A pack's case type ("CHIPS", "housing_eviction") as a case-type id. */
export function packCaseType(pack: JurisdictionPack): string {
  return pack.jurisdiction.caseType.trim().toLowerCase();
}

/**
 * The pack that applies to a case's jurisdiction code ("us-wi",
 * "us-wi-pierce", or a pack id such as "us-wi-chips") and case type: the
 * pack with that id, else the highest version of the one pack for the same
 * country and state. With a case type, only packs written for that case type
 * count (docs/nora-case-types.md), so a Wisconsin eviction case never gets
 * the CHIPS pack. Null when no pack, or more than one, fits: the case then
 * has no manifest, and says so, rather than borrowing another state's or
 * another matter's rules.
 */
export function packForJurisdiction(jurisdiction: string, caseType?: string): LoadedPack | null {
  const code = jurisdiction.trim().toLowerCase();
  const fits = ({ pack }: LoadedPack) => caseType === undefined || packCaseType(pack) === caseType;
  const exact = getPack(code);
  if (exact) return fits(exact) ? exact : null;
  const [country, state] = code.split("-");
  if (!country || !state) return null;
  const ids = new Set(
    BUNDLED.filter(
      (loaded) =>
        loaded.pack.jurisdiction.country.toLowerCase() === country &&
        loaded.pack.jurisdiction.state.toLowerCase() === state &&
        fits(loaded),
    ).map(({ pack }) => pack.id),
  );
  return ids.size === 1 ? getPack([...ids][0]) : null;
}
