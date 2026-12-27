// A throwaway Supabase for end-to-end tests: real Postgres, the real Supabase
// auth server and real PostgREST behind one URL, with the schema built from
// schema.sql and migrations/. Nothing here talks to a hosted project.
//
// Needs Linux x86-64 and Postgres 16+ server binaries (preinstalled on GitHub's
// ubuntu runners). The other two binaries are downloaded once, checksummed,
// and cached in E2E_CACHE_DIR (default node_modules/.cache/e2e).

import { spawn, execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, "..");
const repoDir = path.resolve(process.env.E2E_REPO_DIR ?? path.join(frontendDir, ".."));
const cacheDir = process.env.E2E_CACHE_DIR ?? path.join(frontendDir, "node_modules", ".cache", "e2e");

const DOWNLOADS = {
  auth: {
    url: "https://github.com/supabase/auth/releases/download/v2.200.0/auth-v2.200.0-x86.tar.gz",
    sha256: "84447339cac18d6932a2fb849e021056c9e0a8a74a65c433cde9af16851dafe1",
  },
  postgrest: {
    url: "https://github.com/PostgREST/postgrest/releases/download/v16.8/postgrest-v16.8-linux-static-x86-64.tar.xz",
    sha256: "b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac",
  },
};

// README.md, "Database": create_box_recipes and 20260506 come first; the rest
// run in numeric order.
const FIRST_MIGRATIONS = ["create_box_recipes.sql", "20260506_market_performance_functions.sql"];

// Production's planner settings (pg_settings, 2026-12-24). With Postgres'
// defaults the market queries pick another plan and take 20 times longer.
const PRODUCTION_SETTINGS = [
  "jit=off", "random_page_cost=1.1", "work_mem=2184kB", "shared_buffers=224MB", "effective_cache_size=384MB",
  "max_parallel_workers_per_gather=1",
];

const JWT_SECRET = "e2e-only-secret-e2e-only-secret-e2e-only";
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function signJwt(claims) {
  const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss: "supabase", iat: 1, exp: 4102444800, ...claims })}`;
  return `${head}.${createHmac("sha256", JWT_SECRET).update(head).digest("base64url")}`;
}

async function download(name) {
  const { url, sha256 } = DOWNLOADS[name];
  const dir = path.join(cacheDir, `${name}-${sha256.slice(0, 12)}`);
  if (existsSync(path.join(dir, ".ok"))) return dir;
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, path.basename(url));
  execFileSync("curl", ["-sSfL", "--retry", "3", "-o", archive, url], { stdio: "inherit" });
  const actual = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (actual !== sha256) throw new Error(`${name}: checksum mismatch, got ${actual}`);
  execFileSync("tar", ["-xf", archive, "-C", dir]);
  rmSync(archive);
  writeFileSync(path.join(dir, ".ok"), "");
  return dir;
}

function pgBinDir() {
  if (process.env.PG_BIN_DIR) return process.env.PG_BIN_DIR;
  const root = "/usr/lib/postgresql";
  const versions = existsSync(root) ? readdirSync(root).filter((v) => Number(v) >= 15) : [];
  if (versions.length === 0) throw new Error("Postgres 15+ server binaries not found; set PG_BIN_DIR");
  return path.join(root, versions.sort((a, b) => Number(b) - Number(a))[0], "bin");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(what, probe, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      if (await probe()) return;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} did not start in ${timeoutMs} ms${last ? `: ${last.message}` : ""}`);
}

/** Undo quoted-printable, so links that were wrapped over lines are whole again. */
const decodeMail = (raw) =>
  raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/** An SMTP server that keeps every message in memory and delivers nothing. */
function startMailbox(port) {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    let to = [];
    let inData = false;
    const reply = (line) => socket.write(`${line}\r\n`);
    reply("220 e2e");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const end = buffer.indexOf(inData ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          const body = decodeMail(text);
          messages.push({
            to,
            subject: /^Subject: (.*)$/m.exec(text)?.[1].trim() ?? "",
            links: [...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&")),
            body,
          });
          inData = false;
          to = [];
          reply("250 ok");
          continue;
        }
        const verb = text.slice(0, 4).toUpperCase();
        if (verb === "RCPT") to.push(/<([^>]+)>/.exec(text)?.[1].toLowerCase());
        if (verb === "DATA") inData = true;
        reply(verb === "DATA" ? "354 go" : verb === "QUIT" ? "221 bye" : "250 ok");
        if (verb === "QUIT") socket.end();
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, messages }));
  });
}

