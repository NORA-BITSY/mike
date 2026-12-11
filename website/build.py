#!/usr/bin/env python3
"""Build NORA site-v2: shared header/footer around each page body.
Usage: python3 website/build.py [OUT_DIR] [--preview]   (OUT_DIR defaults to website/dist)
Writes every page from pages.py, then copies website/static/ (site.css, icon.svg, fonts) beside them.
--preview adds a teal 'Preview' bar linking to decisions.html and writes decisions.html.
"""
import sys, shutil, pathlib, html as H
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from pages import PAGES, DECISIONS_HTML

args = [a for a in sys.argv[1:] if not a.startswith("--")]
out = pathlib.Path(args[0]) if args else HERE / "dist"; preview = "--preview" in sys.argv

MARK = """<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
<path id="blade" d="M40,0A4,4 0 0 1 43,-3Q95,-22 147,-3A4,4 0 0 1 150,0A4,4 0 0 1 147,3Q95,22 43,3A4,4 0 0 1 40,0Z"/>
<linearGradient id="gb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7be9eb" stop-opacity=".55"/><stop offset=".5" stop-color="#efd09a" stop-opacity=".25"/><stop offset="1" stop-color="#8bdde2" stop-opacity=".4"/></linearGradient>
<linearGradient id="gf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#071522" stop-opacity=".96"/><stop offset=".3" stop-color="#0d3542" stop-opacity=".9"/><stop offset=".7" stop-color="#050811" stop-opacity=".94"/><stop offset="1" stop-color="#102733" stop-opacity=".96"/></linearGradient>
<g id="petal"><use href="#blade" fill="url(#gf)"/><use href="#blade" fill="none" stroke="url(#gb)" stroke-width="1.2"/></g>
<symbol id="mark" viewBox="-152 -152 304 304"><g>""" + "".join(f'<use href="#petal" transform="rotate({a})"/>' for a in range(0, 360, 30)) + """</g></symbol>
</defs></svg>"""

NAV = [("how-it-works.html", "How it works"), ("who-its-for.html", "Who it's for"), ("faq.html", "FAQ"), ("about.html", "About")]

def page(slug, title, desc, search, body):
    links = "".join(f'<a href="{h}"{" aria-current=\"page\"" if h == slug else ""}>{t}</a>' for h, t in NAV)
    menu = "".join(f'<a href="{h}">{t}</a>' for h, t in NAV + [("alpha.html", "Join the alpha"), ("contact.html", "Contact")])
    pv = ('<div class="preview-bar">Preview build, not public. <a href="decisions.html">See the decisions to confirm</a></div>' if preview else "")
    full_title = "NORA One: make sense of your case" if slug == "index.html" else f"{title} · NORA One"
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{H.escape(full_title)}</title>
<meta name="description" content="{H.escape(desc)}">
<meta property="og:title" content="{H.escape(full_title)}">
<meta property="og:description" content="{H.escape(desc)}">
<meta name="theme-color" content="#050811">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="preload" href="fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="site.css">
</head>
<body>
{MARK}
<a class="skip" href="#main">Skip to content</a>
{pv}
<div class="notice-bar" role="note">NORA One is in invite-only alpha. It is not legal advice and does not replace a lawyer.</div>
<header class="top"><div class="wrap">
<a class="brand" href="index.html" aria-label="NORA One home"><svg aria-hidden="true"><use href="#mark"/></svg><span>NORA<span class="one"> One</span></span></a>
<nav class="main" aria-label="Main">{links}</nav>
<details class="menu"><summary aria-label="Menu">Menu</summary><div>{menu}</div></details>
<a class="btn small" href="alpha.html">Join the alpha</a>
</div></header>
<main id="main">
{body}
</main>
<footer class="foot"><div class="wrap">
<span class="line">Clarity through evidence.</span>
<p style="margin:0">NORA One is a self-help tool in alpha, made by the NORA Foundation project. It is not legal advice and does not replace a lawyer. NORA Foundation is not a law firm, a court or an emergency service.</p>
<nav aria-label="Footer"><a href="alpha.html">Join the alpha</a><a href="faq.html">FAQ</a><a href="privacy.html">Privacy (draft)</a><a href="about.html">About</a><a href="contact.html">Contact</a></nav>
<span>norafoundation.io</span>
</div></footer>
</body>
</html>
"""

out.mkdir(parents=True, exist_ok=True)
shutil.copytree(HERE / "static", out, dirs_exist_ok=True)
for slug, title, desc, search, body in PAGES:
    (out / slug).write_text(page(slug, title, desc, search, body))
if preview:
    (out / "decisions.html").write_text(page("decisions.html", "Decisions to confirm", "Preview notes for the NORA site.", "Preview notes listing the choices made while building the NORA One marketing site, each with the alternative and how to flip it. Same dark teal and gold look as the site.", DECISIONS_HTML))
print("built", len(PAGES) + preview, "pages into", out)
