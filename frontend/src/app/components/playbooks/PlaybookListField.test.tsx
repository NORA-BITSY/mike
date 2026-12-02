import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlaybookListField } from "./PlaybookListField";
import { PLAYBOOK_JURISDICTION_OPTIONS } from "./playbookJurisdictions";

function Jurisdictions({ initial }: { initial: string[] }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <PlaybookListField
        label="Jurisdictions"
        value={value}
        onChange={setValue}
        options={PLAYBOOK_JURISDICTION_OPTIONS}
      />
      <output aria-label="Saved">{value.join("|")}</output>
    </>
  );
}

describe("PlaybookListField with options", () => {
  it("adds and removes chosen entries alongside typed ones", async () => {
    const user = userEvent.setup();
    render(<Jurisdictions initial={["California", "new york"]} />);

    await user.click(
      screen.getByRole("button", { name: "Choose jurisdictions" }),
    );
    // Typed entries match their option whatever the case.
    expect(
      screen.getByRole("menuitemcheckbox", { name: "New York" }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Federal (United States)" }),
    );
    await user.click(screen.getByRole("menuitemcheckbox", { name: "New York" }));

    // The menu stays open, and an entry not in the list is kept.
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Federal (United States)" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Jurisdictions")).toHaveValue(
      "California, Federal (United States)",
    );
    expect(screen.getByLabelText("Saved")).toHaveTextContent(
      "California|Federal (United States)",
    );
  });

  it("has unique values for all jurisdictions", () => {
    expect(
      new Set(PLAYBOOK_JURISDICTION_OPTIONS.map((option) => option.value)).size,
    ).toBe(PLAYBOOK_JURISDICTION_OPTIONS.length);
  });
});