/** @jest-environment node */
import { NextRequest } from "next/server";
import { config, proxy } from "../../../proxy";

const CODE = "0b9c00ea-3521-4c52-bf20-f009bdde966a";
const locationOf = async (path: string) =>
  (await proxy(new NextRequest(`https://www.pokefin.ca${path}`))).headers.get("location");

it("sends an email link that landed on the home page to the auth callback", async () => {
  expect(await locationOf(`/?code=${CODE}`)).toBe(`https://www.pokefin.ca/auth/callback?code=${CODE}`);
  expect(await locationOf("/?error=access_denied&error_code=otp_expired")).toBe(
    "https://www.pokefin.ca/auth/callback?error=access_denied&error_code=otp_expired"
  );
});

it("leaves every other home page address alone", async () => {
  for (const path of ["/", "/?code=SVI", "/?utm_source=x"]) expect(await locationOf(path)).toBeNull();
});

it("only runs on the home page when one of those parameters is present", () => {
  const home = config.matcher.filter((m) => typeof m === "object" && m.source === "/");
  expect(home).toHaveLength(2);
  expect(config.matcher).not.toContain("/");
});
