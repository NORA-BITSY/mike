import { describe, expect, it } from "vitest";
// Test files may reach outside src/ (tsconfig excludes them from the build).
import * as source from "../../../../../packages/client/src/caseActions";
import { CASE_ACTIONS, CASE_VIEWS } from "../caseActions.generated";

describe("backend copy of the case action registry", () => {
  it("matches packages/client/src/caseActions.ts (run node scripts/gen-case-actions.mjs)", () => {
    expect(JSON.parse(JSON.stringify(CASE_ACTIONS))).toEqual(JSON.parse(JSON.stringify(source.CASE_ACTIONS)));
    expect(JSON.parse(JSON.stringify(CASE_VIEWS))).toEqual(JSON.parse(JSON.stringify(source.CASE_VIEWS)));
  });
});
