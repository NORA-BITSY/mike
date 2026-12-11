#!/usr/bin/env python3
"""Write the aggregate shape of a real docket as profile.json.

Run privately, never in CI:
  python3 -I profile_from_docket.py <docket folder> <manifest.tsv> <out profile.json>

Reads the PDFs read-only. Writes counts only: how many documents of each
type, their page counts, and the share of pages that carry an e-filing
stamp, a "Page x of n" line, a court form footer or no text layer at all.
It writes no titles, names, numbers, dates or text from the documents.
Review the output before committing it.

Types come from the docket titles with the same rules as the harness's
label_docket_types.py.
"""
import csv, json, re, sys
from collections import Counter, defaultdict

from pypdf import PdfReader

TYPE_RULES = [
    ("efiling", r"^electronic filing notice"), ("proposedorder", r"^(proposed|declined|unsigned)"),
    ("order", r"order"), ("motion", r"motion|request|demand|objection"), ("notice", r"notice"),
    ("petition", r"petition"), ("brief", r"response|reply|brief|statement|supplement"),
    ("letter", r"letter|correspondence"), ("invoice", r"invoice"),
    ("declaration", r"declaration|affidavit"), ("transcript", r"transcript"),
    ("report", r"report|plan|hearing"), ("exhibit", r"exhibit|appendix"),
]
RX_STAMP = re.compile(r"Case\s+\d{4}\s?[A-Z]{2}\s?\d{6}.{0,40}Document\s+\d+", re.I | re.S)
RX_PAGE_OF = re.compile(r"\bPage\s+\d+\s+of\s+\d+\b", re.I)
RX_FORM = re.compile(r"\b(?:J[CD]|IW|CA|GF|CV|AP|FA|SC)-\d{3,4}[A-Z]{0,2}\b")


def doc_type(title):
    t = title.strip().lower()
    # "Exhibit_ ..." filed as its own entry: check before the generic rules
    if re.match(r"^exhibit", t):
        return "exhibit"
    return next((k for k, rx in TYPE_RULES if re.search(rx, t)), "other")


def main():
    folder, manifest, out = sys.argv[1:4]
    pages_by_type = defaultdict(list)
    flags = Counter()
    total_pages = 0
    for row in csv.DictReader(open(manifest), delimiter="\t"):
        try:
            reader = PdfReader(f"{folder}/{row['filename']}")
        except Exception:
            flags["unreadable_documents"] += 1
            continue
        n = len(reader.pages)
        pages_by_type[doc_type(row["title"])].append(n)
        stamped_doc = False
        for p in reader.pages:
            text = p.extract_text() or ""
            total_pages += 1
            if RX_STAMP.search(text):
                flags["stamped_pages"] += 1
                stamped_doc = True
            if RX_PAGE_OF.search(text):
                flags["page_of_pages"] += 1
            if RX_FORM.search(text):
                flags["form_footer_pages"] += 1
            if len(text.strip()) < 20:
                flags["textless_pages"] += 1
        flags["stamped_documents"] += int(stamped_doc)
    docs = sum(len(v) for v in pages_by_type.values())
    profile = {
        "about": "Aggregate shape of one real docket (counts only). Made by profile_from_docket.py.",
        "documents": docs,
        "pages": total_pages,
        "types": {
            t: {"count": len(v), "pages": dict(sorted(Counter(v).items()))}
            for t, v in sorted(pages_by_type.items())
        },
        "share": {
            "stamped_documents": round(flags["stamped_documents"] / max(docs, 1), 3),
            "page_of_pages": round(flags["page_of_pages"] / max(total_pages, 1), 3),
            "form_footer_pages": round(flags["form_footer_pages"] / max(total_pages, 1), 3),
            "textless_pages": round(flags["textless_pages"] / max(total_pages, 1), 3),
        },
    }
    with open(out, "w") as fh:
        json.dump(profile, fh, indent=2)
        fh.write("\n")
    print(f"wrote {out}: {docs} documents, {total_pages} pages")


if __name__ == "__main__":
    main()
