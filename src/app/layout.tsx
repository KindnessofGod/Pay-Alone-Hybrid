import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import EmbedBridge from "./EmbedBridge";

// Fonts are files in this repo (SIL OFL, see public/fonts): nothing is fetched from Google.
const sans = localFont({ src: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900", variable: "--font-sans", display: "swap" });
const serif = localFont({
  src: [
    { path: "./fonts/instrument-serif-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/instrument-serif-latin-400-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Pay Alone",
  description: "Speak it. Approve it. The AI is never allowed to move your money.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f6f3ec" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`}>
      <body>
        <EmbedBridge />
        {children}
      </body>
    </html>
  );
}
