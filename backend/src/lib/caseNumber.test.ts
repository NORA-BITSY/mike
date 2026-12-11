import { describe, expect, it } from "vitest";

import { checkCaseNumber, compactCaseNumber } from "./caseNumber";

describe("checkCaseNumber", () => {
  const number = "2099JC000451";

  it("finds the number as printed, with or without spacing", () => {
    expect(checkCaseNumber("Case No. 2099JC000451\nIn the interest of", number)).toEqual({
      status: "matched",
    });
    expect(checkCaseNumber("Case No. 2099 JC 000451", number)).toEqual({ status: "matched" });
    expect(checkCaseNumber("case no. 2099jc000451", "2099 JC 000451")).toEqual({
      status: "matched",
    });
  });

  it("recognises Tesseract's J-for-3 slip from the docket sample", () => {
    expect(checkCaseNumber("Case No. 20993C000451", number)).toEqual({
      status: "corrected",
      found: "20993C000451",
    });
  });

  it("recognises letter-for-digit slips", () => {
    expect(checkCaseNumber("Case No. 2O99JC0004S1", number)).toEqual({
      status: "corrected",
      found: "2O99JC0004S1",
    });
  });

  it("does not take another case's number for this one", () => {
    expect(checkCaseNumber("Case No. 2099JC000452", number)).toEqual({ status: "not_found" });
    expect(checkCaseNumber("Case No. 2098TP000451", number)).toEqual({ status: "not_found" });
  });

  it("stops at too many look-alikes", () => {
    expect(checkCaseNumber("Case No. ZO993COOO4S1", number)).toEqual({ status: "not_found" });
  });

  it("reports a document without the number", () => {
    expect(checkCaseNumber("Notice of hearing", number)).toEqual({ status: "not_found" });
    expect(checkCaseNumber("", number)).toEqual({ status: "not_found" });
  });

  it("skips cases without a number worth checking", () => {
    expect(checkCaseNumber("anything", null)).toBeNull();
    expect(checkCaseNumber("anything", "99-451")).toBeNull();
  });
});

describe("compactCaseNumber", () => {
  it("drops spacing and punctuation and upper-cases", () => {
    expect(compactCaseNumber(" 2099-jc.000451 ")).toBe("2099JC000451");
  });
});
