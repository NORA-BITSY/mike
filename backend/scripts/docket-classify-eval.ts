// Score the docket classifier against a real docket whose clerk-entered
// titles say what each filing is.
//
//   npx tsx scripts/docket-classify-eval.ts --docket <folder of PDFs> \
//     --manifest <manifest.tsv> [--overrides overrides.tsv] [--out report.tsv]
//
// manifest.tsv has columns docket_no, title, filename (the splitter test set
// format). The expected pack type comes from the clerk's title through the
// table below, which is written from docket titles and kept apart from the
// classifier's own rules (which read the PDF). Titles the table does not
// cover expect no pack type. Proposed and declined filings expect none for
// court orders: the order was not entered.
//
// --overrides is a TSV of docket_no and expected type for filings whose
// clerk title is too terse for the table (checked by reading the PDF). It
// describes one real docket, so it lives beside that docket, never in this
// repository.
//
// Reads the PDFs; writes only --out. Runs the rules only, never a model.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { analyzeDocket } from "../src/lib/docket";
import { getPack } from "../src/lib/jurisdictionPacks";
import { extractPdfPageTexts } from "../src/lib/pdfText";

const EXPECT: Array<[RegExp, string]> = [
  [/^TPC Request/i, "tpc_request"],
  [/^Order for Temporary Physical Custody/i, "tpc_order"],
  [/^Notice of Rights and Obligations/i, "notice_of_rights"],
  [/^CHIPS Petition/i, "chips_petition"],
  [/^Order Appointing Guardian ad Litem/i, "gal_appointment_order"],
  [/^Order on Petition for Appointment of (an )?Att/i, "parent_counsel_order"],
  [/^Dispositional Report/i, "court_report_dispositional"],
  [/^Dispositional Order/i, "dispositional_order_tpr_notice"],
  [/^Permanency Plan$/i, "permanency_plan"],
  [/^Request for Perm(anency)? Hearing/i, "permanency_hearing_request"],
  [/^(Perm(anency)? Hearing Order|Permanency Hrg Order)/i, "permanency_hearing_order"],
  [/^(JD-1766 )?Request to Revise Dispo/i, "revision_request"],
  [/^Dispo(sitional)? Revision Order/i, "revision_order"],
  [/^Notice of Change (in )?Placement/i, "placement_change_notice"],
  [/^Order Change in Placement/i, "placement_change_order_out_to_out"],
  [/^NOTICE OF INTENT TO PURSUE POST-?DISPOSITI/i, "notice_of_intent"],
  [/^NOTICE OF APPEAL$/i, "notice_of_appeal"],
  [/^Statement on Transcript/i, "transcript_statement"],
  [/^Petition Order$/i, "fee_waiver_ruling"],
  [/^Notice of Hearing/i, "notice_of_hearing"],
  [/^Notice of Change of Address/i, "change_of_address_notice"],
  [/^Juvenile Court Record/i, "court_record_jd1779"],
  [/^Exhibit_? .*(Hair Follicle|Drug Test|Lab Report)/i, "test_lab_report"],
];

async function readOverrides(file: string | undefined): Promise<Record<string, string>> {
  if (!file) return {};
  const out: Record<string, string> = {};
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const [no, type] = line.split("\t").map((v) => v?.trim());
    if (no && type && !no.startsWith("#")) out[no] = type;
  }
  return out;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const docket = arg("--docket");
  const manifest = arg("--manifest");
  if (!docket || !manifest) throw new Error("--docket and --manifest are required");
  const byDocketNo = await readOverrides(arg("--overrides"));
  const loaded = getPack("us-wi-chips");
  if (!loaded) throw new Error("pack us-wi-chips is missing");
  const rows = (await readFile(manifest, "utf8")).split("\n").slice(1).filter(Boolean).map((l) => l.split("\t"));
  const report: string[] = ["docket_no\ttitle\texpected\tpredicted\tmethod\tgenre\tsigned\tsegments\tfacts"];
  let expected = 0;
  let correct = 0;
  let wrong = 0;
  let missed = 0;
  let falsePositive = 0;
  let unexpectedNone = 0;
  let multiSegment = 0;
  for (const [no, rawTitle, filename] of rows) {
    const proposed = /^(Proposed|Declined|Unsigned) - /i.test(rawTitle) || /^proposed/i.test(rawTitle);
    const title = rawTitle.replace(/^(Proposed|Declined) - /i, "");
    let want = byDocketNo[no] ?? EXPECT.find(([rx]) => rx.test(title))?.[1] ?? null;
    const wantType = want ? loaded.pack.documents.find((d) => d.id === want) : null;
    if (proposed && wantType && /\border\b/i.test(wantType.title) && wantType.responsibleRole === "court") want = null;
    const bytes = await readFile(path.join(docket, filename));
    const texts = await extractPdfPageTexts(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (!texts) {
      report.push(`${no}\t${rawTitle}\t${want ?? ""}\tUNREADABLE`);
      continue;
    }
    const analysis = await analyzeDocket(loaded.pack, texts);
    if (analysis.segments.length > 1) multiSegment++;
    // The filing as a whole is what the clerk titled: score the first segment.
    const seg = analysis.segments[0];
    const c = seg.classification;
    // A court order the court did not sign is not proposed as that order.
    const got = c.courtOrder && !c.signed ? null : c.documentTypeId;
    if (want) {
      expected++;
      if (got === want) correct++;
      else if (got) wrong++;
      else missed++;
    } else if (got) {
      falsePositive++;
    } else {
      unexpectedNone++;
    }
    report.push(
      [no, rawTitle, want ?? "", got ?? "", c.method, c.genre, String(c.signed), analysis.segments.length,
        seg.facts.map((f) => `${f.collection ? `${f.collection}[${f.itemKey}].` : ""}${f.fact}=${JSON.stringify(f.value)}`).join(" ")].join("\t"),
    );
  }
  const out = arg("--out");
  if (out) await writeFile(out, `${report.join("\n")}\n`);
  console.log(
    JSON.stringify(
      {
        documents: rows.length,
        with_expected_type: expected,
        correct,
        wrong_type: wrong,
        missed,
        typed_but_expected_none: falsePositive,
        correctly_untyped: unexpectedNone,
        precision: correct / Math.max(1, correct + wrong + falsePositive),
        recall: correct / Math.max(1, expected),
        documents_split_into_more_than_one: multiSegment,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
