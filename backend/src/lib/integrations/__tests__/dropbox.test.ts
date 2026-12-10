import crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DropboxContentHasher,
  downloadDropboxFile,
  isDropboxId,
  listDropboxFolder,
  setDropboxFetch,
  startDropboxOAuth,
} from "../dropbox";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const BLOCK = 4 * 1024 * 1024;

// Dropbox's published definition, computed the slow way for comparison.
function referenceContentHash(bytes: Buffer): string {
  const blocks: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += BLOCK) {
    blocks.push(crypto.createHash("sha256").update(bytes.subarray(offset, offset + BLOCK)).digest());
  }
  return crypto.createHash("sha256").update(Buffer.concat(blocks)).digest("hex");
}

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "dropbox-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  setDropboxFetch(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fileResponse(bytes: Buffer, init: { status?: number } = {}) {
  return new Response(new Uint8Array(bytes), {
    status: init.status ?? 200,
    headers: { "content-length": String(bytes.length) },
  });
}

describe("Dropbox content hash", () => {
  it("matches the block definition across block boundaries and odd chunking", async () => {
    const bytes = crypto.randomBytes(BLOCK * 2 + 12345);
    const hasher = new DropboxContentHasher();
    // Feed in uneven pieces so a block boundary falls inside a chunk.
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < bytes.length; offset += 1_000_003) {
      chunks.push(bytes.subarray(offset, offset + 1_000_003));
    }
    await pipeline(Readable.from(chunks), hasher, async function* (source) {
      for await (const _ of source) {
        // drain
      }
    });
    const digests = hasher.digests();
    expect(digests.dropbox).toBe(referenceContentHash(bytes));
    expect(digests.sha256).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));
  });
});

describe("downloadDropboxFile", () => {
  it("writes the bytes and returns their SHA-256 when Dropbox's hash agrees", async () => {
    const bytes = Buffer.from("%PDF-1.4 a small court filing");
    let request: { url: string; headers: Record<string, string> } | null = null;
    setDropboxFetch((async (url: string, init: RequestInit) => {
      request = { url, headers: init.headers as Record<string, string> };
      return fileResponse(bytes);
    }) as unknown as typeof fetch);
    const destination = path.join(tempDir(), "f.pdf");
    const result = await downloadDropboxFile("token", {
      id: "id:abcDEF_123",
      destination,
      maxBytes: 1_000,
      expectedContentHash: referenceContentHash(bytes),
    });
    expect(result).toEqual({
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    });
    expect(readFileSync(destination).equals(bytes)).toBe(true);
    expect(request!.url).toBe("https://content.dropboxapi.com/2/files/download");
    expect(JSON.parse(request!.headers["Dropbox-API-Arg"])).toEqual({ path: "id:abcDEF_123" });
  });

  it("deletes the download and refuses it when the hash does not match", async () => {
    setDropboxFetch((async () => fileResponse(Buffer.from("tampered"))) as unknown as typeof fetch);
    const destination = path.join(tempDir(), "f.pdf");
    await expect(
      downloadDropboxFile("token", {
        id: "id:abc",
        destination,
        maxBytes: 1_000,
        expectedContentHash: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ kind: "dropbox.hash_mismatch" });
    expect(existsSync(destination)).toBe(false);
  });

  it("refuses a file over the limit", async () => {
    setDropboxFetch((async () => fileResponse(Buffer.alloc(2_000))) as unknown as typeof fetch);
    await expect(
      downloadDropboxFile("token", { id: "id:abc", destination: path.join(tempDir(), "f"), maxBytes: 1_000 }),
    ).rejects.toMatchObject({ kind: "dropbox.too_large" });
  });

  it("will not download by path", async () => {
    await expect(
      downloadDropboxFile("token", { id: "/litigation-db/a.pdf", destination: "x", maxBytes: 1 }),
    ).rejects.toMatchObject({ kind: "dropbox.not_found" });
  });

  it("turns Dropbox errors into sentences without echoing Dropbox's body", async () => {
    setDropboxFetch((async () =>
      new Response(JSON.stringify({ error_summary: "path/not_found/../secret-name.pdf" }), { status: 409 })) as unknown as typeof fetch);
    const error = await downloadDropboxFile("token", { id: "id:abc", destination: path.join(tempDir(), "f"), maxBytes: 10 }).catch((e) => e);
    expect(error.kind).toBe("dropbox.not_found");
    expect(error.userMessage).not.toContain("secret-name");
  });
});

describe("listDropboxFolder", () => {
  it("keeps files and folders, drops what cannot be downloaded", async () => {
    setDropboxFetch((async () =>
      new Response(
        JSON.stringify({
          entries: [
            { ".tag": "folder", id: "id:f", name: "docket", path_display: "/litigation-db/docket" },
            { ".tag": "file", id: "id:a", name: "1.pdf", path_display: "/x/1.pdf", size: 10, content_hash: "h", server_modified: "2025-01-01T00:00:00Z" },
            { ".tag": "file", id: "id:g", name: "doc.paper", is_downloadable: false },
            { ".tag": "deleted", name: "gone.pdf" },
          ],
          cursor: "c1",
          has_more: true,
        }),
        { status: 200 },
      )) as unknown as typeof fetch);
    const page = await listDropboxFolder("token", { path: "/x" });
    expect(page.entries.map((e) => [e.kind, e.id])).toEqual([
      ["folder", "id:f"],
      ["file", "id:a"],
    ]);
    expect(page).toMatchObject({ cursor: "c1", hasMore: true });
  });
});

describe("startDropboxOAuth", () => {
  it("stores a hashed state and asks for an offline token with PKCE", async () => {
    vi.stubEnv("MCP_CONNECTORS_ENCRYPTION_SECRET", "test-only-secret-for-dropbox-state");
    const fake = scriptedDb([
      { table: "dropbox_oauth_states", op: "delete" },
      { table: "dropbox_oauth_states", op: "insert" },
    ]);
    const { authorizationUrl } = await startDropboxOAuth(fake.db, "user-1", "https://api.example/cb", {
      appKey: "key",
      appSecret: "secret",
    });
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe("https://www.dropbox.com/oauth2/authorize");
    expect(url.searchParams.get("token_access_type")).toBe("offline");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("client_id")).toBe("key");
    const stored = fake.calls[1].payload as Record<string, unknown>;
    expect(stored.state_hash).toBe(
      crypto.createHash("sha256").update(url.searchParams.get("state")!).digest("hex"),
    );
    expect(JSON.stringify(stored)).not.toContain(url.searchParams.get("state")!);
    expect(JSON.stringify(stored)).not.toContain("secret");
  });

  it("explains setup instead of starting when the app is not configured", async () => {
    const fake = scriptedDb([]);
    await expect(startDropboxOAuth(fake.db, "user-1", "https://api.example/cb", {})).rejects.toMatchObject({
      code: "connector_setup_required",
    });
  });
});

describe("isDropboxId", () => {
  it("accepts Dropbox ids only", () => {
    expect(isDropboxId("id:a4ayc_80_OEAAAAAAAAAXw")).toBe(true);
    for (const value of ["/a.pdf", "id:", "id:../x", "id:a b", 42, null]) {
      expect(isDropboxId(value)).toBe(false);
    }
  });
});
