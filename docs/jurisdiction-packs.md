# Jurisdiction packs

A jurisdiction pack is versioned data that tells the case workspace, for one
state and case type, which documents a case must contain, which deadlines
run, and which conditions raise a flag. Rules are data, not code: the
evaluator in `backend/src/lib/jurisdictionPacks/` is the same for every
state.

Status: `us-wi-chips@0.1.0` is a **draft**. Nothing in it is marked fully
verified yet (see "Verification" below). The cases module picks a pack by
state and case type (`packForJurisdiction`, see `docs/nora-case-types.md`), so
it runs for Wisconsin child-welfare (CHIPS) cases only; `us-wi-eviction@0.1.0`
is an unverified skeleton. Packs are how NORA One adds rules for any state and
practice area: see `docs/phase3-manifest-flags.md`.

## Layout

```
backend/src/lib/jurisdictionPacks/
├── index.ts            public surface: evaluateCase, getPack, listPacks, types
├── registry.ts         bundled packs; getPack(id, version?) returns the highest version by default
├── evaluate.ts         manifest -> clocks -> checks -> flag table
├── dates.ts            UTC calendar arithmetic (business days skip weekends only)
├── types.ts
├── packs/<id>/<version>/
│   ├── pack.json           documents, forms, authorities, clocks, flag types, verification
│   ├── manifest.jdm.json   GoRules ZEN decision table: which documents apply
│   └── flags.jdm.json      GoRules ZEN decision table: which checks become flags
└── __tests__/          pack integrity, evaluator scenarios, date arithmetic
```

