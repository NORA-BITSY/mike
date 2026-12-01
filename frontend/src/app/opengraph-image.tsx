import { ImageResponse } from "next/og";

export const alt = "NORA One — educational and self-help legal research";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
    return new ImageResponse(
        <div
            style={{
                alignItems: "center",
                background: "#050811",
                color: "#f8fafc",
                display: "flex",
                height: "100%",
                justifyContent: "center",
                position: "relative",
                width: "100%",
            }}
        >
            <div
                style={{
                    background:
                        "radial-gradient(circle at 18% 20%, rgba(123,233,235,0.16), transparent 42%), radial-gradient(circle at 82% 78%, rgba(239,208,154,0.12), transparent 38%)",
                    display: "flex",
                    inset: 0,
                    position: "absolute",
                }}
            />
            <div
                style={{
                    alignItems: "center",
                    display: "flex",
                    flexDirection: "column",
                    padding: "64px",
                    position: "relative",
                    textAlign: "center",
                }}
            >
                <div
                    style={{
                        color: "#7be9eb",
                        display: "flex",
                        fontSize: 24,
                        fontWeight: 600,
                        letterSpacing: "0.24em",
                        marginBottom: 30,
                        textTransform: "uppercase",
                    }}
                >
                    NORA Foundation
                </div>
                <div
                    style={{
                        display: "flex",
                        fontFamily: "serif",
                        fontSize: 116,
                        fontWeight: 400,
                        letterSpacing: "-0.045em",
                        lineHeight: 1,
                    }}
                >
                    NORA&nbsp;<span style={{ color: "#efd09a" }}>One</span>
                </div>
                <div
                    style={{
                        color: "#d7e1e8",
                        display: "flex",
                        fontSize: 30,
                        lineHeight: 1.4,
                        marginTop: 36,
                    }}
                >
                    Educational &amp; self-help legal research workbench
                </div>
                <div
                    style={{
                        color: "#8bdde2",
                        display: "flex",
                        fontSize: 22,
                        marginTop: 54,
                    }}
                >
                    one.norafoundation.io
                </div>
            </div>
        </div>,
        size,
    );
}
