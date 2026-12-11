import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RECORD_EVENTS } from "../modules/cases/cases.service";

// Static companion to src/__tests__/sql/nora-case-record-status.isolation.sql,
// which proves the read and write rules against a real Postgres. This guards
// that the migration and schema.sql agree, that the event list matches the
// backend, and that nothing is opened to a browser session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(
  path.join(repoRoot, "backend/migrations/20261211_08_nora_case_record_status.sql"),
  "utf8",
);
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA court record status migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_08_nora_case_record_status.sql')");
  });

  it("checks the same events as the backend", () => {
    const start = migration.indexOf("-- list: record_event");
    const list = migration.slice(start).match(/event in \(([^)]*)\)/);
    const values = [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(values).toEqual([...RECORD_EVENTS]);
  });

  it("keeps every earlier entry kind and adds record_event", () => {
    const sql = squash(migration);
    const check = sql.slice(sql.indexOf("add constraint nora_case_entries_kind_check"));
    const list = check.slice(0, check.indexOf(");"));
    for (const kind of ["note", "order_version", "stage_claim", "case_fact", "document_type",
      "visit", "communication", "report_signoff", "record_event"]) {
      expect(list).toContain(`'${kind}'`);
    }
  });

  it("stores no status: only events, write-once", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/\bstatus\b text/);
    expect(sql).toContain("before update or delete on public.nora_case_record_events for each row execute procedure public.nora_case_structure_guard()");
  });

  it("adds no policy, opens nothing to client roles, and pins search_path", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create policy /);
    expect(sql).not.toMatch(/grant [^;]* to (public|anon|authenticated)/);
    expect(sql).not.toContain("security definer");
    expect(sql).toContain("revoke all on public.nora_case_record_events from public, anon, authenticated");
    for (const fn of sql.matchAll(/create or replace function public\.(nora_[a-z_]+)\([^$]*?as \$\$/g)) {
      expect(fn[0], fn[1]).toContain("set search_path = public");
    }
  });
});
