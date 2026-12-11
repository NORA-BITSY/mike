import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CASE_TYPES } from "../modules/cases/cases.service";

// Static companion to src/__tests__/sql/nora-case-types.upgrade.sql, which
// proves against a real Postgres that existing cases become CHIPS cases and
// read as before. This guards that the migration and schema.sql agree, that
// nothing is opened to a browser session, and that the case-type list matches.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261211_04_nora_case_types.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA case types migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_04_nora_case_types.sql')");
  });

  it("gives every existing and every unnamed case the chips type", () => {
    expect(squash(migration)).toContain("add column if not exists case_type text not null default 'chips'");
    expect(squash(migration)).toContain("p_case_type text default 'chips'");
  });

  it("checked the first six case types of the backend (20261211_12 added the rest)", () => {
    const start = migration.indexOf("-- list: case_type");
    const list = migration.slice(start).match(/case_type in \(([^)]*)\)/);
    const values = [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(values).toEqual([...CASE_TYPES].slice(0, 6));
  });

  it("adds no table and no policy, and opens nothing to client roles", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create table /);
    expect(sql).not.toMatch(/create policy /);
    expect(sql).not.toMatch(/grant [^;]* to (public|anon|authenticated)/);
    expect(sql).toContain("revoke all on function public.nora_create_case(uuid, text, text, text, text, text, text, text) from public, anon, authenticated");
    expect(sql).toContain("revoke all on function public.nora_case_memberships(uuid, uuid) from public, anon, authenticated");
    for (const fn of sql.matchAll(/create or replace function public\.(nora_[a-z_]+)\([^$]*?as \$\$/g)) {
      expect(fn[0], fn[1]).toContain("set search_path = public");
    }
  });
});
