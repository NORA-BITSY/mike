import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static companion to src/__tests__/sql/nora-case-search.isolation.sql,
// which proves the behaviour against a real database. This guards that the
// migration and schema.sql agree, and that nothing is opened to a browser
// session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(path.join(repoRoot, "backend/migrations/20261211_02_nora_case_search.sql"), "utf8");
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA case search migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_02_nora_case_search.sql')");
  });

  it("keeps both tables service-role only with RLS on and no policy", () => {
    const sql = squash(migration);
    expect(sql).not.toMatch(/create policy /);
    for (const table of ["nora_case_document_passages", "nora_case_document_search_index"]) {
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`revoke all on public.${table} from public, anon, authenticated`);
    }
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const sql = squash(migration);
    const created = [...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g)].map((m) => m[1]);
    expect(new Set(created)).toEqual(
      new Set(["nora_replace_case_document_passages", "nora_search_case_passages", "nora_case_search_coverage"]),
    );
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

  it("searches through the same membership and visibility rule as the document list", () => {
    const sql = squash(migration);
    const search = sql.slice(sql.indexOf("create or replace function public.nora_search_case_passages("));
    expect(search).toContain("m.removed_at is null");
    expect(search).toContain("(cd.visibility = 'shared' or cd.side_id = m.side_id)");
    expect(search).toContain("cd.withdrawn_at is null");
    expect(search).toContain("p.embedding_model = p_embedding_model");
  });
});
