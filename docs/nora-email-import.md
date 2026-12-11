# NORA: importing emails into a case (design only, not built)

Phase E of the litigation-repo convergence plan asked for email import of
case documents **only if it is simple and privacy-safe**. It is neither yet,
so this records the design and the reasons, and nothing is built.

## What litdb-platform did

`litdb_connectors` read `.eml` files, `.mbox` archives and IMAP mailboxes,
pulled out headers, bodies and attachments, and flagged likely privileged
messages (attorney addresses, "privileged" in the subject) before anything
was indexed.

## Why it is not simple here

1. **The record is PDFs.** A case document in mike is a PDF with pages
   (`nora_case_documents.source in ('upload', 'dropbox')`, PDF only), and
   search, enrichment, proof and the report all cite a page. An email has to
   become a PDF first. The backend has no PDF writer (no pdf-lib or
   pdfkit), and LibreOffice is the only converter.
2. **Rendering an HTML email can leak.** Converting HTML with LibreOffice
   can fetch remote images, which tells the sender (often the agency on the
   other side) that the message was opened, when, and from which server.
   Every remote reference would have to be stripped first, and that needs a
   sanitiser we would have to trust.
3. **Mailbox access is a credential.** IMAP or a Gmail/Outlook connection
   means holding a token that reads everything in the person's mailbox, far
   beyond one case. That is the opposite of the case-scoped design, and the
   privacy page would have to say so.
4. **Emails carry other people's data.** Headers list caseworkers,
   relatives, sometimes the child's school. Shared by default would publish
   all of it to every side.
5. **Attachments nest.** A message can carry PDFs, images, Word files and
   other messages; each needs its own filing decision.

## A safe first version, when wanted (about 3–4 days)

- **Upload only.** The person drops `.eml` files they saved themselves. No
  mailbox connection, no stored mail credentials, ever, in this version.
- **Parse on the server** with one small, maintained MIT parser
  (`postal-mime` or `mailparser`; licence checked before adding).
- **Text, not HTML.** Use the `text/plain` part; if there is only HTML,
  turn it into text with every tag dropped. No remote fetches at any point.
- **Render our own PDF**: a header block (From, To, Cc, Date, Subject) and
  the body, with pdf-lib (MIT), so pages exist for citing. The original
  `.eml` bytes are kept beside it as the source file, with their hash.
- **Attachments:** PDF attachments become their own case documents, linked
  to the email by a `record_event`-style entry; other types are listed on
  the email's PDF but not filed until the person uploads them.
- **Private by default.** Filed to the uploader's side only; sharing is the
  same explicit step as for any document.
- **Dedupe** on the hash of the raw message (and Message-ID), reusing the
  ingest-hygiene source table.
- **Schema:** one migration adding `'email'` to
  `nora_case_documents_source_check` and a `document_type` of `email`.

## Decisions for Pat

1. Build the upload-only version now, or wait until someone asks for it?
2. Should an email ever be shareable to other sides, or stay private only?
3. Is a mailbox connection (Gmail, Outlook) ever in scope? Recommendation:
   no; ask people to save the emails they need as files.
