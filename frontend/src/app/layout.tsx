import type { Metadata } from "next";
// Self-hosted Inter and EB Garamond; sets --font-inter and --font-eb-garamond.
import "./fonts/fonts.css";
import "./globals.css";
import { Providers } from "@/app/components/providers";

export const metadata: Metadata = {
    metadataBase: new URL("https://one.norafoundation.io"),
    title: "NORA One — Legal AI Research Workbench",
    description:
        "Educational and self-help legal research, document analysis, and drafting workbench.",
    icons: {
        icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    },
    openGraph: {
        type: "website",
        url: "https://one.norafoundation.io",
        siteName: "NORA One",
        title: "NORA One — Legal AI Research Workbench",
        description:
            "Educational and self-help legal research, document analysis, and drafting workbench.",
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
        title: "NORA One — Legal AI Research Workbench",
        description:
            "Educational and self-help legal research, document analysis, and drafting workbench.",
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
