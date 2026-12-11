import type { Metadata } from "next";
import Link from "next/link";
import { SiteLogo } from "@/app/components/site-logo";
import { ResearchWorkbenchNotice } from "@/app/components/shared/ResearchWorkbenchNotice";

// Public: no sign-in, no client state. Every statement below describes what
// the code does today (docs/cases.md, backend/src/lib/integrations/dropbox.ts,
// backend/src/lib/ocr.ts, backend/src/modules/cases/cases.audit.ts). Anything
// the code cannot answer (operator, contact, hosting, providers) was decided
// by the operator on 2026-12-10. Keep the page and the code in step: the
// error-reporting default lives in docker-compose.yml (SENTRY_DISABLED), the
// age line on /signup and /setup, account deletion in
// backend/src/application/accounts/dataCleanup.ts. The case assistant
// paragraph names Amazon Bedrock: before NORA_CASE_ASSISTANT_MODEL=on, make
// sure the assistant's managed model runs only on Bedrock members (no
// ANTHROPIC_API_KEY, or NORA_MANAGED_MODELS_JSON), or change the paragraph.

export const metadata: Metadata = {
    title: "Privacy policy — NORA One",
    description:
        "How NORA One handles the people, case records and documents in its shared case workspace.",
    alternates: { canonical: "/privacy" },
};

const PRIVACY_LAST_UPDATED = "December 11, 2026";

const PRIVACY_EMAIL = "privacy@norafoundation.io";

