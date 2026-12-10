#!/usr/bin/env python3
"""Second-pass OCR with PaddleOCR on the first pages of a PDF.

Run by backend/src/lib/ocrSecondPass.ts when a case document's OCR text does
not show the case's own number as printed. Not installed in the default
image: an operator who wants it installs `paddleocr` (3.x) and `pypdfium2`
into a Python environment and points PDF_OCR_SECOND_PASS_PYTHON at it.

Usage: ocr_second_pass.py <pdf> <max_pages>
Prints one JSON object to stdout: {"pages": [{"text": str, "confidence": float}]}
Exit codes: 0 ok, 2 unreadable PDF, 3 PaddleOCR not installed.
"""

import json
import os
import sys

DPI = 300


def lines_from_result(result):
    """Group recognised boxes into lines: by box top, then left to right."""
    items = sorted(
        zip(result["rec_boxes"], result["rec_texts"], result["rec_scores"]),
        key=lambda item: (round(float(item[0][1]) / 25), float(item[0][0])),
    )
    lines, line, line_y, scores = [], [], None, []
    for box, text, score in items:
        y = round(float(box[1]) / 25)
        if line_y is not None and y != line_y:
            lines.append(" ".join(line))
            line = []
        line_y = y
        line.append(text)
        scores.append(float(score))
    if line:
        lines.append(" ".join(line))
    return "\n".join(lines), scores


def main():
    if len(sys.argv) != 3:
        print("usage: ocr_second_pass.py <pdf> <max_pages>", file=sys.stderr)
        return 64
    pdf_path, max_pages = sys.argv[1], max(1, int(sys.argv[2]))
    # Models are fetched from the configured mirror only; skip the startup
    # probe of every model host.
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    try:
        import numpy
        import pypdfium2
        from paddleocr import PaddleOCR
    except ImportError as error:
        print(f"paddleocr is not installed: {error.name}", file=sys.stderr)
        return 3
    try:
        document = pypdfium2.PdfDocument(pdf_path)
    except Exception:  # pypdfium2 raises its own PdfiumError
        print("unreadable pdf", file=sys.stderr)
        return 2

    ocr = PaddleOCR(
        lang="en",
        use_doc_orientation_classify=True,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        # The oneDNN path crashes on some CPUs with PaddlePaddle 3.x.
        enable_mkldnn=False,
    )
    pages = []
    for index in range(min(len(document), max_pages)):
        image = document[index].render(scale=DPI / 72).to_pil().convert("RGB")
        bgr = numpy.asarray(image)[:, :, ::-1]
        texts, scores = [], []
        for result in ocr.predict(bgr):
            text, page_scores = lines_from_result(result)
            texts.append(text)
            scores.extend(page_scores)
        pages.append({
            "text": "\n".join(texts),
            "confidence": sum(scores) / len(scores) if scores else 0.0,
        })
    json.dump({"pages": pages}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
