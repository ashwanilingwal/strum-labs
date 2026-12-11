import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { PrivacyNotice } from "@/components/ui/PrivacyNotice";
import "./globals.css";

/**
 * Bagel Fat One is the inflated display face the chrome treatment needs — the
 * metal gradient only reads as metal on very fat, very round glyphs. Archivo
 * carries everything else, and DM Mono the numerals, where tabular figures
 * stop the tempo readout jittering as it counts.
 *
 * The files live in ./fonts and are loaded with next/font/local, not
 * next/font/google. The Google loader fetches the fonts from Google during
 * every build, and a deploy failed on exactly that (2026-12-11: "next/font/
 * google queries have exactly one entry" on all fifteen Archivo faces, while
 * the same commit built cleanly elsewhere). A build should not depend on what
 * a third party serves that minute. Same typefaces, Latin subset, from the
 * Fontsource packages (SIL Open Font License — texts alongside the files).
 * Archivo is the variable file, so one file covers every weight.
 */
const bagel = localFont({
  src: "./fonts/bagel-fat-one-latin-400-normal.woff2",
  variable: "--font-bagel", weight: "400", style: "normal", display: "swap",
});
const archivo = localFont({
  src: "./fonts/archivo-latin-wght-normal.woff2",
  variable: "--font-archivo", weight: "100 900", style: "normal", display: "swap",
});
const mono = localFont({
  src: [
    { path: "./fonts/dm-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/dm-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-mono-num", display: "swap",
});

export const metadata: Metadata = {
  title: "StrumLab",
  description: "Build a strumming pattern, set the chords, and play it against a metronome that listens back.",
};

export const viewport: Viewport = {
  themeColor: "#0b0a0c",
  maximumScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${bagel.variable} ${archivo.variable} ${mono.variable} h-full antialiased`}>
      <body className="min-h-full">
        {children}
        <PrivacyNotice />
      </body>
    </html>
  );
}