function Email() {
    return (
        <a
            href={`mailto:${PRIVACY_EMAIL}`}
            className="font-medium text-gray-950 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
            {PRIVACY_EMAIL}
        </a>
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
                        NORA One is a workspace for people handling a legal
                        matter themselves, in any kind of case: a contract or
                        consumer dispute, an eviction, a family or child-welfare
                        case, a benefits appeal and others. The people in a case
                        (parties, attorneys, advocates, agencies and courts) can
                        work from one case record, and each side also has a
                        private space the others cannot see. This page explains,
                        in plain language, what NORA One keeps about you, who can
                        see it, and what you can do about it.
                    </p>
                    <p>
                        NORA One is operated by James Patrick White
                        (&ldquo;we&rdquo; and &ldquo;us&rdquo; on this page).
                        If you have a question about this policy or your
                        information, or want to ask us to do something with it,
                        email <Email />.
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
                            Case records are often about health, money, housing,
                            children and families, so they can include sensitive information about people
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
                            parties can be two separate sides even when they are
                            not opponents (two parents, or two tenants), so one
                            side&apos;s private material is not visible to the
                            other. Once a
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
                            Because we run the servers, we have technical access
                            to what is stored on them. We do not read case
                            records or documents except in these situations:
                        </p>
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                you ask us for help with a specific problem and
                                agree that we may look at what that problem
                                involves;
                            </li>
                            <li>
                                we need to, to keep NORA One secure and working,
                                for example to investigate a security incident or
                                repair damaged data; or
                            </li>
                            <li>
                                the law requires it, for example a valid court
                                order or subpoena. Unless the law forbids it, we
                                will tell the people whose information is involved
                                before we hand anything over.
                            </li>
                        </ul>
                        <p>
                            Only James Patrick White, and anyone he authorizes in
                            writing who has agreed to keep it confidential, may
                            look at case data, and only as much as the situation
                            needs.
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
                            The case assistant beside each case moves around the
                            case and finds things in it. On its own it
                            understands short requests and uses no AI model, so
                            nothing leaves our servers. If we switch on AI
                            answers for it, we will update this page first. Then,
                            when you ask it something, it sends your question
                            and the parts of the case you can see to an AI
                            model, including documents only your side can see.
                            That model runs on Amazon Bedrock, part of Amazon
                            Web Services (which already hosts our servers). Under
                            Amazon&apos;s terms, Amazon Bedrock does not store
                            your questions or its answers, and does not use them
                            to train models or share them with the model&apos;s
                            maker. Only you see your conversation with the case
                            assistant, and it is deleted when you leave the case
                            or clear it.
                        </p>
                        <p>
                            Apart from the case assistant&apos;s AI answers,
                            case documents and case records are not sent to AI
                            models by the case workspace. The research assistant,
                            a separate part of NORA One, sends what you type and
                            the documents you give it to an AI model so it can
                            answer. By default that model runs on Google Cloud
                            (Vertex AI), under Google&apos;s terms for business
                            customers, which do not allow Google to use your
                            content to train its models. If you add your own API
                            key for another AI provider in Settings, the
                            assistant sends your requests to that provider under
                            your own agreement with it.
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
                        <p>
                            NORA One runs on servers we operate on Amazon Web
                            Services in the United States (the Ohio region). The
                            app, its database (accounts, cases, entries, the
                            activity log and the Dropbox connection) and the
                            uploaded and imported files are all kept there. The
                            database is PostgreSQL, run with the open-source
                            Supabase tools on our own servers, not on a
                            separate hosted service.
                        </p>
                        <p>
                            NORA One does not send error reports or usage
                            analytics to any outside service, and it does not use
                            advertising or tracking cookies.
                        </p>
                    </Section>

                    <Section id="sharing" title="Who else receives your information">
                        <p>
                            We do not sell your information, and we do not use it
                            for advertising. It leaves NORA One only in these
                            cases:
                        </p>
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                to the other people on your case, as described in
                                &ldquo;Who can see what in a case&rdquo;;
                            </li>
                            <li>
                                to Amazon Web Services, which hosts our servers;
                            </li>
                            <li>
                                to Dropbox, only if you connect it, and only the
                                requests needed to list and download the files you
                                choose;
                            </li>
                            <li>
                                to the AI model provider, only when you use the
                                research assistant or the case assistant&apos;s AI
                                answers (see &ldquo;Documents and text
                                recognition&rdquo;);
                            </li>
                            <li>
                                to Google or your organization&apos;s sign-on
                                provider, only if you choose to sign in with it;
                                and
                            </li>
                            <li>when the law requires it, as described above.</li>
                        </ul>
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
                                from Settings.
                            </li>
                            <li>
                                You can delete your account from Settings. That
                                deletes your sign-in, your profile, your personal
                                documents and chats outside cases, your Dropbox
                                connection and your activity history, and takes
                                you off every case. What you already added to a
                                case stays in that case&apos;s record, because the
                                other sides rely on it, but it is no longer linked
                                to your account: it shows as your side&apos;s, not
                                yours.
                            </li>
                            <li>
                                You can disconnect Dropbox at any time.
                            </li>
                        </ul>
                    </Section>

                    <Section id="retention" title="How long we keep it">
                        <ul className="list-disc space-y-2 pl-5">
                            <li>
                                <strong>Case records and filed documents</strong>{" "}
                                are kept for as long as the case exists in NORA
                                One, including after it is closed, because appeals
                                and later proceedings can depend on them. We do
                                not delete them automatically. If the admins of
                                every side of a closed case ask us at <Email />,
                                we will delete the whole case and its files within
                                30 days.
                            </li>
                            <li>
                                <strong>Your account, activity history and
                                Dropbox connection</strong> are kept until you
                                delete your account (or, for Dropbox, disconnect
                                it), and are deleted when you do.
                            </li>
                        </ul>
                    </Section>

                    <Section id="children" title="Children">
                        <p>
                            NORA One is for the adults and professionals involved
                            in a case. You must be 18 or older to create an
                            account. Case records often contain information about
                            children; it is protected by the same rules as
                            everything else in the case.
                        </p>
                    </Section>

                    <Section id="changes" title="Changes to this policy">
                        <p>
                            When this policy changes, we will update the date at
                            the top of this page. If a change gives your
                            information less protection, or sends it to someone
                            new, we will email everyone with an account at least
                            30 days before it takes effect.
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