// The auth server can only verify captchas with Cloudflare, so the gateway
// stands in for it: a token is required and works once, with the same errors
// the hosted project returns.
const CAPTCHA_PATHS = /^\/auth\/v1\/(signup|recover|resend|otp|magiclink|token\?grant_type=password)/;
const usedCaptchaTokens = new Set();
function captchaProblem(body) {
  const token = body?.gotrue_meta_security?.captcha_token;
  if (!token) return "no captcha_token found";
  if (usedCaptchaTokens.has(token)) return "timeout-or-duplicate";
  usedCaptchaTokens.add(token);
  return null;
}

/** Forward /auth/v1 and /rest/v1 like the hosted gateway does. */
function startGateway(routes, anonKey, listenPort) {
  const requests = [];
  const faults = { auth: null, rest: null };
  const server = http.createServer(async (req, res) => {
    const cors = {
      "access-control-allow-origin": req.headers.origin ?? "*",
      "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS",
      "access-control-expose-headers": "*",
    };
    if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
    const prefix = Object.keys(routes).find((p) => req.url.startsWith(`${p}/`));
    if (!prefix) return res.writeHead(404, cors).end();
    const fault = await (prefix === "/auth/v1" ? faults.auth : faults.rest)?.(req.method, req.url);
    if (fault === "drop") return req.socket.destroy();
    if (fault === "hang") return;
    if (fault === "cancel") {
      // As the 3 s limit of the anon role ends a slow query.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      const message = "canceling statement due to statement timeout";
      return res.writeHead(500, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ code: "57014", message }));
    }
    if (fault) {
      requests.push({ method: req.method, path: req.url.split("?")[0], status: fault, fromBrowser: false });
      return res.writeHead(fault, { ...cors, "content-type": "application/json" }).end("{}");
    }
    const headers = { ...req.headers, host: "127.0.0.1" };
    if (!headers.authorization) headers.authorization = `Bearer ${headers.apikey ?? anonKey}`;
    let body = null;
    if (req.method === "POST" && CAPTCHA_PATHS.test(req.url)) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
      let parsed = null;
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch {}
      const problem = captchaProblem(parsed);
      if (problem) {
        const message = `captcha protection: request disallowed (${problem})`;
        requests.push({ method: req.method, path: req.url.split("?")[0], status: 400, fromBrowser: false });
        res.writeHead(400, { ...cors, "content-type": "application/json" });
        return res.end(
          JSON.stringify(
            headers["x-supabase-api-version"]
              ? { code: "captcha_failed", message }
              : { code: 400, error_code: "captcha_failed", msg: message }
          )
        );
      }
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: routes[prefix], method: req.method, path: req.url.slice(prefix.length), headers },
      (up) => {
        requests.push({
          method: req.method,
          path: req.url.split("?")[0],
          status: up.statusCode,
          fromBrowser: Boolean(req.headers["sec-fetch-mode"] && req.headers.referer),
        });
        const out = Object.fromEntries(Object.entries(up.headers).filter(([k]) => !k.startsWith("access-control-")));
        res.writeHead(up.statusCode, { ...out, ...cors });
        up.pipe(res);
      }
    );
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502, cors).end()));
    if (body) upstream.end(body);
    else req.pipe(upstream);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", () => resolve({ server, requests, faults }));
  });
}

/** The email templates in frontend/emails/, which the owner pastes into the Supabase dashboard. */
const MAIL_TEMPLATES = {
  CONFIRMATION: "confirm-signup.html",
  RECOVERY: "reset-password.html",
  MAGIC_LINK: "magic-link.html",
  INVITE: "invite-user.html",
};

/**
 * `mailTemplates` sends the emails in frontend/emails/ instead of Supabase's
 * default ones. `authEnv` adds to the auth server's settings. Both can also
 * come from the environment, for a stack that another script starts.
 */
