# NORA site-v2: decisions to confirm (11 Dec 2026)

Static HTML/CSS, one file per page, shared `site.css`, self-hosted fonts from home-v1. Only JS: the sign-up form check.
Pages: index, how-it-works, who-its-for, faq, alpha, privacy (draft), about, contact.
Source: `pages.py` (copy) and `build.py`; static files in `static/`. Rebuild: `python3 website/build.py` (writes `website/dist/`; add `--preview` for the teal preview bar and decisions.html).
Each choice below is marked in the HTML with a `<!-- DECISION n -->` comment.

1. **Hero title**: "Make sense of your case." (plan's pick). Alternative "Clarity through evidence." is the footer line.
2. **Sign-ups**: the form posts nowhere (`SIGNUP.live = false` in alpha.html). It validates, then says nothing was sent and to email instead. Later: Worker route to Cloudflare D1 + email to Pat; set `live: true` and the endpoint.
3. **AAPSL**: left off the site.
4. **Situations shown**: housing, family, child welfare, debt and consumer, civil and small claims, and school, benefits and agencies, as sections of `who-its-for.html`, plus "Something else" for every other area. NORA One is for every practice area (`docs/nora-product-scope.md`); these are examples, not a limit.
5. **Contact address**: `hello@norafoundation.io` is a placeholder. Confirm it exists in iCloud mail.

Claims kept out (per explainer): no "secure/encrypted", no "human-reviewed", no accuracy numbers, no semantic search (search page says word-for-word only; search by meaning is draft PR 17), no nonprofit/charity/tax-deductible, no donation ask (hidden placeholder comment on home), no launch date. Rule-based checks stated as Wisconsin CHIPS only and still being verified.

Before public: lawyer review of privacy + disclaimer; fill the "To confirm" items on privacy.html; confirm docket loading is on for alpha users; Pat's go-ahead to unpark the Worker. Nothing deployed; DNS, Access and the Worker untouched.

## Copy update (11 Dec 2026)

`how-it-works.html` and the FAQ now match the app as built on the integration branch:

- Search by meaning: "built but switched off in the alpha". It runs on NORA's own server (`NORA_SEARCH_EMBEDDINGS=local`), so no text goes to another company for it. Change to "available" only once it is switched on for alpha users.
- Case types: the six choices are listed; rule checks still Wisconsin CHIPS only.
- "Being added" (built, tested locally, not in the alpha): timeline and proof report, records requests, court record status, quote-checked findings with the sealed export, possible copies and the Dropbox import preview. Move each out of "Being added" only when it is deployed to the alpha and has a screen (record status, findings and possible copies are backend only today).
- Not claimed: anything about AI models reading case text (the enrichment model pass is off and needs a no-training provider key first), accuracy numbers, or rules for places other than Wisconsin.
