import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Instrument_Sans } from "next/font/google";
import Link from "next/link";
import { IconSliders, Mark } from "@/components/icons";
import "./globals.css";

const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-display", display: "swap" });
const body = Instrument_Sans({ subsets: ["latin"], variable: "--font-body", display: "swap" });

export const metadata: Metadata = {
  title: { default: "WildCut", template: "%s · WildCut" },
  description: "Type an animal idea. WildCut researches the facts, writes the script and edits a vertical short with real footage, voiceover and captions.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f3ec" },
    { media: "(prefers-color-scheme: dark)", color: "#141815" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <Link href="/" className="wordmark" aria-label="WildCut home">
            <Mark />
            <span>WildCut</span>
          </Link>
          <Link href="/preferences" className="btn btn-small btn-ghost">
            <IconSliders /> Preferences
          </Link>
        </header>
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