export async function startStack({
  siteUrl,
  port,
  mailTemplates = process.env.E2E_MAIL_TEMPLATES === "1",
  authEnv: extraAuthEnv = JSON.parse(process.env.E2E_AUTH_ENV ?? "{}"),
  verbose = Boolean(process.env.E2E_VERBOSE),
} = {}) {
  const cleanups = [];
  const stop = async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  };
  try {
    const [authDir, postgrestDir] = await Promise.all([download("auth"), download("postgrest")]);
    const bin = pgBinDir();
    const work = mkdtempSync(path.join(os.tmpdir(), "pokefin-e2e-"));
    cleanups.push(() => rmSync(work, { recursive: true, force: true }));

    // initdb and postgres refuse to run as root (some containers do).
    let asUser = {};
    if (process.getuid?.() === 0) {
      const id = (flag) => Number(execFileSync("id", [flag, "postgres"], { encoding: "utf8" }));
      asUser = { uid: id("-u"), gid: id("-g") };
      chownSync(work, asUser.uid, asUser.gid);
    }
    chmodSync(work, 0o755);

    const logs = {};
    const start = (name, cmd, args, opts = {}) => {
      const child = spawn(cmd, args, { cwd: work, stdio: ["ignore", "pipe", "pipe"], ...opts });
      logs[name] = "";
      const onData = (d) => {
        logs[name] = (logs[name] + d).slice(-20_000);
        if (verbose) process.stderr.write(`[${name}] ${d}`);
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      const exited = new Promise((r) => child.once("exit", r));
      cleanups.push(async () => {
        child.kill("SIGINT");
        const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
        await exited;
        clearTimeout(timer);
      });
      return child;
    };

    const [pgPort, authPort, restPort, restAdminPort, mailPort, gatewayPort] = await Promise.all(Array.from({ length: 6 }, freePort));
    const gatewayUrl = `http://127.0.0.1:${port ?? gatewayPort}`;
    const data = path.join(work, "data");
    execFileSync(path.join(bin, "initdb"), ["-D", data, "-U", "postgres", "-A", "trust", "--no-sync"], { stdio: "pipe", cwd: work, ...asUser });
    start("postgres", path.join(bin, "postgres"), ["-D", data, "-p", String(pgPort), "-c", "listen_addresses=127.0.0.1", "-k", work, "-c", "fsync=off", "-c", "wal_level=logical", ...PRODUCTION_SETTINGS.flatMap((v) => ["-c", v])], asUser);
    const url = (user) => `postgres://${user}@127.0.0.1:${pgPort}/postgres?sslmode=disable`;
    await waitFor("postgres", () => execFileSync(path.join(bin, "pg_isready"), ["-h", "127.0.0.1", "-p", String(pgPort)], { stdio: "pipe" }));

    const psql = (sql, { user = "postgres" } = {}) =>
      execFileSync(path.join(bin, "psql"), [url(user), "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
    const psqlFile = (file) => {
      try {
        psql(readFileSync(file, "utf8"));
      } catch (err) {
        throw new Error(`${path.basename(file)}: ${err.stderr || err.message}`);
      }
    };

    psqlFile(path.join(here, "bootstrap.sql"));

    const authEnv = {
      PATH: process.env.PATH,
      GOTRUE_DB_DRIVER: "postgres",
      GOTRUE_DB_NAMESPACE: "auth",
      DATABASE_URL: url("supabase_auth_admin"),
      GOTRUE_DB_MIGRATIONS_PATH: path.join(authDir, "migrations"),
      GOTRUE_API_HOST: "127.0.0.1",
      PORT: String(authPort),
      // Links in emails go through the gateway, like on the hosted project.
      API_EXTERNAL_URL: gatewayUrl,
      GOTRUE_MAILER_URLPATHS_CONFIRMATION: "/auth/v1/verify",
      GOTRUE_MAILER_URLPATHS_RECOVERY: "/auth/v1/verify",
      GOTRUE_SITE_URL: siteUrl,
      GOTRUE_JWT_SECRET: JWT_SECRET,
      GOTRUE_JWT_AUD: "authenticated",
      GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated",
      GOTRUE_JWT_ADMIN_ROLES: "service_role",
      GOTRUE_JWT_EXP: "3600",
      GOTRUE_MAILER_AUTOCONFIRM: "false",
      GOTRUE_SMTP_HOST: "127.0.0.1",
      GOTRUE_SMTP_PORT: String(mailPort),
      GOTRUE_SMTP_ADMIN_EMAIL: "noreply@example.com",
      GOTRUE_RATE_LIMIT_EMAIL_SENT: "10000",
      GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
      // Same password rule as production (audits/HARDENING_FOLLOWUPS.md).
      GOTRUE_PASSWORD_MIN_LENGTH: "12",
      GOTRUE_PASSWORD_REQUIRED_CHARACTERS:
        "abcdefghijklmnopqrstuvwxyz:ABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789:!@#$%^&*()_+-=[]{};'\\\\\\:\"|<>?,./`~",
      GOTRUE_LOG_LEVEL: "warn",
      ...extraAuthEnv,
    };
    if (mailTemplates) {
      // The auth server only reads templates over HTTP.
      const server = http.createServer((req, res) => {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(readFileSync(path.join(frontendDir, "emails", path.basename(req.url))));
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      cleanups.push(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
      for (const [name, file] of Object.entries(MAIL_TEMPLATES)) {
        authEnv[`GOTRUE_MAILER_TEMPLATES_${name}`] = `http://127.0.0.1:${server.address().port}/${file}`;
      }
    }
    const authBin = path.join(authDir, "auth");
    try {
      execFileSync(authBin, ["migrate"], { env: authEnv, cwd: authDir, stdio: "pipe" });
    } catch (err) {
      throw new Error(`auth migrate: ${err.stdout}${err.stderr}`);
    }

    // schema.sql is not in dependency order, so retry until every foreign key
    // target exists.
    const tables = readFileSync(path.join(repoDir, "schema.sql"), "utf8")
      .split(/^(?=CREATE TABLE )/m)
      .filter((sql) => sql.startsWith("CREATE TABLE "));
    while (tables.length > 0) {
      let created = 0;
      let lastError;
      for (const sql of tables.splice(0)) {
        try {
          psql(sql);
          created += 1;
        } catch (err) {
          tables.push(sql);
          lastError = err;
        }
      }
      if (created === 0) throw new Error(`schema.sql: ${lastError.stderr}`);
    }
    psqlFile(path.join(here, "production-only.sql"));
    const migrationsDir = path.join(repoDir, "migrations");
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
    const ordered = [...FIRST_MIGRATIONS, ...files.filter((f) => !FIRST_MIGRATIONS.includes(f))];
    for (const f of ordered) psqlFile(path.join(migrationsDir, f));

    const mailbox = await startMailbox(mailPort);
    cleanups.push(() => new Promise((r) => mailbox.server.close(r)));
    start("auth", authBin, ["serve"], { env: authEnv, cwd: authDir });
    start("postgrest", path.join(postgrestDir, "postgrest"), [], {
      env: {
        PATH: process.env.PATH,
        PGRST_DB_URI: url("authenticator"),
        PGRST_DB_SCHEMAS: "public",
        PGRST_DB_ANON_ROLE: "anon",
        PGRST_JWT_SECRET: JWT_SECRET,
        PGRST_SERVER_HOST: "127.0.0.1",
        PGRST_SERVER_PORT: String(restPort),
        PGRST_ADMIN_SERVER_PORT: String(restAdminPort),
        // The hosted project's "Max rows". A query that expects more gets cut off.
        PGRST_DB_MAX_ROWS: "1000",
      },
    });
    const up = (u) => async () => (await fetch(u)).ok;
    try {
      await waitFor("auth", up(`http://127.0.0.1:${authPort}/health`));
      await waitFor("postgrest", up(`http://127.0.0.1:${restAdminPort}/ready`));
    } catch (err) {
      throw new Error(`${err.message}\n${logs.auth}\n${logs.postgrest}`);
    }

    const anonKey = signJwt({ role: "anon" });
    const serviceKey = signJwt({ role: "service_role" });
    const gateway = await startGateway({ "/auth/v1": authPort, "/rest/v1": restPort }, anonKey, port ?? gatewayPort);
    cleanups.push(() => new Promise((r) => { gateway.server.closeAllConnections(); gateway.server.close(r); }));

    return {
      url: gatewayUrl,
      anonKey,
      /** What the owner does in the dashboard: a request to the auth service with the secret key. */
      async asOwner(method, path, body) {
        const res = await fetch(`${gatewayUrl}/auth/v1/${path}`, {
          method,
          headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
          // The dashboard is spared the captcha. The gateway here asks everybody for one.
          body: JSON.stringify({ ...body, gotrue_meta_security: { captcha_token: `owner-${randomUUID()}` } }),
        });
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      },
      /** Every request the gateway forwarded, oldest first. */
      requests: gateway.requests,
      /**
       * Make the auth service fail: `answer(method, path)` returns a status, "drop",
       * "hang", or nothing for a normal answer, or a promise of one of these, to
       * hold the request back. Call without it to repair the service.
       */
      breakAuth(answer = null) {
        gateway.faults.auth = answer;
      },
      /** The same for the database API. */
      breakRest(answer = null) {
        gateway.faults.rest = answer;
      },
      /** Run SQL as the database owner; returns unaligned text. */
      sql: psql,
      databaseUrl: url("postgres"),
      /** Run one file of migrations/ again. */
      runMigration: (file) => psqlFile(path.join(repoDir, "migrations", file)),
      /** The newest email sent to this address, once it has arrived. */
      async mailTo(address) {
        const find = () => mailbox.messages.findLast((m) => m.to.includes(address.toLowerCase()));
        await waitFor(`email to ${address}`, find, 10_000);
        return find();
      },
      mails: mailbox.messages,
      logs,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
