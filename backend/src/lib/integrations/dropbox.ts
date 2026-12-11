// Native Dropbox connection: OAuth (code flow with PKCE and a refresh
// token), folder listing, and verified downloads. One connection per user.
//
// Used to import files into a case (modules/cases). The connection only
// reads: the app needs the files.metadata.read and files.content.read
// scopes, and nothing here writes to Dropbox.
//
// Operator setup: create a Dropbox app (scoped access, "Full Dropbox" or an
// app folder), add the redirect URI that GET /user/integrations/dropbox
// reports, and set DROPBOX_APP_KEY and DROPBOX_APP_SECRET. The API hosts are
// api.dropboxapi.com and content.dropboxapi.com.
//
// Tokens are stored encrypted (the MCP connector key) in
// user_dropbox_connections; nothing here returns a token to a caller outside
// this file.

import crypto from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import { AppError } from "../appError";
import { ConnectorSetupError } from "../mcp/errors";
import { base64Url, decryptString, encryptString, stateHash } from "../mcp/client";
import type { Db } from "../supabase";

const AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize";
const TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
const API = "https://api.dropboxapi.com/2";
const CONTENT_API = "https://content.dropboxapi.com/2";
const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
// Refresh a little before Dropbox says the token expires.
const EXPIRY_SKEW_MS = 60_000;
const DROPBOX_BLOCK = 4 * 1024 * 1024;

export type DropboxKind =
  | "dropbox.not_connected"
  | "dropbox.auth_failed"
  | "dropbox.not_found"
  | "dropbox.too_large"
  | "dropbox.hash_mismatch"
  | "dropbox.rate_limited"
  | "dropbox.request_failed";

/** A failure with a sentence the user can be shown, and a static kind. */
export class DropboxError extends AppError {
  constructor(
    kind: DropboxKind,
    readonly userMessage: string,
    options?: { cause?: unknown; status?: number },
  ) {
    super(kind, userMessage, options);
    this.status = options?.status;
  }
  readonly status?: number;
}

export type DropboxEnv = { appKey?: string; appSecret?: string };

export function dropboxEnv(env: NodeJS.ProcessEnv = process.env): DropboxEnv {
  return {
    appKey: env.DROPBOX_APP_KEY?.trim() || undefined,
    appSecret: env.DROPBOX_APP_SECRET?.trim() || undefined,
  };
}

export function dropboxSetupInstructions(redirectUri: string): string {
  return (
    "Dropbox is not configured on this server. Create a Dropbox app with the " +
    "files.metadata.read and files.content.read permissions, add " +
    `${redirectUri} as a redirect URI, then set DROPBOX_APP_KEY and ` +
    "DROPBOX_APP_SECRET and restart the backend."
  );
}

function encryptFields(prefix: string, value: string) {
  const enc = encryptString(value);
  return {
    [`encrypted_${prefix}`]: enc.encrypted,
    [`${prefix}_iv`]: enc.iv,
    [`${prefix}_tag`]: enc.tag,
  };
}

function decryptFields(row: Record<string, unknown>, prefix: string): string {
  const value = decryptString(
    row[`encrypted_${prefix}`] as string | null,
    row[`${prefix}_iv`] as string | null,
    row[`${prefix}_tag`] as string | null,
  );
  if (!value) throw new AppError("dropbox.auth_failed", "Stored Dropbox data could not be decrypted");
  return value;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...args) => fetch(...args);

/** Tests swap the transport; production uses global fetch. */
export function setDropboxFetch(next: FetchLike | null): void {
  fetchImpl = next ?? ((...args) => fetch(...args));
}

async function failureFrom(response: Response, what: string): Promise<DropboxError> {
  // Dropbox's error bodies name paths and accounts: read them for the class
  // of error only, and never forward them.
  let summary = "";
  try {
    const body = (await response.json()) as { error_summary?: unknown };
    summary = typeof body.error_summary === "string" ? body.error_summary : "";
  } catch {
    summary = "";
  }
  if (response.status === 401) {
    return new DropboxError("dropbox.auth_failed", "Dropbox access has expired. Reconnect Dropbox and try again.", { status: 401 });
  }
  if (response.status === 429) {
    return new DropboxError("dropbox.rate_limited", "Dropbox is limiting requests. Try again in a minute.", { status: 429 });
  }
  if (response.status === 409 && /not_found/.test(summary)) {
    return new DropboxError("dropbox.not_found", "That Dropbox file or folder no longer exists.", { status: 409 });
  }
  return new DropboxError("dropbox.request_failed", `Dropbox could not ${what}.`, { status: response.status });
}

