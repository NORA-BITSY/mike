# NORA One: product scope

NORA One is a general-purpose, AI-native litigation workbench for
self-represented litigants, across every practice area, jurisdiction,
procedural stage and kind of matter. It is **not** a child-welfare, CHIPS or
family-law application. Child-welfare (CHIPS) cases were the first use case
and remain a source of real-world validation; they are one configuration of
the product, not its boundary.

## Practice areas it is meant to serve

Civil litigation (contracts, torts, damages) · family law · child welfare
(CHIPS, dependency, termination) · criminal defense (discovery, evidentiary
challenges, motions) · consumer protection (predatory lending, fraud, debt
collection) · housing (evictions, landlord-tenant) · administrative law
(agency determinations, regulatory appeals) · probate (estates,
guardianships, conservatorships) · employment · civil rights · small claims
· appellate litigation (appeals, writs, petitions for review) ·
post-judgment proceedings (enforcement, modification, relief from judgment).

## Architecture rule

Build the universal litigation engine once; extend it through configuration.

- **Universal core:** matters, parties, claims, facts, evidence,
  authorities, events and obligations, with multi-matter links and a shared
  evidence repository that keeps source provenance.
- **Extensions, not forks:** jurisdiction rule packs, practice-area modules,
  procedural workflows, evidence schemas and document templates. A practice
  area is data and modules plugged into the core, never a separate app or a
  hard-coded branch on a case type.
- **Managed intelligence layer:** every model provider sits behind NORA's
  managed layer (`backend/src/lib/llm/managed.ts`, see
  [`nora-managed-models.md`](nora-managed-models.md)). Users never supply
  model API keys. Model profiles are functional (Quick, Drafting, Docket
  Reader today; Research, Analysis, Strategy and Review next; Vision later),
  not necessarily separate foundation models.

## Priorities

Affordability, accessibility, factual integrity, legal accuracy,
confidentiality, and the ability of self-represented litigants to understand
and manage their own proceedings.

## What this means for code and copy

- Do not brand, describe, name or constrain new work as CHIPS-, child-welfare-
  or family-specific. Put case-type specifics in a pack or module keyed by
  case type.
- Existing stored ids from the first build (`case_type` default `chips`,
  side kinds `parent` / `agency` / `child` / `court`, CHIPS order kinds and
  requirement categories) stay as they are in shipped migrations; the UI
  labels them generically. Replacing them is planned work in the universal
  core design, not a rename.
- Honest scope still matters: where a feature (such as rule checks) exists
  only for one pack today, say so plainly.
