import { describe, expect, it } from "vitest";
import { passagesFromPages } from "./passages";

describe("passagesFromPages", () => {
  it("keeps each passage on one page and numbers pages from 1", () => {
    const out = passagesFromPages(["The court ordered visitation.", "", "Page three has the permanency plan."]);
    expect(out).toEqual([
      { pageStart: 1, pageEnd: 1, body: "The court ordered visitation." },
      { pageStart: 3, pageEnd: 3, body: "Page three has the permanency plan." },
    ]);
  });

  it("skips pages with almost no letters", () => {
    expect(passagesFromPages(["  12  ", "--- 3 ---"])).toEqual([]);
  });

  it("cuts a long page into overlapping windows that cover every word", () => {
    const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
    const out = passagesFromPages([words.join(" ")], { words: 40, overlap: 10 });
    expect(out.map((p) => p.pageStart)).toEqual([1, 1, 1]);
    expect(out[0].body.split(" ")).toHaveLength(40);
    expect(out[1].body.startsWith("w30 ")).toBe(true);
    expect(out[2].body.endsWith("w99")).toBe(true);
  });

  it("normalizes whitespace and drops NUL bytes", () => {
    const [p] = passagesFromPages(["Order\u0000  on\r\n\n\n  visitation   schedule"]);
    expect(p.body).toBe("Order on visitation schedule");
  });
});
