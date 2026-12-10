import type { Metadata } from "next";
import Link from "next/link";
import { SiteLogo } from "@/app/components/site-logo";
import { ResearchWorkbenchNotice } from "@/app/components/shared/ResearchWorkbenchNotice";

// Public: no sign-in, no client state. Every statement below describes what
// the code does today (docs/cases.md, backend/src/lib/integrations/dropbox.ts,
// backend/src/lib/ocr.ts, backend/src/modules/cases/cases.audit.ts). Anything
// the code cannot answer, such as who operates the service or how long data
// is kept, is shown as a bracketed TODO for the operator to fill in, never
// guessed.

export const metadata: Metadata = {
    title: "Privacy policy — NORA One",
    description:
        "How NORA One handles the people, case records and documents in a shared child-welfare case workspace.",
    alternates: { canonical: "/privacy" },
};

const PRIVACY_LAST_UPDATED = "December 10, 2026";

function Todo({ children }: { children: React.ReactNode }) {
    return (
        <span className="rounded-sm bg-amber-50 px-1 font-medium text-amber-900">
            [TODO: {children}]
        </span>
    );
}

function Section({
    id,
    title,
    children,
}: {
    id: string;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <section aria-labelledby={id} className="space-y-3">
            <h2
                id={id}
                className="pt-4 text-xl font-medium font-serif text-gray-950"
            >
                {title}
            </h2>
            {children}
        </section>
    );
}