async function apiCall<T>(accessToken: string, route: string, body: unknown, what: string): Promise<T> {
  const response = await fetchImpl(`${API}${route}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw await failureFrom(response, what);
  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

export async function startDropboxOAuth(
  db: Db,
  userId: string,
  redirectUri: string,
  env: DropboxEnv = dropboxEnv(),
): Promise<{ authorizationUrl: string }> {
  if (!env.appKey || !env.appSecret) {
    throw new ConnectorSetupError(dropboxSetupInstructions(redirectUri));
  }
  const { error: cleanupError } = await db
    .from("dropbox_oauth_states")
    .delete()
    .eq("user_id", userId)
    .lt("expires_at", new Date().toISOString());
  if (cleanupError) throw cleanupError;

  const state = base64Url(crypto.randomBytes(24));
  const verifier = base64Url(crypto.randomBytes(32));
  const { error } = await db.from("dropbox_oauth_states").insert({
    user_id: userId,
    state_hash: stateHash(state),
    ...encryptFields("state_config", JSON.stringify({ verifier, redirectUri })),
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  if (error) throw error;

  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: env.appKey,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
    token_access_type: "offline",
    code_challenge: base64Url(crypto.createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  }).toString();
  return { authorizationUrl: url.toString() };
}

type TokenResponse = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  account_id?: unknown;
};

async function tokenRequest(params: Record<string, string>, env: DropboxEnv): Promise<TokenResponse> {
  if (!env.appKey || !env.appSecret) {
    throw new DropboxError("dropbox.auth_failed", "Dropbox is not configured on this server.");
  }
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: env.appKey, client_secret: env.appSecret }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    // 400 invalid_grant: the refresh token was revoked from Dropbox's side.
    throw new DropboxError("dropbox.auth_failed", "Dropbox did not accept the sign-in. Reconnect Dropbox and try again.", { status: response.status });
  }
  return (await response.json()) as TokenResponse;
}

function accessTokenPatch(token: TokenResponse) {
  if (typeof token.access_token !== "string" || !token.access_token) {
    throw new DropboxError("dropbox.auth_failed", "Dropbox returned no access token.");
  }
  const expiresIn = typeof token.expires_in === "number" && token.expires_in > 0 ? token.expires_in : 4 * 3600;
  return {
    ...encryptFields("access_token", token.access_token),
    expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
  };
}

/** Complete the sign-in for the same user who started it. */
export async function completeDropboxOAuth(
  db: Db,
  userId: string,
  state: string,
  code: string,
  env: DropboxEnv = dropboxEnv(),
): Promise<void> {
  const { data: row, error } = await db
    .from("dropbox_oauth_states")
    .delete()
    .eq("state_hash", stateHash(state))
    .eq("user_id", userId)
    .gt("expires_at", new Date().toISOString())
    .select("*")
    .maybeSingle();
  if (error) throw error;
  if (!row) throw new DropboxError("dropbox.auth_failed", "This Dropbox sign-in has expired. Start again.");
  const config = JSON.parse(decryptFields(row as Record<string, unknown>, "state_config")) as {
    verifier: string;
    redirectUri: string;
  };
  const token = await tokenRequest(
    { grant_type: "authorization_code", code, redirect_uri: config.redirectUri, code_verifier: config.verifier },
    env,
  );
  if (typeof token.refresh_token !== "string" || !token.refresh_token) {
    throw new DropboxError("dropbox.auth_failed", "Dropbox did not grant offline access. Reconnect Dropbox and try again.");
  }
  const now = new Date().toISOString();
  const { error: saveError } = await db.from("user_dropbox_connections").upsert(
    {
      user_id: userId,
      account_id: typeof token.account_id === "string" ? token.account_id.slice(0, 128) : "unknown",
      ...encryptFields("refresh_token", token.refresh_token),
      ...accessTokenPatch(token),
      updated_at: now,
    },
    { onConflict: "user_id" },
  );
  if (saveError) throw saveError;
}

export async function getDropboxStatus(
  db: Db,
  userId: string,
  env: DropboxEnv = dropboxEnv(),
): Promise<{ configured: boolean; connected: boolean; connectedAt: string | null }> {
  const { data, error } = await db
    .from("user_dropbox_connections")
    .select("created_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return {
    configured: !!(env.appKey && env.appSecret),
    connected: !!data,
    connectedAt: (data?.created_at as string | undefined) ?? null,
  };
}

/** Forget the connection, and revoke the token at Dropbox when it still works. */
export async function disconnectDropbox(db: Db, userId: string): Promise<void> {
  const { data, error } = await db
    .from("user_dropbox_connections")
    .delete()
    .eq("user_id", userId)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  if (!data) return;
  try {
    const token = decryptFields(data as Record<string, unknown>, "access_token");
    await fetchImpl(`${API}/auth/token/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // The row is gone, which is what disconnecting means here; an expired
    // token cannot be revoked and does not need to be.
  }
}

