import { describe, expect, it } from "vitest";
import { scanSafety } from "./caseSafety";

const categories = (text: string, cited = false) => scanSafety(text, { cited }).flags.map((f) => f.category);

describe("scanSafety", () => {
  it("passes plain factual text", () => {
    expect(scanSafety("The visit on March 1 lasted two hours.", { cited: false })).toEqual({ flags: [], clear: true });
  });

  it("puts a threat first and marks the text not clear", () => {
    const scan = scanSafety("If this happens again I will expose you, and the protective order won't stop it.", { cited: false });
    expect(scan.flags.map((f) => f.category)).toEqual(["threat_or_harassment", "no_contact_order"]);
    expect(scan.clear).toBe(false);
  });

  it("treats an accusation differently with and without a cited page", () => {
    expect(categories("The caseworker lied about the visit.")).toEqual(["unsupported_accusation"]);
    expect(categories("The caseworker lied about the visit.", true)).toEqual(["accusation_wording"]);
    expect(scanSafety("The caseworker lied about the visit.", { cited: true }).clear).toBe(true);
  });

  it("matches whole words only", () => {
    expect(categories("The skill session was rescheduled.")).toEqual([]);
    expect(categories("The report was warranted by the schedule.")).toEqual([]);
  });

  it("flags money tied to contact with a child, but not money alone", () => {
    expect(categories("I will drop the claim if visits resume and they pay $5,000.")).toEqual(["money_and_child_contact"]);
    expect(categories("The bus fare payment was reimbursed.")).toEqual([]);
  });

  it("flags self-incrimination, legal conclusions, absence overclaims and confidential details", () => {
    expect(categories("I admit I used before the test.")).toContain("self_incrimination");
    expect(categories("The removal was unconstitutional.")).toEqual(["legal_conclusion"]);
    expect(categories("They withheld the records.")).toEqual(["overclaim_from_absence"]);
    expect(categories("Her date of birth is on page 2; SSN 123-45-6789.")).toEqual(["confidential_detail"]);
  });

  it("reports the words as written", () => {
    const [flag] = scanSafety("A NO-CONTACT order applies.", { cited: false }).flags;
    expect(flag.matched).toEqual(["NO-CONTACT order"]);
  });
});
