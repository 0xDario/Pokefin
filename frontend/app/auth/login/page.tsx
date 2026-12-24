import type { Metadata } from "next";
import LoginForm from "./LoginForm";
import { NO_INDEX } from "../../lib/site";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to your Pokéfin account.",
  robots: NO_INDEX,
};

export default function LoginPage() {
  return <LoginForm />;
}