/** A live access token for the user, refreshed when it is about to expire. */
export async function dropboxAccessToken(
  db: Db,
  userId: string,
  env: DropboxEnv = dropboxEnv(),
): Promise<string> {
  const { data: row, error } = await db
    .from("user_dropbox_connections")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!row) throw new DropboxError("dropbox.not_connected", "Connect Dropbox first.");
  const record = row as Record<string, unknown>;
  const expiresAt = Date.parse(String(record.expires_at ?? ""));
  if (record.encrypted_access_token && Number.isFinite(expiresAt) && expiresAt - EXPIRY_SKEW_MS > Date.now()) {
    return decryptFields(record, "access_token");
  }
  const token = await tokenRequest(
    { grant_type: "refresh_token", refresh_token: decryptFields(record, "refresh_token") },
    env,
  );
  const patch = accessTokenPatch(token);
  const { error: saveError } = await db
    .from("user_dropbox_connections")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  if (saveError) throw saveError;
  return decryptFields(patch as Record<string, unknown>, "access_token");
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export type DropboxEntry = {
  kind: "file" | "folder";
  id: string;
  name: string;
  path: string;
  size: number | null;
  contentHash: string | null;
  modifiedAt: string | null;
};

type RawEntry = {
  ".tag"?: string;
  id?: unknown;
  name?: unknown;
  path_display?: unknown;
  size?: unknown;
  content_hash?: unknown;
  server_modified?: unknown;
  is_downloadable?: unknown;
};

function toEntry(raw: RawEntry): DropboxEntry | null {
  const tag = raw[".tag"];
  if ((tag !== "file" && tag !== "folder") || typeof raw.id !== "string" || typeof raw.name !== "string") {
    return null;
  }
  if (tag === "file" && raw.is_downloadable === false) return null;
  return {
    kind: tag,
    id: raw.id,
    name: raw.name,
    path: typeof raw.path_display === "string" ? raw.path_display : raw.name,
    size: typeof raw.size === "number" ? raw.size : null,
    contentHash: typeof raw.content_hash === "string" ? raw.content_hash : null,
    modifiedAt: typeof raw.server_modified === "string" ? raw.server_modified : null,
  };
}

const DROPBOX_ID_RE = /^id:[A-Za-z0-9_-]{1,128}$/;
export function isDropboxId(value: unknown): value is string {
  return typeof value === "string" && DROPBOX_ID_RE.test(value);
}

/**
 * One page of a folder's direct children (or, with recursive, everything
 * under it). `path` is "" for the root, a "/path", or an "id:..." folder
 * id. Pass the returned cursor to continue.
 */
