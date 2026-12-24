import type { Metadata } from "next";
import { NO_INDEX } from "../../lib/site";

export const metadata: Metadata = {
  title: "Forgot password",
  description: "Request a link to reset your Pokéfin password.",
  robots: NO_INDEX,
};

export default function ForgotPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
