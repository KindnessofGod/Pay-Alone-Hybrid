import type { Metadata } from "next";

export const metadata: Metadata = { title: "Pay Alone owner", robots: { index: false, follow: false } };

export default function OwnerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
