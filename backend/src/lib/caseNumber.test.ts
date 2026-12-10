import { describe, expect, it } from "vitest";

import { checkCaseNumber, compactCaseNumber } from "./caseNumber";

describe("checkCaseNumber", () => {
  const number = "2024JC000051";

  it("finds the number as printed, with or without spacing", () => {
    expect(checkCaseNumber("Case No. 2024JC000051\nIn the interest of", number)).toEqual({
      status: "matched",
    });
    expect(checkCaseNumber("Case No. 2024 JC 000051", number)).toEqual({ status: "matched" });
    expect(checkCaseNumber("case no. 2024jc000051", "2024 JC 000051")).toEqual({
      status: "matched",
    });
  });

  it("recognises Tesseract's J-for-3 slip from the docket sample", () => {
    expect(checkCaseNumber("Case No. 20243C000051", number)).toEqual({
      status: "corrected",
      found: "20243C000051",
    });
  });

  it("recognises letter-for-digit slips", () => {
    expect(checkCaseNumber("Case No. 2O24JC0000S1", number)).toEqual({
      status: "corrected",
      found: "2O24JC0000S1",
    });
  });

  it("does not take another case's number for this one", () => {
    expect(checkCaseNumber("Case No. 2024JC000052", number)).toEqual({ status: "not_found" });
    expect(checkCaseNumber("Case No. 2023TP000051", number)).toEqual({ status: "not_found" });
  });

  it("stops at too many look-alikes", () => {
    expect(checkCaseNumber("Case No. ZOZ43COOOOS1", number)).toEqual({ status: "not_found" });
  });

  it("reports a document without the number", () => {
    expect(checkCaseNumber("Notice of hearing", number)).toEqual({ status: "not_found" });
    expect(checkCaseNumber("", number)).toEqual({ status: "not_found" });
  });

  it("skips cases without a number worth checking", () => {
    expect(checkCaseNumber("anything", null)).toBeNull();
    expect(checkCaseNumber("anything", "24-51")).toBeNull();
  });
});

describe("compactCaseNumber", () => {
  it("drops spacing and punctuation and upper-cases", () => {
    expect(compactCaseNumber(" 2024-jc.000051 ")).toBe("2024JC000051");
  });
});
