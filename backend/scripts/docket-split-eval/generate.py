#!/usr/bin/env python3
"""Build a made-up docket and labelled page streams for the splitter eval.

  python3 -I generate.py --out <dir> [--profile profile.json] [--seed 7]
      [--documents 276] [--scanned-share 0] [--passes 3] [--test-share 0.3]

Everything it writes is fictional: case 2099JC000451, the child "J.D.",
"Jane Q. Sample", Lakeshore County, form numbers in the 9000s. profile.json
(beside this file) supplies only counts: how many documents of each type and
how many pages each has, taken from a real docket by profile_from_docket.py.

It imitates what made the real docket hard to split:
  - the clerk's e-filing stamp on every page ("Case ... Document N Filed
    MM-DD-YYYY Page x of n"); the eval strips it from a share of documents
  - exhibits attached inside a filing (same document) and exhibits filed as
    their own docket entry (separate documents)
  - filings that attach a copy of an earlier stamped filing, so a page carries
    two stamps
  - multi-page court forms with a form footer, proposed orders beside signed
    orders, two-page briefs that look complete, blank continuation pages
  - optionally, scanned pages with no text layer (--scanned-share)

Writes <out>/sources/<type>_<docket no>.pdf, <out>/streams/<stream>.pdf and
<out>/labels.jsonl in the harness format (splitter-test-set):
  {"stream": "s0001", "split": "test", "pages": 14, "boundaries": [0, 3, 9],
   "docs": [{"source": "order_0012.pdf", "type": "order", "start": 0, "end": 2}]}

Requires reportlab and pypdf; Pillow for --scanned-share. Same seed, same
output.
"""
import argparse, io, json, os, random

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

CASE = "2099JC000451"
COUNTY = "LAKESHORE COUNTY"
CHILD = "J.D."
PARENT = "Jane Q. Sample"
PEOPLE = ["Jane Q. Sample", "Alex R. Placeholder", "Morgan T. Example", "Casey L. Fictional",
          "Jordan P. Testcase", "Riley M. Madeup"]
AGENCY = "Lakeshore County Department of Human Services (fictional)"

# type: (titles, caption on page 1, court form footer share, signed by court)
TYPES = {
    "order": (["ORDER FOR TEMPORARY PHYSICAL CUSTODY", "PERMANENCY HEARING ORDER",
               "ORDER ON MOTION TO COMPEL", "DISPOSITIONAL ORDER", "ORDER FOR GAL FEES"], True, 0.7, True),
    "proposedorder": (["PROPOSED ORDER ON MOTION TO COMPEL", "PROPOSED DISPOSITIONAL ORDER",
                       "PROPOSED ORDER GRANTING STAY"], True, 0.5, False),
    "motion": (["MOTION TO MODIFY DISPOSITIONAL ORDER", "MOTION FOR FINDING OF LACK OF REASONABLE EFFORTS",
                "MOTION TO STAY PROCEEDINGS", "REQUEST TO APPEAR REMOTELY", "OBJECTION TO FEES"], True, 0.1, False),
    "notice": (["NOTICE OF HEARING", "NOTICE OF CHANGE IN PLACEMENT", "NOTICE OF APPEAL",
                "NOTICE OF INTENT TO PURSUE POSTDISPOSITION RELIEF"], True, 0.6, False),
    "petition": (["PETITION FOR PROTECTION OR SERVICES", "PETITION FOR WAIVER OF FEES"], True, 0.4, False),
    "brief": (["RESPONSE TO MOTION", "REPLY IN SUPPORT OF MOTION", "STATEMENT ON TRANSCRIPT",
               "SUPPLEMENTAL BRIEF"], True, 0.2, False),
    "report": (["COURT REPORT", "PERMANENCY PLAN", "DISPOSITIONAL REPORT"], True, 0.3, False),
    "declaration": (["DECLARATION OF PARENT", "AFFIDAVIT OF SERVICE"], True, 0.0, False),
    "transcript": (["TRANSCRIPT OF PROCEEDINGS"], True, 0.0, False),
    "letter": (["CORRESPONDENCE"], False, 0.0, False),
    "invoice": (["INVOICE FOR GUARDIAN AD LITEM FEES"], False, 0.0, False),
    "efiling": (["ELECTRONIC FILING NOTICE"], False, 0.0, False),
    "exhibit": (["EXHIBIT A", "EXHIBIT B", "APPENDIX OF EXHIBITS"], False, 0.0, False),
    "other": (["MEMO", "CERTIFICATE OF SERVICE", "JUVENILE COURT RECORD ENTRIES"], False, 0.2, False),
}
FILLER = [
    "The agency reports on the conditions set by the court and the services offered during the period.",
    "Visits occurred as scheduled except where noted in the attached log.",
    "The parties were advised of the next hearing date and the right to be heard.",
    "The parent asks the court to find that reasonable efforts were not made.",
    "The guardian ad litem reviewed the file and spoke with the placement provider.",
    "Each condition is listed below with the support offered and the barrier reported.",
    "The court took the matter under advisement and will issue a written decision.",
]
DEFAULT_PROFILE = {"types": {t: {"count": 10, "pages": {"1": 4, "2": 3, "3": 2, "6": 1}} for t in TYPES}}


