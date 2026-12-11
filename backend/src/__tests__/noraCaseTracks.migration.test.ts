import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ASSISTANCE_CATEGORIES,
  ASSISTANCE_OUTCOMES,
  BARRIER_CATEGORIES,
  BARRIER_STATUSES,
  COMMUNICATION_CHANNELS,
  PERMANENCY_GOALS,
  PERMANENCY_SOURCES,
  TRACK_ENTRY_KINDS,
  VISITATION_AUTHORITIES,
  VISITATION_CHANGES,
  VISIT_CAUSES,
  VISIT_STATUSES,
} from "../modules/cases/cases.service";

// Static companion to src/__tests__/sql/nora-case-tracks.isolation.sql, which
// proves the behaviour against a real Postgres. This guards that the migration
// and schema.sql agree, that nothing is opened to a browser session, and that
// the value lists in TypeScript match the lists the kind guard checks.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261210_06_nora_case_tracks.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

/** The quoted values of the `not in (...)` list after a `-- list: <name>` marker. */
function listValues(name: string): string[] {
  const start = migration.indexOf(`-- list: ${name}\n`);
  expect(start, name).toBeGreaterThan(-1);
  const list = migration.slice(start).match(/not in \(([^)]*)\)/);
  return [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe("the NORA case tracks migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261210_06_nora_case_tracks.sql')");
  });

  it("adds no table and no policy", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create table /);
    expect(sql).not.toMatch(/create policy /);
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const created = new Set(
      [...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g)].map((m) => m[1]),
    );
    expect([...created].sort()).toEqual([
      "nora_add_case_track_entry",
      "nora_case_entries_kind_guard",
      "nora_case_track_ref_ok",
      "nora_case_track_refs_ok",
    ]);
    const sql = squash(migration);
    for (const name of created) {
      const definition = sql.slice(sql.indexOf(`create or replace function public.${name}(`));
      const header = definition.slice(0, definition.indexOf(" as $$"));
      expect(header, `${name} must set search_path`).toContain("set search_path = public");
      expect(header, `${name} must not be security definer`).not.toContain("security definer");
      expect(sql, `${name} must be revoked from client roles`).toMatch(
        new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated`),
      );
    }
  });

  it("allows every track kind on an entry", () => {
    const sql = squash(migration);
    const check = sql.slice(sql.indexOf("add constraint nora_case_entries_kind_check"));
    for (const kind of TRACK_ENTRY_KINDS) expect(check.slice(0, check.indexOf(");"))).toContain(`'${kind}'`);
  });

  it("checks the same value lists as the service", () => {
    expect(listValues("visit_status")).toEqual([...VISIT_STATUSES]);
    expect(listValues("visit_cause")).toEqual([...VISIT_CAUSES]);
    expect(listValues("visitation_change")).toEqual([...VISITATION_CHANGES]);
    expect(listValues("visitation_authority")).toEqual([...VISITATION_AUTHORITIES]);
    expect(listValues("permanency_goal")).toEqual([...PERMANENCY_GOALS]);
    expect(listValues("permanency_source")).toEqual([...PERMANENCY_SOURCES]);
    expect(listValues("barrier_category")).toEqual([...BARRIER_CATEGORIES]);
    expect(listValues("barrier_status")).toEqual([...BARRIER_STATUSES]);
    expect(listValues("assistance_category")).toEqual([...ASSISTANCE_CATEGORIES]);
    expect(listValues("assistance_outcome")).toEqual([...ASSISTANCE_OUTCOMES]);
    expect(listValues("communication_channel")).toEqual([...COMMUNICATION_CHANNELS]);
  });
});
