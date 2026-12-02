import { US_JURISDICTION_OPTIONS } from "@/app/onboarding/options";

export type PlaybookListOption = {
  value: string;
  label: string;
  /** Shown indented under the option before it, such as a state. */
  nested?: boolean;
};

/** The 50 states, D.C., five U.S. territories, and the federal jurisdiction. */
export const PLAYBOOK_JURISDICTION_OPTIONS: PlaybookListOption[] =
  US_JURISDICTION_OPTIONS.map((jurisdiction) => ({
    value: jurisdiction,
    label: jurisdiction,
  }));
