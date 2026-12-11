import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The rules that keep the sides of a case apart live in SQL, so no unit test
// can exercise them: src/__tests__/sql/nora-cases.isolation.sql does, against
// a real Postgres. What CAN be guarded without a database is that the
// migration and schema.sql (the fresh-install shape) still carry the same
// objects with the same privileges, so an upgraded deployment and a fresh
// install end at the same place.
//
// Scope, stated plainly: this asserts the statements are present and agree,
// not that Postgres executes them correctly.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(
  path.join(repoRoot, "backend/migrations/20261209_01_nora_cases.sql"),
  "utf8",
);
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");

const TABLES = [
  "nora_cases",
  "nora_case_sides",
  "nora_case_members",
  "nora_case_invitations",
  "nora_case_entries",
  "nora_case_entry_responses",
];

const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA cases migration", () => {
  it("is carried verbatim by schema.sql", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
  });

  it.each(TABLES)("%s is deny-all for client roles and open to the service role", (table) => {
    const sql = squash(migration);
    expect(sql).toContain(`alter table public.${table} enable row level security`);
    expect(sql).toContain(`revoke all on public.${table} from public, anon, authenticated`);
    expect(sql).toContain(`grant all on public.${table} to service_role`);
    // No policy opens a table to a browser session: every read goes through
    // the backend, which goes through the reader-scoped functions.
    expect(sql).not.toMatch(new RegExp(`create policy [^;]* on public\\.${table}`));
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const created = [
      ...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g),
    ].map((m) => m[1]);
    expect(created.length).toBeGreaterThanOrEqual(15);
    const sql = squash(migration);
    for (const name of new Set(created)) {
      const definition = sql.slice(sql.indexOf(`create or replace function public.${name}(`));
      const header = definition.slice(0, definition.indexOf(" as $$"));
      expect(header, `${name} must set search_path`).toContain("set search_path = public");
      // Trigger functions are not callable through the API at all; the
      // security-definer one is revoked explicitly below.
      if (header.includes("returns trigger")) continue;
      expect(sql, `${name} must be revoked from client roles`).toMatch(
        new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated`),
      );
      expect(sql, `${name} must be granted to service_role`).toMatch(
        new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role`),
      );
    }
    expect(sql).toContain(
      "revoke all on function public.nora_case_members_guard_identity() from public, anon, authenticated",
    );
  });

  it("keeps a guard trigger on every table that holds the record or membership", () => {
    const sql = squash(migration);
    for (const [trigger, table] of [
      ["nora_case_members_role_guard", "nora_case_members"],
      ["nora_case_members_identity_guard", "nora_case_members"],
      ["nora_case_invitations_role_guard", "nora_case_invitations"],
      ["nora_case_entries_guard", "nora_case_entries"],
      ["nora_case_entry_responses_guard", "nora_case_entry_responses"],
    ]) {
      expect(sql).toMatch(new RegExp(`create trigger ${trigger} before [a-z ,]+ on public\\.${table} `));
    }
    // One side per person per case, for the life of the case.
    expect(sql).toContain("constraint nora_case_members_one_side_per_user unique (case_id, user_id)");
  });

  it("writes no transaction control: migrate.sh wraps the file", () => {
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });
});