export async function listDropboxFolder(
  accessToken: string,
  input: { path?: string; cursor?: string; recursive?: boolean },
): Promise<{ entries: DropboxEntry[]; cursor: string; hasMore: boolean }> {
  const page = input.cursor
    ? await apiCall<{ entries: RawEntry[]; cursor: string; has_more: boolean }>(
        accessToken, "/files/list_folder/continue", { cursor: input.cursor }, "list that folder",
      )
    : await apiCall<{ entries: RawEntry[]; cursor: string; has_more: boolean }>(
        accessToken,
        "/files/list_folder",
        {
          path: input.path ?? "",
          recursive: input.recursive === true,
          limit: 500,
          include_non_downloadable_files: false,
        },
        "list that folder",
      );
  return {
    entries: (page.entries ?? []).map(toEntry).filter((e): e is DropboxEntry => !!e),
    cursor: page.cursor,
    hasMore: !!page.has_more,
  };
}

export async function getDropboxMetadata(accessToken: string, id: string): Promise<DropboxEntry> {
  const raw = await apiCall<RawEntry>(accessToken, "/files/get_metadata", { path: id }, "read that file");
  const entry = toEntry(raw);
  if (!entry) throw new DropboxError("dropbox.not_found", "That Dropbox file cannot be downloaded.");
  return entry;
}

/**
 * Dropbox's content hash: SHA-256 over the concatenated SHA-256 digests of
 * each 4 MiB block. Computed while downloading, so a file is checked against
 * what Dropbox says it holds before anything is stored.
 * https://www.dropbox.com/developers/reference/content-hash
 */
export class DropboxContentHasher extends Transform {
  private readonly overall = crypto.createHash("sha256");
  private block = crypto.createHash("sha256");
  private blockBytes = 0;
  private readonly whole = crypto.createHash("sha256");
  bytes = 0;

  _transform(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null, data?: Buffer) => void) {
    this.whole.update(chunk);
    this.bytes += chunk.length;
    let offset = 0;
    while (offset < chunk.length) {
      const take = Math.min(DROPBOX_BLOCK - this.blockBytes, chunk.length - offset);
      this.block.update(chunk.subarray(offset, offset + take));
      this.blockBytes += take;
      offset += take;
      if (this.blockBytes === DROPBOX_BLOCK) {
        this.overall.update(this.block.digest());
        this.block = crypto.createHash("sha256");
        this.blockBytes = 0;
      }
    }
    done(null, chunk);
  }

  /** Call once, after the stream has finished. */
  digests(): { dropbox: string; sha256: string } {
    if (this.blockBytes > 0) this.overall.update(this.block.digest());
    return { dropbox: this.overall.digest("hex"), sha256: this.whole.digest("hex") };
  }
}

/**
 * Download a file by id to `destination`, refusing anything over `maxBytes`
 * and anything whose content hash does not match Dropbox's. Returns the
 * plain SHA-256 of the bytes and their size.
 */
export async function downloadDropboxFile(
  accessToken: string,
  input: { id: string; destination: string; maxBytes: number; expectedContentHash?: string | null },
): Promise<{ sha256: string; size: number }> {
  if (!isDropboxId(input.id)) {
    throw new DropboxError("dropbox.not_found", "That Dropbox file cannot be downloaded.");
  }
  const response = await fetchImpl(`${CONTENT_API}/files/download`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      // Ids are ASCII, so no escaping is needed for the header.
      "Dropbox-API-Arg": JSON.stringify({ path: input.id }),
    },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) throw await failureFrom(response, "download that file");
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > input.maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new DropboxError("dropbox.too_large", "That Dropbox file is larger than the upload limit.");
  }
  const hasher = new DropboxContentHasher();
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (hasher.bytes > input.maxBytes) {
        done(new DropboxError("dropbox.too_large", "That Dropbox file is larger than the upload limit."));
      } else {
        done(null, chunk);
      }
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>),
      hasher,
      limiter,
      createWriteStream(input.destination),
    );
  } catch (error) {
    await rm(input.destination, { force: true });
    if (error instanceof DropboxError) throw error;
    throw new DropboxError("dropbox.request_failed", "Dropbox could not download that file.", { cause: error });
  }
  const digests = hasher.digests();
  if (input.expectedContentHash && input.expectedContentHash !== digests.dropbox) {
    await rm(input.destination, { force: true });
    throw new DropboxError("dropbox.hash_mismatch", "The downloaded file did not match Dropbox's copy. Try the import again.");
  }
  return { sha256: digests.sha256, size: hasher.bytes };
}
