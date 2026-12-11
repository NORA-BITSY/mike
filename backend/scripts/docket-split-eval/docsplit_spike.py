#!/usr/bin/env python3
"""Spike: score the open-weight page-stream splitter doc-split-v1 on labelled
streams, alone and as the step after mike's rules.

  python3 -I docsplit_spike.py --model-dir <doc-split-v1 dir> --labels <labels.jsonl> \
      --src <source PDFs dir> --rules-dev <pred.json> --rules-test <pred.json> \
      [--strip-fraction 0.5] [--out <summary.json>]

doc-split-v1 (Hugging Face nutrientdocs/doc-split-v1, Apache-2.0) is three
ONNX files (~0.95 GB) run on CPU with onnxruntime: an image tower and a text
tower embed each page, and a head scores every page as a document start. It
runs on this machine and sends nothing anywhere.

--rules-* are mike's TS splitter predictions for the same labels, split and
--strip-fraction (scripts/docket-split-eval.ts --split dev|test). Variants
scored:
  rules      the TS rules alone
  docsplit   the model alone (a page starts a document when its calibrated
             confidence >= tau)
  hybrid     the rules, plus a cut wherever the model says so on a pair the
             e-filing stamps do not decide (the stamps keep the last word, as
             in splitter.ts)
tau is chosen on the dev split (best boundary F1 among those with recall
>= 0.97, else best F1) and reported on the test split.

Stamped pages are stripped of their e-filing stamp in the text and blanked in
the image, for the documents --strip-fraction picks (same crc32 rule as the
harness). Page embeddings are cached per source page, so each page is
embedded once per variant.

Requires onnxruntime, tokenizers, pypdfium2, pypdf, numpy, Pillow.
"""
import argparse, json, os, re, sys, time, zlib

import numpy as np
import onnxruntime as ort
import pypdfium2 as pdfium
from tokenizers import Tokenizer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

RX_STAMP_LINE = re.compile(r"Case\s+\d{4}\s?[A-Z]{2}\s?\d{6}|Document\s+\d+\s+(Filed|Scanned)|^\s*FILED\s*$|CLERK OF CIRCUIT COURT", re.I | re.M)
RX_DOCNO = re.compile(r"Case\s+\d{4}\s?[A-Z]{2}\s?\d{6}.{0,40}?Document\s+(\d+)", re.I | re.S)
CAL = (0.516, -0.402, -0.155)  # beta calibration from the model card


def load_labels(path):
    return [json.loads(l) for l in open(path) if l.strip()]


def stripped_sources(labels, fraction, seed="1"):
    out = set()
    for s in labels:
        for d in s["docs"]:
            h = zlib.crc32((os.path.basename(d["source"]) + seed).encode()) % 1000 / 1000
            if h < fraction:
                out.add(d["source"])
    return out


class Embedder:
    def __init__(self, model_dir):
        opt = ort.SessionOptions(); opt.intra_op_num_threads = os.cpu_count() or 2
        p = ["CPUExecutionProvider"]
        self.img = ort.InferenceSession(f"{model_dir}/image_model.onnx", opt, providers=p)
        self.txt = ort.InferenceSession(f"{model_dir}/text_model.onnx", opt, providers=p)
        self.head = ort.InferenceSession(f"{model_dir}/head.onnx", opt, providers=p)
        self.crf = json.load(open(f"{model_dir}/crf.json"))
        self.tok = Tokenizer.from_file(f"{model_dir}/tokenizer.json")
        self.tok.enable_truncation(512)
        self.tok.enable_padding()

    def page(self, image, text):
        arr = (np.asarray(image.convert("RGB").resize((512, 512)), np.float32) / 255 - 0.5) / 0.5
        vi = self.img.run(["image_embed"], {"pixel_values": arr.transpose(2, 0, 1)[None]})[0][0]
        enc = self.tok.encode("query: " + (text or " "))
        vt = self.txt.run(["text_embed"], {"input_ids": np.array([enc.ids], np.int64),
                                           "attention_mask": np.array([enc.attention_mask], np.int64)})[0][0]
        gate = 1.0 if text and text.strip() else 0.0
        return vi, vt * gate, gate

    def stream_conf(self, pages):
        vi = np.stack([p[0] for p in pages])[None].astype(np.float32)
        vt = np.stack([p[1] for p in pages])[None].astype(np.float32)
        g = np.array([[p[2] for p in pages]], np.float32)
        bl = self.head.run(["boundary_logit"], {"v_img": vi, "v_txt": vt, "gate": g,
                                                "mask": np.ones_like(g)})[0][0]
        bl[0] = 30.0
        conf = marginals(bl, self.crf)
        p = np.clip(conf, 1e-6, 1 - 1e-6)
        a, b, c = CAL
        return 1 / (1 + np.exp(-(a * np.log(p) + b * np.log(1 - p) + c)))


def _lse(x, ax):
    m = x.max(ax, keepdims=True)
    return (m + np.log(np.exp(x - m).sum(ax, keepdims=True))).squeeze(ax)