The two `.jdm.json` files are [GoRules ZEN](https://github.com/gorules/zen)
decision graphs (MIT). They open in the ZEN editor (or the hosted GoRules
editor) for review by non-engineers, and run in Node through
`@gorules/zen-engine`, which ships prebuilt binaries for the platforms the
backend image uses.

## How evaluation works

1. **Manifest.** The manifest table (hit policy *collect*) runs once with
   `scope: "case"` and the case facts, then once per item of each scoped
   collection (`orderedServices`, `tests`, `permanencyHearings`,
   `placementChanges`, `suspensions`, `hearings`, `addressChanges`,
   `releaseProviders`, `orderedAssessments`), with `scope` and `item`. Each
   row has a scope column and a free expression over `facts` and `item`; each
   hit names a document type and its level (required, conditional, optional).
   Per-item documents are matched to filed documents by `instanceKey`.
2. **Clocks.** Each clock in `pack.json` has conditions (`fact`, `!fact`,
   `item.field`), an anchor date and an offset (days, business days, months,
   years), optionally the latest or earliest of several candidates, or a
   recurring period counted from the last completed date. A clock whose anchor
   date is unknown is skipped. A clock is satisfied by a filed document or a
   fact.
3. **Flags.** Every applicable document, clock, open request and applied pack
   entry becomes a check. The flag table (hit policy *collect*) maps each check
   to zero or more flags with a type, a severity, and what clears it.
   Thresholds come from `pack.settings` (30-day clock warning, 14 days to
   confirm a parsed document, 14 days before a request counts as pending).

Each flag carries a stable `key` (`<type>:<target kind>:<target id>[:<item>]`),
the rule that raised it (`us-wi-chips@0.1.0/flags/f001`), the manifest rule
behind a missing document, the owner role, and evidence. A resolution of
`not_applicable` or `resolved` is applied by key only when it gives a reason.

Implemented flag types: missing, unfinished, pending, clock, unverified
authority, contradictory (sides disagree on a fact or document type, or a
stage is disputed) and unclear (a requirement lacks a standard, due date or
verifier). Requirement and conflict checks come from the case record
(`requirements` and `conflicts` in the case input). Phase 4 adds `track`
checks (`tracks` in the case input, built by the cases module from the
visitation, permanency, barrier, assistance and communication tracks; see
`docs/phase4-tracks.md`): a track rule reads `subject` and the check's values,
names what it found in a `title` output, and may add an `aspect` output that
becomes the flag key's last part when one check can raise two flags of a
type. Infeasible (a requirement blocked by a substantiated, unaddressed
barrier) is implemented by rule f021. A collection may draw its items from a
track (`fromTrack`), as `suspensions` does from visitation.

`pack.json` also declares every fact the rules read (`facts`, with a type)
and the item fields of each collection (`collections`); the cases module
validates statements against them, and a test fails if a rule reads anything
undeclared.

## Verification

Every document requirement, form reference, authority and clock records a
verification with a status, method, date, sources and note:

| Status | Meaning |
|---|---|
| verified | Read in full on the official site (wicourts.gov or docs.legis.wisconsin.gov). Method `official-full-text`. |
| partial | Form number, title and revision matched against the official wicourts.gov form listing, or a statute excerpt from docs.legis.wisconsin.gov, both seen through a search index. The official PDF or full section was not opened. |
| unverified | Not checked against an official source. |

Version 0.1.0 was built in an environment that could not reach either
official site, so **no entry is `verified`**: 19 of 50 document requirements
and 8 of 10 clocks are `partial`, the rest `unverified`. A test fails if an
entry is marked verified without method `official-full-text`, or if a
partial entry cites a non-official source. Any applied entry below
`verified` raises an *unverified authority* flag (low for partial, medium
for unverified), so the gap stays visible in every case.

### Corrections to blueprint v1, section 6

- **JD-1611T is wrong.** The Chapter 48 dispositional order with TPR notice is
  **JC-1611T**. Chapter 48-only forms carry the JC prefix; JD forms are shared
  by Chapters 48 and 938. JC-1611 is the version without the notice (child at
  home).
- **JD-1779** could not be matched to a title or purpose. It is kept as an
  optional, unverified entry until identified.
- JD-1769, JD-1766, JD-1786T and JD-1830 were right.
- Placement changes use different forms by direction: JD-1754 notice and
  JD-1790T order (out-of-home to out-of-home), JD-1766 request and JD-1789T
  order (in-home to out-of-home), JD-1767 notice and JD-1768T order
  (emergency), JD-1792 (out-of-home to in-home), JD-1793 (in-home to in-home).
- The temporary physical custody request and order are separate forms:
  JC-1608 (request) and JD-1711 (order). ICWA variants (IW-) are named where
  found, and the evaluator expects them when `isIndianChild` is true.
- CA-100 (notice of intent) applies to TPR appeals only, per its form summary.

### Form register, us-wi-chips@0.1.0

| Document | Form | Title | Revision | Status |
|---|---|---|---|---|
| tpc_request | JC-1608 | Temporary Physical Custody Request and Supplement (Chapter 48) | 03/25 | partial |
| tpc_order | JD-1711 | Order for Temporary Physical Custody (Secure/Non-secure) | 09/24 | partial |
| chips_petition | JC-1610 | Petition for Protection or Services (Chapter 48) | 10/25 | partial |
| gal_appointment_order | JD-1798A | Order Appointing Guardian ad Litem or Attorney (Chapters 48 and 938) | 12/24 | partial |
| parent_counsel_order | JD-1798A | Order Appointing Guardian ad Litem or Attorney (Chapters 48 and 938) | 12/24 | partial |
| dispositional_order_tpr_notice | JC-1611T | Dispositional Order - Protection or Services with Termination of Parental Rights Notice | 03/26 | partial |
| dispositional_order | JC-1611 | Dispositional Order - Protection or Services | 11/23 | partial |
| tpr_grounds_notice | JD-1753 | Notice Concerning Grounds to Terminate Parental Rights | 03/26 | partial |
| permanency_hearing_request | JD-1769 | Request for Permanency Hearing | 12/24 | partial |
| gal_statement | JD-1799 | Statement of Guardian ad Litem (Chapters 48 and 938) | 12/24 | partial |
| revision_request | JD-1766 | Request to Change Placement/Revise Dispositional Order | 10/25 | partial |
| revision_order | JD-1786T | Order for Revision of Dispositional Order with Termination of Parental Rights Notice | 03/26 | partial |
| placement_change_notice | JD-1754 | Notice of Change in Placement | 10/25 | partial |
| placement_change_order_out_to_out | JD-1790T | Order for Change in Placement with Termination of Parental Rights Notice (Out-of-Home to Out-of-Home) | — | partial |
| placement_change_order_in_to_out | JD-1789T | Order for Change in Placement with Termination of Parental Rights Notice (In-Home to Out-of-Home) | — | partial |
| emergency_placement_change_notice | JD-1767 | Notice of Postdisposition Emergency Change in Placement and Hearing Request | — | partial |
| emergency_placement_change_order | JD-1768T | Postdisposition Emergency Change in Placement Order with Termination of Parental Rights Notice | — | partial |
| placement_change_order_out_to_in | JD-1792 | Order for Change in Placement (Out-of-Home to In-Home Only) | 10/25 | partial |
| placement_change_order_in_to_in | JD-1793 | Order for Change in Placement (In-Home to In-Home) | — | partial |
| extension_request | JD-1764 | Request to Extend Dispositional Order | 12/24 | partial |
| tpr_petition | JC-1630 | Petition for Termination of Parental Rights | 10/25 | partial |
| tpr_summons | JC-1633 | Summons (Termination of Parental Rights) | 09/22 | partial |
| tpr_counsel_order | JD-1798A | Order Appointing Guardian ad Litem or Attorney (Chapters 48 and 938) | 12/24 | partial |
| tpr_order | JC-1639 | Order Concerning Termination of Parental Rights (Involuntary) | 10/25 | partial |
| notice_of_intent | CA-100 | Notice of Intent to Pursue Postdisposition or Appellate Relief | 01/21 | partial |
| change_of_address_notice | JD-1830 | Notice of Change of Address (Chapters 48 and 938) | 09/22 | partial |
| court_record_jd1779 | JD-1779 | (not found) | — | unverified |

Documents with no form identified yet: notice of rights, plea hearing record,
dispositional court report, conditions for return, family interaction plan,
child-support referral, permanency plan, releases, service referral,
permanency hearing order, interstate compact, suspension explanation, testing
records, assessment report, provider records, TPR plea record, notice of
appeal, transcript statement, fee waiver ruling, and notice of hearing (only
the ICWA version, IW-1724, was found).

### Clocks, us-wi-chips@0.1.0

| Clock | Rule | Authority | Status |
|---|---|---|---|
| tpc_hearing | 2 business days after the decision to hold (48 hours excluding weekends; legal holidays not modeled) | § 48.21(1)(a) | partial |
| plea_hearing_secure_custody | 10 days after the petition | § 48.30(1) | partial |
| plea_hearing | 30 days after the petition | § 48.30(1) | unverified |
| permanency_plan_due | 60 days after first removal | § 48.38(3) | partial |
| permanency_plan_review | every 6 months from removal or the last review | § 48.38(5)(a) | partial |
| permanency_hearing | 12 months from removal, then 12 months from the last hearing | § 48.38(5m) | partial |
| permanency_hearing_request_filed | 5 business days before the next permanency hearing | JD-1769 instructions | partial |
| dispositional_order_expires | 1 year; out of home, the later of 1 year or the 18th birthday (§ 48.368 and extensions not modeled) | § 48.355(4) | partial |
| tpr_notice_of_intent | 30 days after the TPR order | § 809.107(2)(bm) | partial |
| suspension_review | 30 days after a suspension starts, when the order requires it | the order | unverified |

## Changing a pack

A shipped version is immutable, because flags and reports name the version
that produced them. To change rules or wording:

1. Copy `packs/<id>/<current>/` to a new version directory and edit it
   (the ZEN editor can open and save the `.jdm.json` files), or draft the
   change in the app's pack editor and export it
   (`docs/jurisdiction-pack-editor.md`).
2. Register the new files in `registry.ts`.
3. When an entry is read in full on the official site, set its status to
   `verified`, method `official-full-text`, the date and the source URL, and
   update the "claims nothing as fully verified" test.
4. Run `npm test --prefix backend -- src/lib/jurisdictionPacks`.