def pick_pages(rng, dist):
    pages, weights = zip(*((int(k), v) for k, v in dist.items()))
    return rng.choices(pages, weights=weights)[0]


def plan_docket(rng, profile, n_docs):
    types = profile["types"]
    names = [t for t in types if t in TYPES] or list(TYPES)
    weights = [types[t]["count"] for t in names]
    docs = []
    for i in range(n_docs):
        t = rng.choices(names, weights=weights)[0]
        n = pick_pages(rng, types[t]["pages"])
        docs.append({"docno": i + 1, "type": t, "pages": n,
                     "date": f"{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}-2099"})
    return docs


def stamp_lines(doc, page, total, docno=None, date=None):
    return [f"Case {CASE}      Document {docno or doc['docno']}      Filed {date or doc['date']}      "
            f"Page {page} of {total}"]


def text_page_lines(rng, doc, p, earlier):
    """Lines of page p (0-based) of doc, top to bottom, and whether to draw
    a second stamp (a copy of an earlier filing attached here)."""
    titles, caption, form_share, signed = TYPES[doc["type"]]
    n = doc["pages"]
    lines, extra_stamp = [], None
    attach_from = doc.get("attach_from")  # first page of attachments inside this filing
    if p == 0:
        if caption:
            lines += [f"STATE OF WISCONSIN, CIRCUIT COURT, {COUNTY}",
                      f"IN THE INTEREST OF {CHILD}, a person under the age of 18",
                      f"Case No. {CASE}", ""]
        lines += [doc["title"], ""]
        if doc["type"] == "letter":
            lines += [f"Dear {rng.choice(PEOPLE)},", ""]
        if doc["type"] == "invoice":
            lines += ["Hours  Description  Amount", "2.0  Review of file  $140.00", ""]
    elif attach_from is not None and p >= attach_from:
        if p == attach_from:
            lines += [f"EXHIBIT {chr(65 + rng.randint(0, 5))}", ""]
            if earlier and rng.random() < 0.5:
                prev = rng.choice(earlier)
                extra_stamp = (prev["docno"], prev["date"])
                lines += [f"STATE OF WISCONSIN, CIRCUIT COURT, {COUNTY}", prev["title"], ""]
    if doc.get("blank_page") == p:
        lines += ["This page intentionally left blank."]
    else:
        lines += [rng.choice(FILLER) for _ in range(rng.randint(3, 12))]
    last_own = (attach_from - 1) if attach_from is not None else n - 1
    if p == last_own:
        if signed:
            lines += ["", "BY THE COURT:", "Electronically signed by Hon. Pat Q. Placeholder",
                      "Circuit Court Judge", f"DATE SIGNED: March {rng.randint(1, 28)}, 2099"]
        elif doc["type"] not in ("efiling", "exhibit", "invoice"):
            lines += ["", f"Dated this {rng.randint(1, 28)} day of March, 2099.", f"Signed: {PARENT}"]
    footer = None
    if doc.get("form"):
        footer = f"{doc['form']}, 01/99  {doc['title'].title()}"
    return lines, extra_stamp, footer


def draw_text_page(c, lines, stamps, footer):
    c.setFont("Helvetica", 7)
    for k, s in enumerate(stamps):
        c.drawString(40, 772 - 9 * k, s)
    y = 730
    for ln in lines:
        if ln.isupper() and ln:
            c.setFont("Helvetica-Bold", 11)
        else:
            c.setFont("Helvetica", 10)
        words, cur = ln.split(), ""
        for w in words:
            if len(cur) + len(w) > 92:
                c.drawString(72, y, cur); y -= 14; cur = ""
            cur += w + " "
        c.drawString(72, y, cur); y -= 14
        if y < 80:
            break
    if footer:
        c.setFont("Helvetica", 8)
        c.drawString(72, 40, footer)


