import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static companion to src/__tests__/sql/nora-case-request-gaps.isolation.sql:
// the migration and schema.sql agree, and nothing is opened to a browser
// session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261211_09_nora_case_request_gaps.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA request gaps migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_09_nora_case_request_gaps.sql')");
  });

  it("adds no table and no policy: gaps are computed, not stored", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create table /);
    expect(sql).not.toMatch(/create policy /);
  });

  it("keeps every earlier entry kind and adds request_receipt", () => {
    const sql = squash(migration);
    const check = sql.slice(sql.indexOf("add constraint nora_case_entries_kind_check"));
    const list = check.slice(0, check.indexOf(");"));
    for (const kind of [
      "note", "statement", "event", "requirement", "barrier", "assistance", "finding", "order_version",
      "stage_claim", "case_fact", "document_type", "flag_resolution", "request", "visit",
      "visitation_change", "permanency_goal", "assistance_outcome", "communication", "report_signoff",
      "record_event", "request_receipt",
    ]) {
      expect(list).toContain(`'${kind}'`);
    }
  });

  it("pins search_path, defines nothing as security definer, and revokes from client roles", () => {
    const sql = squash(migration);
    expect(sql).toContain("set search_path = public");
    expect(sql).not.toContain("security definer");
    expect(sql).toMatch(/revoke all on function public\.nora_case_entries_request_gap_guard\(\) from public, anon, authenticated/);
    expect(sql).toMatch(/revoke all on function public\.nora_add_case_statement\(uuid, uuid, text, text, jsonb, uuid\) from public, anon, authenticated/);
    expect(sql).toMatch(/grant execute on function public\.nora_add_case_statement\(uuid, uuid, text, text, jsonb, uuid\) to service_role/);
  });
});
