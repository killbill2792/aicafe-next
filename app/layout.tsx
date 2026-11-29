import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./style.css";

const geist = localFont({
  src: "./fonts/Geist-Variable.woff2",
  variable: "--font-geist",
  weight: "100 900",
});

export const viewport: Viewport = {
  themeColor: "#101215",
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

export const metadata: Metadata = {
  title: "AI Cafe",
  description: "Your cafe conversations",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={geist.variable}>
      <body>{children}</body>
    </html>
  );
}
