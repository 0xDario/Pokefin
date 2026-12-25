// Builds and starts the real app against the stack from stack.mjs, and gives
// tests a browser page plus a sign-in helper.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startStack } from "./stack.mjs";

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const PORT = Number(process.env.E2E_PORT ?? 3199);
export const BASE_URL = `http://localhost:${PORT}`;
export const PASSWORD = "Correct-horse-battery-1";

/** Wait until something is on the page; fails the test after 10 seconds. */
export const visible = (locator) => locator.waitFor({ state: "visible" });

// Cloudflare's widget cannot run offline. This stand-in keeps the properties
// the forms rely on: a token arrives by callback, every reset issues a new
// one, and a token works once (the gateway in stack.mjs checks that). It also
// takes the same space as Cloudflare's box.
const TURNSTILE_STUB = `(() => {
  const widgets = {};
  const solve = (id) => setTimeout(() => widgets[id]?.callback?.("token-" + crypto.randomUUID()), 20);
  window.turnstile = {
    ready: (cb) => cb(),
    render: (el, opts) => {
      const id = "w" + Object.keys(widgets).length;
      const box = document.createElement("div");
      box.dataset.captchaBox = "";
      box.style.cssText = opts.size === "compact" ? "width:150px;height:140px" : "width:300px;height:65px";
      el.append(box);
      widgets[id] = { ...opts, box };
      solve(id);
      return id;
    },
    reset: (id) => solve(id ?? Object.keys(widgets).at(-1)),
    remove: (id) => { widgets[id]?.box.remove(); delete widgets[id]; },
    execute: () => {}, getResponse: () => undefined, isExpired: () => false,
  };
  const onload = new URL(document.currentScript.src).searchParams.get("onload");
  if (onload) window[onload]?.();
})();`;

function run(args, env, { wait }) {
  const child = spawn(process.execPath, [nextBin, ...args], {
    cwd: frontendDir,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const collect = (d) => {
    output = (output + d).slice(-20_000);
    if (process.env.E2E_VERBOSE) process.stderr.write(d);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  if (!wait) return { child, output: () => output };
  return new Promise((resolve, reject) =>
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`next ${args[0]} exited ${code}\n${output}`))))
  );
}

/** `env` adds to the app's environment, at build time and at run time; `stack` holds options for startStack. `coldCache` throws away the data the build cached, so the first request of a page reads the database. */
export async function startApp({ seed, env: extraEnv, stack: stackOptions, coldCache = false } = {}) {
  const cleanups = [];
  const stop = async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  };
  try {
    const stack = await startStack({ siteUrl: BASE_URL, ...stackOptions });
    cleanups.push(stack.stop);
    if (seed) stack.sql(seed);

    const env = {
      NEXT_PUBLIC_SUPABASE_URL: stack.url,
      NEXT_PUBLIC_SUPABASE_KEY: stack.anonKey,
      NEXT_PUBLIC_SITE_URL: BASE_URL,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "e2e",
      // Empty, not unset: stops .env.local from filling them in.
      NEXT_PUBLIC_SENTRY_DSN: "",
      SENTRY_DSN: "",
      SENTRY_AUTH_TOKEN: "",
      NEXT_TELEMETRY_DISABLED: "1",
      REVALIDATE_SECRET: "",
      ...extraEnv,
    };
    // unstable_cache persists here; never mix test data with another build's.
    const clearCache = () => rmSync(path.join(frontendDir, ".next", "cache", "fetch-cache"), { recursive: true, force: true });
    clearCache();
    cleanups.push(clearCache);
    await run(["build"], env, { wait: true });
    if (coldCache) clearCache();

    const server = run(["start", "-p", String(PORT)], env, { wait: false });
    const exited = new Promise((r) => server.child.once("exit", r));
    cleanups.push(async () => {
      server.child.kill("SIGTERM");
      await exited;
    });
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`${BASE_URL}/privacy`)).ok) break;
      } catch {}
      if (i > 150) throw new Error(`next start did not answer\n${server.output()}`);
      await new Promise((r) => setTimeout(r, 200));
    }

    const browser = await chromium.launch(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {});
    cleanups.push(() => browser.close());

    let users = 0;
    return {
      stack,
      stop,

      /** Requests the browser itself sent to a user table. Must stay empty: it has no session there. */
      browserUserTableRequests: () =>
        stack.requests.filter(
          (r) => r.fromBrowser && /\/rest\/v1\/(profiles|portfolios|portfolio_holdings|portfolio_lots|box_recipes)$/.test(r.path)
        ),

      /** Create a confirmed account directly in the auth server. */
      async createUser(username = `user_${++users}`) {
        // Not derived from the username: the header falls back to the email prefix.
        const email = `mail${++users}@example.com`;
        const res = await fetch(`${stack.url}/auth/v1/signup`, {
          method: "POST",
          headers: { apikey: stack.anonKey, "content-type": "application/json" },
          body: JSON.stringify({
            email,
            password: PASSWORD,
            data: { username },
            gotrue_meta_security: { captcha_token: `setup-${randomUUID()}` },
          }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(`createUser: ${res.status} ${JSON.stringify(body)}`);
        stack.sql(`update auth.users set email_confirmed_at = now() where id = '${body.id}'`);
        return { id: body.id, email, username };
      },

      /** A page in its own cookie jar. Each gets its own IP so the rate limiter never links tests. `contextOptions` sets e.g. the visitor's timezoneId and locale. */
      async newPage(contextOptions = {}) {
        const context = await browser.newContext({
          ...contextOptions,
          baseURL: BASE_URL,
          // The shipped CSP only allows https://*.supabase.co, not a local stack.
          bypassCSP: true,
          extraHTTPHeaders: { "x-forwarded-for": `10.0.0.${++users}` },
        });
        context.setDefaultTimeout(10_000);
        await context.route("https://challenges.cloudflare.com/**", (route) =>
          route.fulfill({ contentType: "text/javascript", body: TURNSTILE_STUB })
        );
        await context.route("**/_vercel/**", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
        const page = await context.newPage();
        page.signIn = async (email, password = PASSWORD) => {
          await page.goto("/auth/login");
          await page.getByLabel("Email").fill(email);
          await page.getByLabel("Password").fill(password);
          await page.getByRole("button", { name: "Sign In" }).click();
        };
        return page;
      },
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