def draw_scanned_page(c, rng, lines, stamps, footer):
    """The same page as a noisy greyscale image with no text layer."""
    from PIL import Image, ImageDraw, ImageFilter
    from reportlab.lib.utils import ImageReader
    w, h = 1275, 1650  # 150 dpi letter
    img = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(img)
    y = 40
    for s in stamps:
        d.text((80, y), s, fill=0); y += 18
    y = 140
    for ln in lines:
        d.text((150, y), ln[:110], fill=0); y += 28
        if y > h - 160:
            break
    if footer:
        d.text((150, h - 90), footer, fill=0)
    px = img.load()
    for _ in range(4000):
        px[rng.randrange(w), rng.randrange(h)] = rng.randint(0, 160)
    img = img.rotate(rng.uniform(-0.8, 0.8), fillcolor=255).filter(ImageFilter.GaussianBlur(0.4))
    buf = io.BytesIO(); img.save(buf, "PNG"); buf.seek(0)
    c.drawImage(ImageReader(buf), 0, 0, *letter)


def write_source(path, rng, doc, earlier, scanned_share):
    c = canvas.Canvas(path, pagesize=letter, invariant=1)
    n = doc["pages"]
    for p in range(n):
        lines, extra, footer = text_page_lines(rng, doc, p, earlier)
        stamps = stamp_lines(doc, p + 1, n)
        if extra:
            stamps += stamp_lines(doc, 1, rng.randint(1, 6), docno=extra[0], date=extra[1])
        if doc.get("page_of"):
            footer = ((footer + "    ") if footer else "") + f"Page {p + 1} of {n}"
        if rng.random() < scanned_share:
            draw_scanned_page(c, rng, lines, stamps, footer)
        else:
            draw_text_page(c, lines, stamps, footer)
        c.showPage()
    c.save()


def build_streams(out, rng, sources, passes, test_share, min_docs=3, max_docs=12):
    """Concatenate whole source documents into streams (harness `build`)."""
    order = sources[:]; rng.shuffle(order)
    ntest = int(round(len(order) * test_share))
    split_of = {f: ("test" if i < ntest else "dev") for i, f in enumerate(order)}
    os.makedirs(os.path.join(out, "streams"), exist_ok=True)
    sid = 0
    with open(os.path.join(out, "labels.jsonl"), "w") as lab:
        for split in ("dev", "test"):
            pool = [f for f in sources if split_of[f] == split]
            for _ in range(passes):
                rng.shuffle(pool)
                i = 0
                while i < len(pool):
                    chunk = pool[i:i + rng.randint(min_docs, max_docs)]
                    i += len(chunk)
                    sid += 1
                    name = f"s{sid:04d}"
                    w, docs, cur = PdfWriter(), [], 0
                    for f in chunk:
                        r = PdfReader(os.path.join(out, "sources", f))
                        for pg in r.pages:
                            w.add_page(pg)
                        n = len(r.pages)
                        docs.append({"source": f, "type": f.split("_")[0], "start": cur, "end": cur + n - 1})
                        cur += n
                    with open(os.path.join(out, "streams", name + ".pdf"), "wb") as fh:
                        w.write(fh)
                    lab.write(json.dumps({"stream": name, "split": split, "pages": cur,
                                          "boundaries": [d["start"] for d in docs], "docs": docs}) + "\n")
    return sid, ntest


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--profile", default=os.path.join(here, "profile.json"))
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--documents", type=int, help="default: the profile's document count")
    ap.add_argument("--scanned-share", type=float, default=0.0)
    ap.add_argument("--passes", type=int, default=3, help="streams each document appears in")
    ap.add_argument("--test-share", type=float, default=0.3)
    a = ap.parse_args()
    profile = json.load(open(a.profile)) if os.path.exists(a.profile) else DEFAULT_PROFILE
    rng = random.Random(a.seed)
    n_docs = a.documents or profile.get("documents") or 120
    docs = plan_docket(rng, profile, n_docs)
    src = os.path.join(a.out, "sources")
    os.makedirs(src, exist_ok=True)
    names = []
    for i, doc in enumerate(docs):
        titles, _, form_share, _ = TYPES[doc["type"]]
        doc["title"] = rng.choice(titles)
        if rng.random() < form_share:
            doc["form"] = f"JD-9{rng.randint(0, 999):03d}"
        doc["page_of"] = rng.random() < 0.5
        n = doc["pages"]
        # attachments inside a filing: the last pages of longer motions, briefs, declarations
        if doc["type"] in ("motion", "brief", "declaration", "other") and n >= 3 and rng.random() < 0.5:
            doc["attach_from"] = rng.randint(max(1, n // 2), n - 1)
        if n >= 3 and rng.random() < 0.1:
            doc["blank_page"] = rng.randint(1, n - 1)
        name = f"{doc['type']}_{doc['docno']:04d}.pdf"
        write_source(os.path.join(src, name), rng, doc, docs[:i], a.scanned_share)
        names.append(name)
    streams, ntest = build_streams(a.out, rng, names, a.passes, a.test_share)
    print(f"wrote {len(names)} fictional documents and {streams} streams to {a.out} "
          f"({ntest} documents held out as test)")


if __name__ == "__main__":
    main()