def marginals(bl, crf):
    T, s, e_ = (np.asarray(crf[k]) for k in ("trans", "start", "end"))
    N = len(bl); e = np.stack([np.zeros(N), bl], 1); a = np.zeros((N, 2)); a[0] = s + e[0]
    for t in range(1, N):
        a[t] = _lse(a[t - 1][:, None] + T, 0) + e[t]
    b = np.zeros((N, 2)); b[N - 1] = e_
    for t in range(N - 2, -1, -1):
        b[t] = _lse(T + (e[t + 1] + b[t + 1])[None, :], 1)
    m = a + b; m -= m.max(1, keepdims=True); p = np.exp(m)
    return (p / p.sum(1, keepdims=True))[:, 1]


def source_pages(path, strip):
    """(image, text) per page; stamp text removed and stamp boxes blanked when strip."""
    from PIL import ImageDraw
    pdf = pdfium.PdfDocument(path)
    out = []
    for page in pdf:
        w, h = page.get_size()
        tp = page.get_textpage()
        text = tp.get_text_range()
        img = page.render(scale=1).to_pil()
        if strip:
            text = "\n".join(l for l in text.splitlines() if not RX_STAMP_LINE.search(l))
            d = ImageDraw.Draw(img)
            for i in range(tp.count_rects()):
                l, b, r, t = tp.get_rect(i)
                if RX_STAMP_LINE.search(tp.get_text_bounded(l, b, r, t)):
                    d.rectangle([l - 2, h - t - 2, r + 2, h - b + 2], fill="white")
        out.append((img, text))
    return out


def prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else 1.0
    r = tp / (tp + fn) if tp + fn else 1.0
    return p, r, (2 * p * r / (p + r) if p + r else 0.0)


def score(labels, preds):
    tp = fp = fn = 0
    for s in labels:
        g = set(s["boundaries"]) - {0}
        p = {x for x in preds.get(s["stream"], [0]) if 0 < x < s["pages"]}
        tp += len(g & p); fp += len(p - g); fn += len(g - p)
    return prf(tp, fp, fn)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model-dir", required=True); ap.add_argument("--labels", required=True)
    ap.add_argument("--src", required=True); ap.add_argument("--rules-dev", required=True)
    ap.add_argument("--rules-test", required=True); ap.add_argument("--strip-fraction", type=float, default=0.5)
    ap.add_argument("--out")
    a = ap.parse_args()
    labels = load_labels(a.labels)
    strip = stripped_sources(labels, a.strip_fraction)
    t0 = time.time()
    emb = Embedder(a.model_dir)
    cache, n_pages = {}, 0
    def pages_of(src):
        if src not in cache:
            cache[src] = [emb.page(i, t) for i, t in source_pages(os.path.join(a.src, src), src in strip)]
        return cache[src]
    conf, texts = {}, {}
    for s in labels:
        pages, tx = [], []
        for d in s["docs"]:
            pages += pages_of(d["source"])
        conf[s["stream"]] = emb.stream_conf(pages)
    n_pages = sum(len(v) for v in cache.values())
    secs = time.time() - t0
    # stamp-decided pairs: both pages show an e-filing docket number after stripping
    stamped = {}
    for s in labels:
        flags = []
        for d in s["docs"]:
            has = d["source"] not in strip
            flags += [has] * (d["end"] - d["start"] + 1)
        stamped[s["stream"]] = flags
    rules = {"dev": json.load(open(a.rules_dev)), "test": json.load(open(a.rules_test))}
    by_split = {sp: [s for s in labels if s["split"] == sp] for sp in ("dev", "test")}

    def variant(name, sp, tau):
        out = {}
        for s in by_split[sp]:
            c = conf[s["stream"]]
            model = {i for i in range(1, s["pages"]) if c[i] >= tau}
            r = set(rules[sp].get(s["stream"], [0]))
            if name == "docsplit":
                out[s["stream"]] = sorted({0} | model)
            else:
                st = stamped[s["stream"]]
                open_pairs = {i for i in range(1, s["pages"]) if not (st[i - 1] and st[i])}
                out[s["stream"]] = sorted(r | (model & open_pairs))
        return out

    taus = [round(x, 2) for x in np.arange(0.05, 1.0, 0.05)]
    summary = {"pages_embedded": n_pages, "seconds": round(secs, 1),
               "seconds_per_page": round(secs / max(n_pages, 1), 3), "strip_fraction": a.strip_fraction}
    p, r, f = score(by_split["test"], rules["test"])
    summary["rules"] = {"test": {"precision": round(p, 3), "recall": round(r, 3), "f1": round(f, 3)}}
    for name in ("docsplit", "hybrid"):
        dev = [(t, *score(by_split["dev"], variant(name, "dev", t))) for t in taus]
        ok = [d for d in dev if d[2] >= 0.97]
        best = max(ok or dev, key=lambda d: d[3])
        p, r, f = score(by_split["test"], variant(name, "test", best[0]))
        summary[name] = {"tau_from_dev": best[0], "dev": {"precision": round(best[1], 3), "recall": round(best[2], 3)},
                         "test": {"precision": round(p, 3), "recall": round(r, 3), "f1": round(f, 3)},
                         "test_sweep": {str(t): [round(x, 3) for x in score(by_split["test"], variant(name, "test", t))[:2]]
                                        for t in (0.3, 0.5, 0.7, 0.9)}}
    text = json.dumps(summary, indent=2)
    print(text)
    if a.out:
        open(a.out, "w").write(text + "\n")


if __name__ == "__main__":
    main()
