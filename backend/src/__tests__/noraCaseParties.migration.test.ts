import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CASE_TYPES, PARTY_ROLES, PRACTICE_AREAS, SUGGESTED_PARTY_ROLES, practiceAreaOf } from "../modules/cases/cases.service";

// Static companion to src/__tests__/sql/nora-case-parties.upgrade.sql and
// nora-case-parties.isolation.sql, which prove the behaviour against a real
// Postgres. This guards that the migration and schema.sql agree, that the
// id lists match the backend, and that nothing is opened to a browser.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261211_12_nora_case_parties.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

function listAfter(marker: string, column: string): string[] {
  const start = migration.indexOf(marker);
  expect(start, marker).toBeGreaterThan(-1);
  const list = migration.slice(start).match(new RegExp(`${column} in \\(([^)]*)\\)`));
  return [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe("the NORA case parties migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_12_nora_case_parties.sql')");
  });

  it("checks the same case types as the backend", () => {
    expect(listAfter("-- list: case_type", "case_type")).toEqual([...CASE_TYPES]);
  });

  it("checks the same party roles as the backend, on sides and on parties", () => {
    expect(listAfter("-- list: party_role", "party_role")).toEqual([...PARTY_ROLES]);
    const tableRoles = migration.slice(migration.indexOf("create table if not exists public.nora_case_parties"));
    const values = [...(tableRoles.match(/party_role in \(([^)]*)\)/)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(values).toEqual([...PARTY_ROLES]);
  });

  it("does not change nora_create_case, so older callers keep working", () => {
    expect(squash(migration)).not.toMatch(/create or replace function public\.nora_create_case/);
  });

  it("keeps the new table and functions closed to client roles", () => {
    const sql = squash(migration);
    expect(sql).toContain("alter table public.nora_case_parties enable row level security");
    expect(sql).toContain("revoke all on public.nora_case_parties from public, anon, authenticated");
    expect(sql).not.toMatch(/create policy /);
    expect(sql).not.toMatch(/grant [^;]* to (public|anon|authenticated)/);
    for (const fn of ["nora_case_side_writable", "nora_add_case_party", "nora_remove_case_party", "nora_set_case_side_role"]) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`));
    }
    for (const fn of sql.matchAll(/create or replace function public\.(nora_[a-z_]+)\([^$]*?as \$\$/g)) {
      expect(fn[0], fn[1]).toContain("set search_path = public");
    }
  });
});

describe("practice areas and suggested roles", () => {
  it("puts every case type in a practice area that suggests at least two roles", () => {
    for (const type of CASE_TYPES) {
      const area = practiceAreaOf(type);
      expect(PRACTICE_AREAS).toContain(area);
      expect(SUGGESTED_PARTY_ROLES[area].length).toBeGreaterThanOrEqual(2);
      for (const role of SUGGESTED_PARTY_ROLES[area]) expect(PARTY_ROLES).toContain(role);
    }
  });

  it("covers every practice area NORA One serves", () => {
    const covered = new Set(CASE_TYPES.map(practiceAreaOf));
    expect([...covered].sort()).toEqual([...PRACTICE_AREAS].sort());
  });
});
