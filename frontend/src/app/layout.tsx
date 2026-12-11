import type { Metadata } from "next";
// Self-hosted Inter and EB Garamond; sets --font-inter and --font-eb-garamond.
import "./fonts/fonts.css";
import "./globals.css";
import { Providers } from "@/app/components/providers";

export const metadata: Metadata = {
    metadataBase: new URL("https://one.norafoundation.io"),
    title: "NORA One — Litigation workbench for self-represented litigants",
    description:
        "A self-help workbench for people representing themselves in any kind of case: organize evidence, understand the record, research the law and prepare filings.",
    icons: {
        icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    },
    openGraph: {
        type: "website",
        url: "https://one.norafoundation.io",
        siteName: "NORA One",
        title: "NORA One — Litigation workbench for self-represented litigants",
        description:
            "A self-help workbench for people representing themselves in any kind of case: organize evidence, understand the record, research the law and prepare filings.",
        images: [
            {
                url: "/opengraph-image",
                width: 1200,
                height: 630,
                alt: "NORA One",
            },
        ],
    },
    twitter: {
        card: "summary_large_image",
        title: "NORA One — Litigation workbench for self-represented litigants",
        description:
            "A self-help workbench for people representing themselves in any kind of case: organize evidence, understand the record, research the law and prepare filings.",
        images: ["/opengraph-image"],
    },
};

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    return (
        <html lang="en">
            <body
                className="font-sans antialiased"
            >
                <Providers>{children}</Providers>
            </body>
        </html>
    );
}
