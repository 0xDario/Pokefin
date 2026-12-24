import type { Metadata } from "next";
import { NO_INDEX } from "../../lib/site";

export const metadata: Metadata = {
  title: "Reset password",
  description: "Choose a new password for your Pokéfin account.",
  robots: NO_INDEX,
};

export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
