import { describe, expect, it } from "vitest";

import { findCitations, jurisdictionOfCourt } from "./index";

// Every name and number below is made up.

const pick = (text: string, jurisdiction?: string) =>
  findCitations(text, { jurisdiction }).map((c) => [c.type, c.value, c.jurisdiction]);

describe("findCitations", () => {
  it("reads reporters across states and the federal courts, with pin, court and year", () => {
    const text =
      "In re Welfare of A.B., 750 N.W.2d 293, 298 (Minn. Ct. App. 2008); Smith v. Jones, 512 F.3d 101, 105 (7th Cir. 2009); " +
      "Doe v. Roe, 45 Cal. App. 5th 12 (2020); Lee v. Park, 88 A.3d 9 (Pa. Super. Ct. 2014); 301 S.W.3d 44 (Tex. App. 2010); " +
      "100 So. 3d 200 (Fla. Dist. Ct. App. 2012); 9 F. Supp. 3d 77 (W.D. Wis. 2015); 15 F. App’x 3.";
    expect(pick(text)).toEqual([
      ["case", "750 N.W.2d 293", "us-mn"],
      ["case", "512 F.3d 101", "us-federal"],
      ["case", "45 Cal. App. 5th 12", "us-ca"],
      ["case", "88 A.3d 9", "us-pa"],
      ["case", "301 S.W.3d 44", "us-tx"],
      ["case", "100 So. 3d 200", "us-fl"],
      ["case", "9 F. Supp. 3d 77", "us-federal"],
      ["case", "15 F. App'x 3", "us-federal"],
    ]);
    const [first, second] = findCitations(text);
    expect(first.detail).toMatchObject({ pin: "298", court: "Minn. Ct. App.", year: "2008", case_name: "In re Welfare of A.B." });
    expect(second.detail).toMatchObject({ pin: "105", case_name: "Smith v. Jones" });
  });

  it("reads public-domain cites and carries the state to a parallel regional cite", () => {
    const text =
      "See State v. Doe, 2019 WI 23, ¶ 12, 385 Wis. 2d 1, 926 N.W.2d 157. Also People v. Roe, 2011 IL App (1st) 101234; " +
      "2019-Ohio-1234; 2018-NMSC-012; 2020 UT App 5; 2017 S.D. 40; 2016 COA 7; 2021 ME 3.";
    expect(pick(text)).toEqual([
      ["neutral", "2019 WI 23", "us-wi"],
      ["case", "385 Wis. 2d 1", "us-wi"],
      ["case", "926 N.W.2d 157", "us-wi"],
      ["neutral", "2011 IL App (1st) 101234", "us-il"],
      ["neutral", "2019-Ohio-1234", "us-oh"],
      ["neutral", "2018-NMSC-012", "us-nm"],
      ["neutral", "2020 UT App 5", "us-ut"],
      ["neutral", "2017 S.D. 40", "us-sd"],
      ["neutral", "2016 COA 7", "us-co"],
      ["neutral", "2021 ME 3", "us-me"],
    ]);
    const cites = findCitations(text);
    expect(cites[0].detail).toMatchObject({ pin: "¶12", case_name: "State v. Doe" });
    expect(cites[2].detail.parallel_to).toBe("385 Wis. 2d 1");
  });

  it("reads state codes, titled codes and federal law into one normal form", () => {
    const text =
      "Minn. Stat. § 260C.301, subd. 1(b); 42 U.S.C. § 675(5)(E); 45 C.F.R. § 1356.21(b); 750 ILCS 5/602.7; " +
      "Cal. Welf. & Inst. Code § 300(b)(1); N.Y. Fam. Ct. Act § 1012; Tex. Fam. Code Ann. § 161.001(b)(1); " +
      "Okla. Stat. tit. 10A, § 1-4-904; 23 Pa.C.S. § 2511(a); Mass. Gen. Laws ch. 119, § 26; " +
      "Md. Code Ann., Fam. Law § 5-323; RCW 13.34.180; R.C. 2151.414(E); Fla. Stat. § 39.806; O.C.G.A. § 15-11-310; MCL 712A.19b.";
    expect(pick(text).map(([, v, j]) => `${v} [${j}]`)).toEqual([
      "Minn. Stat. § 260C.301 [us-mn]",
      "42 U.S.C. § 675(5)(E) [us-federal]",
      "45 C.F.R. § 1356.21(b) [us-federal]",
      "750 ILCS 5/602.7 [us-il]",
      "Cal. Welf. & Inst. Code § 300(b)(1) [us-ca]",
      "N.Y. Fam. Ct. Act § 1012 [us-ny]",
      "Tex. Fam. Code Ann. § 161.001(b)(1) [us-tx]",
      "Okla. Stat. tit. 10A, § 1-4-904 [us-ok]",
      "23 Pa. Cons. Stat. § 2511(a) [us-pa]",
      "Mass. Gen. Laws ch. 119, § 26 [us-ma]",
      "Md. Code Ann., Fam. Law § 5-323 [us-md]",
      "Wash. Rev. Code § 13.34.180 [us-wa]",
      "Ohio Rev. Code § 2151.414(E) [us-oh]",
      "Fla. Stat. § 39.806 [us-fl]",
      "Ga. Code Ann. § 15-11-310 [us-ga]",
      "Mich. Comp. Laws § 712A.19b [us-mi]",
    ]);
  });

  it("reads a bare section as the case's state, and only then", () => {
    const text = "Under § 48.355(2) and s. 48.38, and Wis. Stat. § 48.415.";
    expect(pick(text, "us-wi")).toEqual([
      ["statute", "Wis. Stat. § 48.355(2)", "us-wi"],
      ["statute", "Wis. Stat. § 48.38", "us-wi"],
      ["statute", "Wis. Stat. § 48.415", "us-wi"],
    ]);
    // Minnesota does not write "s. 48.38"; an unknown state keeps the bare §.
    expect(pick(text, "us-mn").map((c) => c[1])).toEqual(["Minn. Stat. § 48.355(2)", "Wis. Stat. § 48.415"]);
    expect(pick(text).map((c) => [c[1], c[2]])).toEqual([
      ["§ 48.355(2)", null],
      ["Wis. Stat. § 48.415", "us-wi"],
    ]);
    // A state whose code needs a title cannot read a bare section.
    expect(pick("§ 1-4-904", "us-ok")).toEqual([["statute", "§ 1-4-904", null]]);
  });

  it("quotes its source exactly", () => {
    const text = "Doe v. Roe,  12  N. W. 2d  34 (Iowa 1990); 42 U. S. C. §675; 2019  WI  App  5.";
    const found = findCitations(text);
    expect(found.map((c) => c.value)).toEqual(["12 N.W.2d 34", "42 U.S.C. § 675", "2019 WI App 5"]);
    for (const c of found) expect(text.slice(c.start, c.start + c.quote.length)).toBe(c.quote);
  });

  it("does not read ordinary numbers, dates or page references as citations", () => {
    for (const text of [
      "See page 12 of 30 and paragraph 4.",
      "On 12/03/2024 the parent paid $1,234.",
      "Visits were 2 days a week for 3 months.",
      "Section 5 of the plan; Exhibit 12, at 3.",
      "In 2019 WI was the venue.",
      "Room 101 S. Main St.",
    ]) {
      expect(findCitations(text, { jurisdiction: "us-wi" })).toEqual([]);
    }
  });
});

describe("jurisdictionOfCourt", () => {
  it("names the state or the federal courts from a year parenthetical", () => {
    expect(jurisdictionOfCourt("Minn. Ct. App.")).toBe("us-mn");
    expect(jurisdictionOfCourt("W. Va.")).toBe("us-wv");
    expect(jurisdictionOfCourt("Va. Ct. App.")).toBe("us-va");
    expect(jurisdictionOfCourt("7th Cir.")).toBe("us-federal");
    expect(jurisdictionOfCourt("E.D. Mich.")).toBe("us-federal");
    expect(jurisdictionOfCourt("D. Minn.")).toBe("us-federal");
    expect(jurisdictionOfCourt("")).toBeNull();
    expect(jurisdictionOfCourt("Narnia")).toBeNull();
  });
});
