# NORA Foundation marketing site

The static site for norafoundation.io: eight pages of plain HTML and CSS, no
framework, no tracking. The only script is the sign-up form check on
`alpha.html`.

| Path | What it is |
| --- | --- |
| `pages.py` | The copy: one entry per page (file, title, description, body HTML) |
| `build.py` | Wraps each page in the shared header and footer and writes the site |
| `static/` | `site.css`, `icon.svg` and the self-hosted fonts, copied as is |
| `DECISIONS.md` | Choices still to confirm before the site goes public |

## Build

```bash
python3 website/build.py            # writes website/dist/ (gitignored)
python3 website/build.py OUT --preview   # adds the preview bar and decisions.html
```

Python 3.9 or later, standard library only. Open `website/dist/index.html`
in a browser to check it.

## Deploy

Not deployed. The Cloudflare Worker `norafoundation-home` is parked behind
Access with the older home page, and the public deploy is paused until the
decisions in `DECISIONS.md` are settled. Nothing in this folder touches DNS,
Access or the Worker.

## Fonts

`static/fonts/` holds the Latin subsets of EB Garamond and Inter, both under
the SIL Open Font License 1.1.
