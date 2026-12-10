import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Static companion to src/__tests__/sql/nora-case-documents.isolation.sql,
// which proves the behaviour against a real Postgres. This guards that the
// migration and schema.sql still agree and that nothing opens the new table
// or its functions to a browser session.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(
  path.join(repoRoot, "backend/migrations/20261210_01_nora_case_documents.sql"),
  "utf8",
);
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");
const squash = (sql: string) => sql.replace(/\s+/g, " ").toLowerCase();

describe("the NORA case documents migration", () => {
  it("is carried verbatim by schema.sql", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
  });

  it("lets the fresh-install documents table hold case files", () => {
    expect(schema).toContain(
      "check (library_kind in ('file', 'template', 'workflow_asset', 'case_file'))",
    );
  });

  it("is deny-all for client roles and open to the service role", () => {
    const sql = squash(migration);
    expect(sql).toContain("alter table public.nora_case_documents enable row level security");
    expect(sql).toContain("revoke all on public.nora_case_documents from public, anon, authenticated");
    expect(sql).toContain("grant all on public.nora_case_documents to service_role");
    expect(sql).not.toMatch(/create policy /);
  });

  it("revokes every function from client roles and pins its search_path", () => {
    const created = [
      ...migration.matchAll(/create or replace function public\.(nora_[a-z_]+)\(/g),
    ].map((m) => m[1]);
    expect(new Set(created).size).toBe(6);
    const sql = squash(migration);
    for (const name of new Set(created)) {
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

  it("guards the filing, the case-owned document and its bytes", () => {
    const sql = squash(migration);
    for (const [trigger, table] of [
      ["nora_case_documents_guard", "nora_case_documents"],
      ["nora_case_file_document_guard", "documents"],
      ["nora_case_file_version_guard", "document_versions"],
    ]) {
      expect(sql).toMatch(new RegExp(`create trigger ${trigger} before [a-z ,]+ on public\\.${table} `));
    }
  });

  it("writes no transaction control: migrate.sh wraps the file", () => {
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });
});
