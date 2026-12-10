import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static companion to src/__tests__/sql/nora-case-report.isolation.sql: the
// migration and schema.sql agree, and nothing is opened to a browser session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261210_08_nora_case_report_signoffs.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA report sign-off migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261210_08_nora_case_report_signoffs.sql')");
  });

  it("adds no table and no policy: reports and scores are computed, not stored", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create table /);
    expect(sql).not.toMatch(/create policy /);
  });

  it("keeps every earlier entry kind and adds report_signoff", () => {
    const sql = squash(migration);
    const check = sql.slice(sql.indexOf("add constraint nora_case_entries_kind_check"));
    const list = check.slice(0, check.indexOf(");"));
    for (const kind of ["note", "requirement", "stage_claim", "case_fact", "request", "visit", "communication", "report_signoff"]) {
      expect(list).toContain(`'${kind}'`);
    }
  });

  it("pins the guard's search_path and revokes it from client roles", () => {
    const sql = squash(migration);
    expect(sql).toContain("set search_path = public");
    expect(sql).not.toContain("security definer");
    expect(sql).toMatch(/revoke all on function public\.nora_case_entries_signoff_guard\(\) from public, anon, authenticated/);
  });
});