export default function PrivacyPage() {
    return (
        <div className="min-h-dvh bg-gray-50/80 px-6 pb-16 pt-10">
            <div className="mx-auto flex max-w-2xl flex-col gap-8">
                <div className="flex justify-center">
                    <SiteLogo size="lg" asLink />
                </div>
                <main className="space-y-4 text-[0.9375rem] leading-relaxed text-gray-700">
                    <header className="space-y-2">
                        <h1 className="text-3xl font-medium font-serif text-gray-950">
                            Privacy policy
                        </h1>
                        <p className="text-sm text-gray-500">
                            Last updated {PRIVACY_LAST_UPDATED}
                        </p>
                    </header>

                    <p>
                        NORA One is a shared workspace for child-welfare cases.
                        Parents, agencies, attorneys, advocates and courts can
                        work from one case record, and each of them also has a
                        private space the others cannot see. This page explains,
                        in plain language, what NORA One keeps about you, who can
                        see it, and what you can do about it.
                    </p>
                    <p>
                        NORA One is run by <Todo>legal name of the operator</Todo>
                        . If you have a question about this policy or your
                        information, contact <Todo>privacy contact email</Todo>.
                    </p>
                    <p>
                        NORA One is an educational and self-help research
                        workbench. It is not a law firm and does not give legal
                        advice.
                    </p>

                    <Section id="what-we-keep" title="What we keep">
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                <strong>Your account.</strong> Your email address,
                                your name if you give one, and how you sign in
                                (password, Google, or your organization&apos;s
                                single sign-on).
                            </li>
                            <li>
                                <strong>Cases you join.</strong> The case title,
                                case number and jurisdiction; the sides of the
                                case (for example &ldquo;Father&rdquo;,
                                &ldquo;Department&rdquo;, &ldquo;Guardian ad
                                litem&rdquo;, &ldquo;Court&rdquo;); who is on each
                                side and in what role; and invitations, which are
                                addressed by email.
                            </li>
                            <li>
                                <strong>What you write in a case.</strong>{" "}
                                Entries, responses to other sides&apos; entries
                                (confirm, dispute or comment), and the case
                                tracking you add, such as orders, requirements,
                                visits, barriers and assistance.
                            </li>
                            <li>
                                <strong>Documents you file.</strong> The file as
                                you uploaded it, a searchable copy if we had to
                                read scanned pages (see &ldquo;Documents&rdquo;
                                below), the text of the document, its page count
                                and a fingerprint (a SHA-256 hash) that shows the
                                file has not changed.
                            </li>
                            <li>
                                <strong>Your Dropbox connection</strong>, if you
                                choose to connect one (see &ldquo;Dropbox&rdquo;
                                below).
                            </li>
                            <li>
                                <strong>An activity log</strong> of the actions
                                you take (see &ldquo;Activity log&rdquo; below).
                            </li>
                        </ul>
                        <p>
                            Case records are often about children and families,
                            so they can include sensitive information about people
                            who do not have an account. Please file only what the
                            case needs.
                        </p>
                    </Section>

                    <Section id="who-can-see" title="Who can see what in a case">
                        <p>
                            Every entry and every document in a case is one of two
                            kinds, and you choose which when you add it:
                        </p>
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                <strong>Shared:</strong> every side of the case
                                can read it.
                            </li>
                            <li>
                                <strong>Private to your side:</strong> only the
                                people on your side can read it. Other sides
                                cannot see it, cannot respond to it, and are not
                                told it exists.
                            </li>
                        </ul>
                        <p>
                            A person can be on only one side of a case. Two
                            parents are two separate sides, so one parent&apos;s
                            private material is not visible to the other. Once a
                            side has members, only that side&apos;s own admins can
                            add people to it, and nobody is added to a case
                            without accepting an invitation sent to a confirmed
                            email address. Someone who is
                            removed from a case, or leaves it, can no longer read
                            any of it.
                        </p>
                        <p>
                            These rules are enforced by the database itself, not
                            only by the app&apos;s screens.
                        </p>
                        <p>
                            The case record is meant to be a lasting, honest
                            record, so it is append-only. You cannot silently edit
                            or delete what your side has said or filed. You can
                            withdraw an entry or a document, and it stays in the
                            record marked as withdrawn; you can correct an entry
                            by adding a new one that replaces it. A filed document
                            cannot be deleted while the case exists.
                        </p>
                        <p>
                            The people who run NORA One have technical access to
                            the systems that store this information.{" "}
                            <Todo>
                                describe when operators may look at case data
                                (for example, support requests or legal
                                obligations) and who is allowed to
                            </Todo>
                        </p>
                    </Section>

                    <Section id="documents" title="Documents and text recognition">
                        <p>
                            When you upload a PDF that has scanned pages with no
                            text, NORA One reads those pages with optical
                            character recognition (OCR) so they can be searched.
                            OCR runs on NORA One&apos;s own servers, using the
                            open-source OCRmyPDF and Tesseract tools; your
                            document is not sent to an outside OCR service. The
                            file you uploaded is kept unchanged as the file of
                            record, and the searchable copy is kept beside it.
                        </p>
                        <p>
                            Each filing is also checked for whether the
                            case&apos;s own case number appears in the document,
                            to catch documents filed in the wrong case. This check
                            also runs on our servers.
                        </p>
                        <p>
                            Case documents and case records are not sent to AI
                            models by the case workspace. Other parts of NORA One,
                            such as the research assistant, do send the text you
                            give them to the AI model provider you or your
                            organization selected, in order to answer.{" "}
                            <Todo>
                                list the AI model providers this deployment uses
                                and link to their data terms
                            </Todo>
                        </p>
                    </Section>

                    <Section id="dropbox" title="Dropbox">
                        <p>
                            Connecting Dropbox is optional, and each person
                            connects their own account. It lets you pick files in
                            your Dropbox and import copies of them into a case.
                        </p>
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                NORA One asks Dropbox only for permission to see
                                your file and folder names (
                                <code>files.metadata.read</code>) and to read
                                file contents (<code>files.content.read</code>).
                                It cannot create, change, move, share or delete
                                anything in your Dropbox.
                            </li>
                            <li>
                                It lists your folders when you browse them, and
                                downloads only the files you choose to import.
                                Each imported file becomes a document in the case,
                                shared or private to your side, as you choose. The
                                rest of your Dropbox is not copied.
                            </li>
                            <li>
                                The keys Dropbox gives us for your account are
                                stored encrypted (AES-256-GCM) and are never shown
                                to anyone, including other people on your case.
                            </li>
                            <li>
                                You can disconnect at any time. Disconnecting
                                deletes the stored keys and asks Dropbox to cancel
                                them. You can also remove NORA One from the
                                connected apps in your Dropbox settings. Files you
                                already imported stay in the case, because the
                                case record is append-only.
                            </li>
                        </ul>
                    </Section>

                    <Section id="activity-log" title="Activity log">
                        <p>
                            NORA One records the actions you take, such as opening
                            a case, sending or accepting an invitation, adding or
                            withdrawing an entry, and filing a document, in your
                            own activity history. For case actions, the log holds
                            identifiers and the type of action only. It never
                            holds the text of an entry or a response, or an
                            invited person&apos;s email address, so the log cannot
                            reveal what a side wrote.
                        </p>
                    </Section>

                    <Section id="where-stored" title="Where your information is stored">
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                The database (accounts, cases, entries, the
                                activity log and the Dropbox connection) is hosted
                                on Supabase.{" "}
                                <Todo>Supabase project region</Todo>
                            </li>
                            <li>
                                Uploaded and imported files are kept in object
                                storage. <Todo>storage provider and region</Todo>
                            </li>
                            <li>
                                The app itself runs on{" "}
                                <Todo>hosting provider and region</Todo>.
                            </li>
                            <li>
                                When something goes wrong, the app can send an
                                error report to Sentry so we can fix it. Error
                                reports are filtered before they leave so that
                                document contents, credentials and personal
                                identifiers are not included.{" "}
                                <Todo>
                                    confirm whether error reporting is turned on
                                    in this deployment
                                </Todo>
                            </li>
                        </ul>
                        <p>
                            <Todo>
                                state whether NORA One sells personal
                                information or uses it for advertising, and list
                                any other services it is shared with
                            </Todo>
                        </p>
                    </Section>

                    <Section id="your-choices" title="Your choices">
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                You decide whether each entry or document is
                                shared or private to your side.
                            </li>
                            <li>
                                You can leave a case. You then stop being able to
                                read it; what your side already filed stays in
                                the record.
                            </li>
                            <li>
                                You can download an export of your account data
                                and delete your account from Settings.{" "}
                                <Todo>
                                    say what happens to your case entries and
                                    filings when you delete your account
                                </Todo>
                            </li>
                            <li>
                                You can disconnect Dropbox at any time.
                            </li>
                        </ul>
                    </Section>

                    <Section id="retention" title="How long we keep it">
                        <p>
                            A case record is kept for as long as the case exists,
                            so that every side can rely on it.{" "}
                            <Todo>
                                retention periods for closed cases, deleted
                                accounts, the activity log and backups
                            </Todo>
                        </p>
                    </Section>

                    <Section id="children" title="Children">
                        <p>
                            NORA One is for the adults and professionals involved
                            in a case. <Todo>minimum age for an account</Todo>
                        </p>
                    </Section>

                    <Section id="changes" title="Changes to this policy">
                        <p>
                            When this policy changes, we will update the date at
                            the top of this page.{" "}
                            <Todo>how users are told about significant changes</Todo>
                        </p>
                    </Section>

                    <p className="pt-6 text-sm text-gray-500">
                        <Link
                            href="/login"
                            className="font-medium transition-colors hover:text-gray-950 focus-visible:outline-2 focus-visible:outline-ring"
                        >
                            Back to sign in
                        </Link>
                    </p>
                </main>
                <ResearchWorkbenchNotice />
            </div>
        </div>
    );
}
