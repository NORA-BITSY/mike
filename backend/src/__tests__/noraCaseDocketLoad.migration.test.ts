import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static companion to src/__tests__/integration/cases.docket.supabase.test.ts,
// which proves the behaviour against a real stack. This guards that the
// migration and schema.sql agree, and that nothing is opened to a browser
// session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261210_07_nora_case_docket_load.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA docket load migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261210_07_nora_case_docket_load.sql')");
  });

  it("adds no table and no policy, and stores no analysis", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create table /);
    expect(sql).not.toMatch(/create policy /);
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const sql = squash(migration);
    const created = [...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g)].map((m) => m[1]);
    expect(new Set(created)).toEqual(
      new Set(["nora_file_case_document", "nora_case_entries_proposal_guard", "nora_adopt_case_proposal"]),
    );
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

  it("keeps a proposal private and tied to the document it came from", () => {
    const sql = squash(migration);
    expect(sql).toContain("new.visibility <> 'side'");
    expect(sql).toContain("new.kind not in ('case_fact', 'document_type')");
    expect(sql).toContain("before insert on public.nora_case_entries");
    // Adoption writes a shared statement and withdraws the proposal.
    expect(sql).toContain("perform public.nora_withdraw_case_entry(v_entry.id, p_user_id)");
  });

  it("files a part only from a live bundle of the same side, with its visibility", () => {
    const sql = squash(migration);
    expect(sql).toContain("check (source in ('upload', 'dropbox', 'split'))");
    expect(sql).toContain("v_parent.side_id <> v_side");
    expect(sql).toContain("v_parent.visibility <> p_visibility");
  });
});
