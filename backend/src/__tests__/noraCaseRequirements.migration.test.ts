import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLAIM_STAGES,
  CLAIM_VALUES,
  ORDER_KINDS,
  REQUIREMENT_BASES,
  REQUIREMENT_CATEGORIES,
} from "../modules/cases/cases.service";

// Static companion to src/__tests__/sql/nora-case-requirements.isolation.sql,
// which proves the behaviour against a real Postgres. This guards that the
// migration and schema.sql agree, that nothing is opened to a browser
// session, and that the value lists in TypeScript match the SQL checks.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(
  path.join(repoRoot, "backend/migrations/20261210_03_nora_case_requirements.sql"),
  "utf8",
);
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();
const TABLES = [
  "nora_case_orders",
  "nora_case_order_versions",
  "nora_case_order_clauses",
  "nora_case_requirements",
  "nora_case_requirement_terms",
  "nora_case_stage_claims",
];

/** The quoted values of one named check constraint. */
function checkValues(constraint: string): string[] {
  const sql = squash(migration);
  const start = sql.indexOf(`constraint ${constraint} `);
  expect(start, constraint).toBeGreaterThan(-1);
  const list = sql.slice(start).match(/in \(([^)]*)\)/);
  return [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe("the NORA case requirements migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261210_03_nora_case_requirements.sql')");
  });

  it("is deny-all for client roles and open to the service role", () => {
    const sql = squash(migration);
    for (const table of TABLES) {
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`revoke all on public.${table} from public, anon, authenticated`);
      expect(sql).toContain(`grant all on public.${table} to service_role`);
    }
    expect(sql).not.toMatch(/create policy /);
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const created = new Set(
      [...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g)].map((m) => m[1]),
    );
    expect(created.size).toBeGreaterThan(15);
    const sql = squash(migration);
    for (const name of created) {
      const definition = sql.slice(sql.indexOf(`create or replace function public.${name}(`));
      const header = definition.slice(0, definition.indexOf(" as $$"));
      expect(header, `${name} must set search_path`).toContain("set search_path = public");
      expect(header, `${name} must not be security definer`).not.toContain("security definer");
      expect(sql, `${name} must be revoked from client roles`).toMatch(
        new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated`),
      );
      if (header.includes("returns trigger")) continue;
      expect(sql, `${name} must be granted to service_role`).toMatch(
        new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role`),
      );
    }
  });

  it("guards every structure table against edits and deletes, and checks its entry", () => {
    const sql = squash(migration);
    for (const table of TABLES) {
      expect(sql).toContain(
        `create trigger ${table}_structure_guard before update or delete on public.${table}`,
      );
      // Clauses are written by the same function as their version and carry
      // no entry of their own.
      if (table === "nora_case_order_clauses") continue;
      expect(sql).toContain(`create trigger ${table}_entry_guard before insert on public.${table}`);
    }
    expect(sql).toContain(
      "create constraint trigger nora_case_entries_link_check after insert on public.nora_case_entries deferrable initially deferred",
    );
  });

  it("keeps the TypeScript value lists in step with the SQL checks", () => {
    // Migration 20261211_13 appends practice-area values to both lists
    // (noraCaseVocabulary.migration.test.ts); this file keeps the first ones.
    expect(checkValues("nora_case_orders_kind_check")).toEqual(ORDER_KINDS.slice(0, 7));
    expect(checkValues("nora_case_requirements_basis_check")).toEqual([...REQUIREMENT_BASES]);
    expect(checkValues("nora_case_requirements_category_check")).toEqual(REQUIREMENT_CATEGORIES.slice(0, 8));
    expect(checkValues("nora_case_stage_claims_stage_check")).toEqual([...CLAIM_STAGES]);
    expect(checkValues("nora_case_stage_claims_claim_check")).toEqual([...CLAIM_VALUES]);
  });

  it("writes no transaction control: migrate.sh wraps the file", () => {
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });
});
