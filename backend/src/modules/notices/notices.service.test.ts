import { describe, expect, it, vi } from "vitest";
import type { Db } from "../../lib/supabase";
import { acknowledgeNotice, getNoticeAcknowledgement } from "./notices.service";

function fakeDb(row: { acknowledged_at: string } | null) {
  const filters: Array<[string, unknown]> = [];
  const upsert = vi.fn(async () => ({ error: null }));
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return query;
    },
    maybeSingle: async () => ({ data: row, error: null }),
    upsert,
  };
  const from = vi.fn(() => query);
  return { db: { from } as unknown as Db, from, filters, upsert };
}

describe("notices service", () => {
  it("reads only the caller's acknowledgement of a known notice", async () => {
    const { db, from, filters } = fakeDb({ acknowledged_at: "2026-12-11T10:00:00Z" });
    const result = await getNoticeAcknowledgement(db, { userId: "user-1", noticeKey: "nora-alpha-v1" });
    expect(result).toEqual({
      ok: true,
      data: { notice_key: "nora-alpha-v1", acknowledged_at: "2026-12-11T10:00:00Z" },
    });
    expect(from).toHaveBeenCalledWith("nora_notice_acknowledgements");
    expect(filters).toEqual([
      ["user_id", "user-1"],
      ["notice_key", "nora-alpha-v1"],
    ]);
  });

  it("reports a notice not yet acknowledged as null", async () => {
    const { db } = fakeDb(null);
    const result = await getNoticeAcknowledgement(db, { userId: "user-1", noticeKey: "nora-alpha-v1" });
    expect(result.ok && result.data.acknowledged_at).toBeNull();
  });

  it("refuses an unknown notice without touching the database", async () => {
    const { db, from } = fakeDb(null);
    for (const noticeKey of ["other", "", undefined, "NORA-ALPHA-V1"]) {
      const result = await acknowledgeNotice(db, { userId: "user-1", noticeKey });
      expect(result).toMatchObject({ ok: false, kind: "not_found" });
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("upserts without overwriting an earlier acknowledgement", async () => {
    const { db, upsert } = fakeDb({ acknowledged_at: "2026-12-11T10:00:00Z" });
    const result = await acknowledgeNotice(db, { userId: "user-1", noticeKey: "nora-alpha-v1" });
    expect(upsert).toHaveBeenCalledWith(
      { user_id: "user-1", notice_key: "nora-alpha-v1" },
      { onConflict: "user_id,notice_key", ignoreDuplicates: true },
    );
    expect(result.ok && result.data.acknowledged_at).toBe("2026-12-11T10:00:00Z");
  });
});
