import type { Metadata } from "next";
import type { ReactNode } from "react";

// Everything under /admin: never indexed. (The same is sent as a response header, see next.config.ts.)
export const metadata: Metadata = { title: { default: "Administration", template: "%s · LicenseHub Admin" }, robots: { index: false, follow: false } };

export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
