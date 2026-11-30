#!/usr/bin/env node
/**
 * drive.mjs - open a locally running site, click around it, take screenshots,
 * and report faults.
 *
 * SAFETY MODEL (this is the part that matters most)
 *
 * The site under test is Next.js and it has a POST /api/contact route that
 * writes to a LIVE production database and sends a real email (and a real
 * Discord ping) to Sam. The existing e2e suite protects that route with a
 * page level catch-all (v2/tests/e2e/fixtures.ts) plus a hard baseURL rail
 * (v2/playwright.config.ts). This script mirrors that guard, and the two must
 * stay in step. It adds three deliberate upgrades:
 *
 *   1. Base URL rail. Only http(s)://localhost or http(s)://127.0.0.1 with an
 *      optional port is accepted. It is parsed with the URL class, never with
 *      a loose regex, so "http://localhost.evil.com" or
 *      "http://user@localhost:3100" style tricks cannot slip through, and
 *      any userinfo is refused outright.
 *   2. The route guard lives on the CONTEXT, not the page, so popups are
 *      covered too. Every request whose method is not GET, HEAD or OPTIONS
 *      is aborted whatever the origin, so no form post can leave the machine.
 *      Same origin /api/admin and /api/cron are aborted whatever the method,
 *      matched on a decoded, slash collapsed, lower cased path.
 *      Analytics hosts and same origin /_vercel/insights are aborted. A
 *      document request for the live site is aborted in any frame, and a main
 *      frame document request that points off origin is aborted, so a
 *      redirect off the local origin is blocked.
 *   3. navigator.sendBeacon is neutered for EVERY url, not just /api/. It is
 *      a different transport from fetch() and is not reliably intercepted by
 *      route handlers, so it gets its own independent layer.
 *
 * Plus: serviceWorkers "block" (a service worker could intercept fetch()
 * before the route handler ever sees it), and WebSocket connections to non
 * local hosts are closed.
 *
 * check and shot run the selftest probes first and stop if any fails.
 * Every blocked request is listed at the end of every run.
 *
 * Usage:
 *   node drive.mjs check [path ...] [--all] [--base URL] [--out DIR]
 *   node drive.mjs shot <path> [--mobile] [--click TEXT] [--click-css SEL]
 *        [--fill SEL=VALUE] [--press KEY] [--wait MS] [--scroll PIXELS]
 *        [--base URL] [--out DIR]
 *   node drive.mjs selftest [--base URL]
 */

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// <repo>/.claude/skills/verify-site/drive.mjs  ->  <repo> is three levels up.
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..", "..", "..");
const V2_PACKAGE_JSON = path.join(REPO_ROOT, "v2", "package.json");
const ROUTES_JSON = path.join(SCRIPT_DIR, "routes.json");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ANALYTICS_HOSTS = [
    "google-analytics.com",
    "googletagmanager.com",
    "analytics.google.com",
    "vitals.vercel-insights.com",
];
const ADMIN_PATHS = ["/api/admin", "/api/cron"];
const INSIGHTS_PATHS = ["/_vercel/insights", "/_vercel/speed-insights"];
const LIVE_SITE_HOST = "samwillsmixing.com";
const GUARD_GET_PROBES = ["/api/cron/__probe", "/api//cron/__probe", "/api/admin/__probe"];

// The dev server must hold no secrets: the browser guard cannot see what the
// server side does.
const ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local"];
const SECRET_ENV_NAMES = [
    "DATABASE_URL",
    "RESEND_API_KEY",
    "DISCORD_WEBHOOK_URL",
    "CONTACT_DISCORD_WEBHOOK_URL",
    "BLOB_READ_WRITE_TOKEN",
    "BUFFER_API_KEY",
    "BUFFER_ACCESS_TOKEN",
    "COMPOSIO_API_KEY",
    "MINIMAX_API_KEY",
    "SPOTIFY_CLIENT_SECRET",
];
// The line shape dotenv reads, so a quoted value running over several lines is
// consumed whole. Only the key name (group 1) is ever used.
const ENV_LINE =
    /^\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/gm;

const NAV_TIMEOUT_MS = 90000;
const IDLE_WAIT_MS = 5000;
const TEXT_LIMIT = 1500;

const VIEWPORTS = [
    { name: "desktop", width: 1440, height: 900, isMobile: false, hasTouch: false },
    { name: "mobile", width: 390, height: 844, isMobile: true, hasTouch: true },
];

class UsageError extends Error {}
class ActionError extends Error {}

// Playwright lives in <repo>/v2/node_modules, so resolve it from there
// rather than from wherever this script happens to be run from.
const nodeRequire = createRequire(V2_PACKAGE_JSON);

function loadChromium() {
    try {
        const mod = nodeRequire("@playwright/test");
        if (!mod || !mod.chromium) throw new Error("no chromium export on @playwright/test");
        return mod.chromium;
    } catch (err) {
        throw new UsageError(
            "Could not load Playwright from " +
                V2_PACKAGE_JSON +
                " (" +
                (err && err.message) +
                "). Install it in <repo>/v2 (npm i -D @playwright/test).",
        );
    }
}

// ---------------------------------------------------------------- arg parsing

const ACTION_FLAGS = ["click", "click-css", "fill", "press", "wait", "scroll"];
const VALUE_FLAGS = new Set(["base", "out", ...ACTION_FLAGS]);
const BOOL_FLAGS = new Set(["all", "mobile", "headed"]);

function parseArgs(argv) {
    const positionals = [];
    const flags = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (typeof arg !== "string" || !arg.startsWith("--")) {
            positionals.push(arg);
            continue;
        }
        const eq = arg.indexOf("=");
        const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).trim();
        let value = eq === -1 ? undefined : arg.slice(eq + 1);
        if (VALUE_FLAGS.has(name)) {
            if (value === undefined) {
                value = argv[++i];
                if (value === undefined) throw new UsageError("--" + name + " needs a value.");
            }
            flags.push({ name, value });
        } else if (BOOL_FLAGS.has(name)) {
            flags.push({ name, value: value === undefined ? "true" : value });
        } else {
            throw new UsageError("Unknown flag --" + name + ".");
        }
    }
    return { positionals, flags };
}

function hasFlag(flags, name) {
    return flags.some((f) => f.name === name);
}

function flagValue(flags, name) {
    const hits = flags.filter((f) => f.name === name);
    return hits.length ? hits[hits.length - 1].value : undefined;
}

function printUsage() {
    console.log(
        [
            "drive.mjs - drive a locally running site, screenshot it, report faults.",
            "",
            "Usage:",
            "  node drive.mjs check [path ...] [--all] [--base URL] [--out DIR]",
            "  node drive.mjs shot <path> [--mobile] [--click TEXT] [--click-css SEL]",
            "       [--fill SEL=VALUE] [--press KEY] [--wait MS] [--scroll PIXELS]",
            "       [--base URL] [--out DIR]",
            "  node drive.mjs selftest [--base URL]",
            "",
            "  check     Visit each path at 1440x900 and 390x844, screenshot it, report faults.",
            "  --all     Read routes.json beside this script:",
            "            {\"pages\":[{\"path\":\"/\",\"name\":\"Home\"}]}",
            "  shot      Visit one path, run the actions in the order given, save a screenshot.",
            "  selftest  Prove the guard blocks writes, admin and cron, refuses a remote base",
            "            URL, and that no secrets are in env files or this shell.",
            "            check and shot run it first and stop if it fails.",
            "",
            "Reports:  report-check.json, report-shot-<slug>.json (-mobile added for --mobile).",
            "Git Bash: set MSYS_NO_PATHCONV=1 or it rewrites /paths into Windows paths.",
            "",
            "Base URL: --base, else VERIFY_BASE_URL, else http://localhost:3100.",
            "          Must be http(s)://localhost or http(s)://127.0.0.1 with an optional port.",
            "Output:   --out, else VERIFY_OUT. Required by check and shot. Never defaults into",
            "          the repo or the system temp folder, so artifacts cannot pollute the",
            "          project tree or the Dropbox sync queue.",
        ].join("\n"),
    );
}

// ---------------------------------------------------------------- base URL

function resolveBaseUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) throw new UsageError("Empty base URL.");
    let parsed;
    try {
        parsed = new URL(text);
    } catch {
        throw new UsageError('Base URL "' + text + '" is not a valid absolute URL.');
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new UsageError('Base URL protocol must be http: or https:, got "' + parsed.protocol + '".');
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "localhost" && host !== "127.0.0.1") {
        throw new UsageError(
            'Refusing to run: base URL host "' +
                host +
                '" is not local. This tool only drives a local dev server, never production.',
        );
    }
    if (parsed.username || parsed.password) {
        throw new UsageError("Refusing to run: base URL must not contain credentials.");
    }
    if (parsed.search || parsed.hash) {
        throw new UsageError("Refusing to run: base URL must not contain a query string or fragment.");
    }
    if (parsed.pathname !== "" && parsed.pathname !== "/") {
        throw new UsageError('Refusing to run: base URL must not contain a path, got "' + parsed.pathname + '".');
    }
    return parsed;
}

function resolveTargetUrl(base, target) {
    const text = String(target || "").trim();
    if (!text) throw new UsageError("Empty path.");
    if (/^[A-Za-z]:/.test(text)) {
        throw new UsageError(
            'Path "' +
                text +
                '" looks like a Windows drive path, so Git Bash rewrote it. Set MSYS_NO_PATHCONV=1 and run again.',
        );
    }
    if (text.includes("://")) throw new UsageError('Path "' + text + '" must be a path, not an absolute URL.');
    const withSlash = text.startsWith("/") ? text : "/" + text;
    let resolved;
    try {
        resolved = new URL(withSlash, base.origin);
    } catch {
        throw new UsageError('Cannot build a URL for path "' + text + '".');
    }
    if (resolved.origin !== base.origin) {
        throw new UsageError('Path "' + text + '" resolves off the local origin. Refusing.');
    }
    return resolved.href;
}

function resolveOutDir(flags) {
    const raw = flagValue(flags, "out") || process.env.VERIFY_OUT;
    if (!raw) {
        throw new UsageError(
            "No output folder. Pass --out DIR or set VERIFY_OUT. This tool deliberately has no " +
                "default: it must never write into the repo or into the system temp folder.",
        );
    }
    const abs = path.resolve(raw);
    try {
        fs.mkdirSync(abs, { recursive: true });
    } catch (err) {
        throw new UsageError("Cannot create output folder " + abs + ": " + (err && err.message));
    }
    return abs;
}

// ---------------------------------------------------------------- the guard

function isAnalyticsHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    return ANALYTICS_HOSTS.some((h) => host === h || host.endsWith("." + h));
}

function isLiveSiteHost(hostname) {
    const host = String(hostname || "").toLowerCase().replace(/\.+$/, "");
    return host === LIVE_SITE_HOST || host.endsWith("." + LIVE_SITE_HOST);
}

// /API/Admin, /api//cron and /api/%63ron must not slip past a plain prefix test.
function normalisePath(pathname) {
    let value = String(pathname || "");
    for (let pass = 0; pass < 5; pass++) {
        const next = value.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        if (next === value) break;
        value = next;
    }
    return value.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
}

function isMainFrameRequest(request) {
    try {
        const frame = request.frame();
        return !!frame && frame.parentFrame() === null;
    } catch {
        return false;
    }
}

async function blockRequest(route, blocked, method, url, reason) {
    blocked.push({ method, url, reason });
    try {
        await route.abort("failed");
    } catch {
        /* the request is already gone */
    }
}

function isGuardBlocked(blocked, method, url) {
    return blocked.some((b) => b.method === method && b.url === url);
}

/**
 * The init script runs before any page script. It wraps fetch() and
 * navigator.sendBeacon so that every attempt is recorded in
 * window.__verifyGuardLog, and it kills sendBeacon outright for every url.
 * sendBeacon is a different transport from fetch() and route handlers do not
 * reliably intercept it, so it needs its own independent layer.
 */
function guardInitScript() {
    const log = [];
    try {
        Object.defineProperty(window, "__verifyGuardLog", {
            value: log,
            writable: true,
            configurable: true,
        });
    } catch {
        window.__verifyGuardLog = log;
    }
    const describe = (input) => {
        let raw;
        try {
            raw =
                typeof input === "string"
                    ? input
                    : input && typeof input.url === "string"
                      ? input.url
                      : String(input);
        } catch {
            raw = "";
        }
        try {
            const parsed = new URL(raw, location.href);
            return { url: parsed.href, path: parsed.pathname };
        } catch {
            return { url: raw, path: null };
        }
    };
    try {
        const originalFetch = window.fetch ? window.fetch.bind(window) : null;
        if (originalFetch) {
            window.fetch = function (input, init) {
                const info = describe(input);
                let method = "GET";
                try {
                    method = String(
                        (init && init.method) || (input && input.method) || "GET",
                    ).toUpperCase();
                } catch {
                    method = "GET";
                }
                try {
                    log.push({ kind: "fetch", method, url: info.url, path: info.path });
                } catch {
                    /* ignore */
                }
                return originalFetch(input, init);
            };
        }
    } catch {
        /* ignore */
    }
    try {
        navigator.sendBeacon = function (url, data) {
            const info = describe(url);
            try {
                log.push({ kind: "beacon", method: "POST", url: info.url, path: info.path });
            } catch {
                /* ignore */
            }
            return false;
        };
    } catch {
        /* ignore */
    }
}

function loadLocalStorageDefaults() {
    try {
        const data = JSON.parse(fs.readFileSync(ROUTES_JSON, "utf8"));
        return data && typeof data.localStorage === "object" && data.localStorage ? data.localStorage : {};
    } catch {
        return {};
    }
}

async function installGuard(context, baseOrigin, blocked) {
    // Context level, so popups and every new page are covered too.
    await context.route("**/*", async (route) => {
        const request = route.request();
        const method = request.method().toUpperCase();
        const rawUrl = request.url();
        let url;
        try {
            url = new URL(rawUrl);
        } catch {
            await blockRequest(route, blocked, method, rawUrl, "unparseable url");
            return;
        }
        const sameOrigin = url.origin === baseOrigin;

        // 1. No mutating request ever reaches the network, whatever the origin.
        if (!SAFE_METHODS.has(method)) {
            await blockRequest(route, blocked, method, rawUrl, "method " + method + " is not allowed");
            return;
        }
        // 2. Admin and cron paths are blocked whatever the method.
        if (sameOrigin && ADMIN_PATHS.some((p) => normalisePath(url.pathname).startsWith(p))) {
            await blockRequest(route, blocked, method, rawUrl, "admin/cron path is blocked");
            return;
        }
        // 3. Analytics hosts are blocked.
        if (isAnalyticsHost(url.hostname)) {
            await blockRequest(route, blocked, method, rawUrl, "analytics host");
            return;
        }
        // 4. Same origin Vercel insights are blocked.
        if (sameOrigin && INSIGHTS_PATHS.some((p) => url.pathname.startsWith(p))) {
            await blockRequest(route, blocked, method, rawUrl, "vercel insights path is blocked");
            return;
        }
        // 5. The live site is never loaded as a document, in any frame.
        if (request.resourceType() === "document" && isLiveSiteHost(url.hostname)) {
            await blockRequest(route, blocked, method, rawUrl, "document request to the live site");
            return;
        }
        // 6. A navigation that leaves the local origin is blocked.
        if (!sameOrigin && request.resourceType() === "document" && isMainFrameRequest(request)) {
            await blockRequest(route, blocked, method, rawUrl, "document request off the local origin");
            return;
        }
        await route.continue();
    });

    await context.addInitScript(guardInitScript);

    // Project defaults from routes.json, e.g. a stored "reject" so a cookie box
    // does not cover screenshots.
    const storage = loadLocalStorageDefaults();
    if (Object.keys(storage).length) {
        await context.addInitScript((entries) => {
            try {
                for (const [key, value] of Object.entries(entries)) {
                    window.localStorage.setItem(key, String(value));
                }
            } catch {
                /* storage refused: nothing to do */
            }
        }, storage);
    }

    // WebSockets to non local hosts are closed. Feature detected because the
    // API is not in every Playwright version.
    if (typeof context.routeWebSocket === "function") {
        try {
            await context.routeWebSocket(/.*/, async (ws) => {
                const rawUrl = ws.url();
                let url = null;
                try {
                    url = new URL(rawUrl);
                } catch {
                    /* ignore */
                }
                const host = url ? url.hostname.toLowerCase() : "";
                const local = host === "localhost" || host === "127.0.0.1";
                if (local) {
                    await ws.connectToServer();
                    return;
                }
                blocked.push({ method: "WS", url: rawUrl, reason: "websocket to a non local host" });
                try {
                    await ws.close({ code: 1008, reason: "blocked by the verify-site guard" });
                } catch {
                    /* ignore */
                }
            });
        } catch {
            /* ignore, the guard still covers http traffic */
        }
    }
}

// ---------------------------------------------------------------- page probes

async function scrollThrough(page) {
    try {
        await page.evaluate(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
            for (let pass = 0; pass < 2; pass++) {
                const max = document.body ? document.body.scrollHeight : 0;
                for (let y = 0; y <= max; y += step) {
                    window.scrollTo(0, y);
                    await wait(120);
                }
                window.scrollTo(0, max);
                await wait(250);
            }
            window.scrollTo(0, 0);
            await wait(250);
        });
    } catch {
        /* a dead page simply has nothing to scroll */
    }
}

async function collectBrokenImages(page) {
    try {
        return await page.evaluate(() => {
            const broken = [];
            for (const img of Array.from(document.images)) {
                const hasSource =
                    img.getAttribute("src") ||
                    img.getAttribute("srcset") ||
                    img.getAttribute("data-src") ||
                    img.getAttribute("data-srcset");
                if (!hasSource) continue;
                if (img.complete && img.naturalWidth === 0) {
                    broken.push(
                        img.currentSrc ||
                            img.getAttribute("src") ||
                            img.getAttribute("data-src") ||
                            "(unknown src)",
                    );
                }
            }
            return broken;
        });
    } catch {
        return [];
    }
}

// A phone browser widens its own viewport to fit wide content, so compare with the
// width we asked for, not window.innerWidth.
async function collectOverflow(page, width) {
    try {
        return await page.evaluate((viewportWidth) => {
            const de = document.documentElement;
            const body = document.body;
            const scrollWidth = Math.max(de ? de.scrollWidth : 0, body ? body.scrollWidth : 0);
            return { scrollWidth, viewportWidth, overflow: scrollWidth > viewportWidth + 1 };
        }, width);
    } catch {
        return null;
    }
}

async function collectH1(page) {
    try {
        return await page.evaluate(() => {
            const h = document.querySelector("h1");
            if (!h) return null;
            const text = (h.innerText || h.textContent || "").trim();
            return text ? text.slice(0, 300) : null;
        });
    } catch {
        return null;
    }
}

async function collectVisibleText(page, limit) {
    try {
        return await page.evaluate((max) => {
            const raw = document.body ? document.body.innerText || "" : "";
            const cleaned = raw
                .replace(/\n{3,}/g, "\n\n")
                .replace(/[ \t]+\n/g, "\n")
                .trim();
            return cleaned.slice(0, max);
        }, limit);
    } catch {
        return "";
    }
}

function firstLine(err) {
    const text = String((err && err.message) || err || "unknown error");
    return text.split("\n")[0].trim();
}

function slugify(value) {
    const slug = String(value)
        .replace(/[^a-zA-Z0-9]+/g, "-")
        .replace(/^-+/, "")
        .replace(/-+$/, "");
    return slug || "root";
}

function truncate(text, max) {
    const value = String(text || "");
    return value.length > max ? value.slice(0, max) + "..." : value;
}

// ---------------------------------------------------------------- page faults

function watchPage(page, origin, blocked) {
    const state = { pageErrors: [], consoleErrors: [], failedRequests: [], badResponses: [], assetFaults: [] };
    // A 4xx script can raise both a response and a failure: count its url once.
    const noteAsset = (request, problem) => {
        if (!["script", "stylesheet"].includes(request.resourceType())) return;
        if (state.assetFaults.some((f) => f.url === request.url())) return;
        state.assetFaults.push({ url: request.url(), problem });
    };

    page.on("pageerror", (err) => {
        state.pageErrors.push(String((err && err.message) || err).slice(0, 4000));
    });
    page.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const text = msg.text();
        // Resource load messages are judged by the response and image checks.
        if (text.startsWith("Failed to load resource")) return;
        // A request the guard blocked is not a fault of the page.
        const from = (msg.location() && msg.location().url) || "";
        if (blocked.some((b) => b.url === from || text.includes(b.url))) return;
        state.consoleErrors.push(text.slice(0, 4000));
    });
    page.on("requestfailed", (req) => {
        if (isGuardBlocked(blocked, req.method().toUpperCase(), req.url())) return;
        if (!isSameOrigin(req.url(), origin)) return;
        const failure = req.failure();
        const error = failure ? failure.errorText : "unknown";
        state.failedRequests.push({ method: req.method(), url: req.url(), error });
        noteAsset(req, error);
    });
    page.on("response", (res) => {
        if (!isSameOrigin(res.url(), origin)) return;
        const status = res.status();
        if (status < 400) return;
        state.badResponses.push({ status, url: res.url() });
        noteAsset(res.request(), "status " + status);
    });
    return state;
}

// The fail rules check and shot share.
function faultReasons(state) {
    const reasons = [];
    if (state.pageErrors.length) {
        reasons.push(
            state.pageErrors.length + " page error(s): " + truncate(firstLine(state.pageErrors[0]), 160),
        );
    }
    if (state.consoleErrors.length) {
        reasons.push(
            state.consoleErrors.length + " console error(s): " + truncate(firstLine(state.consoleErrors[0]), 160),
        );
    }
    if (state.assetFaults.length) {
        reasons.push(
            state.assetFaults.length +
                " same-origin script or stylesheet fault(s): " +
                truncate(state.assetFaults[0].url, 120) +
                " (" +
                state.assetFaults[0].problem +
                ")",
        );
    }
    return reasons;
}

function isTimeout(err) {
    return (err && err.name === "TimeoutError") || /Timeout \d+ms exceeded/.test(firstLine(err));
}

// A first compile on a dev server can outlast one navigation timeout, so a timed
// out page gets exactly one more try, on a fresh page with fresh listeners.
async function openWithRetry(context, url, origin, blocked) {
    for (let attempt = 1; ; attempt++) {
        const page = await context.newPage();
        page.setDefaultTimeout(30000);
        const state = watchPage(page, origin, blocked);
        const retried = attempt > 1;
        try {
            const response = await page.goto(url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
            // Network idle is best effort: a dev server with a live socket may
            // never idle, and that must not fail the page.
            await page.waitForLoadState("networkidle", { timeout: IDLE_WAIT_MS }).catch(() => {});
            return { page, state, response, navError: null, retried };
        } catch (err) {
            if (isTimeout(err) && !retried) {
                console.log("navigation timeout, trying once more: " + url);
                await page.close().catch(() => {});
                continue;
            }
            return { page, state, response: null, navError: firstLine(err), retried };
        }
    }
}

// ---------------------------------------------------------------- check

async function inspectPage(options) {
    const { browser, base, target, viewport, outDir, blocked, index } = options;
    const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        isMobile: viewport.isMobile,
        hasTouch: viewport.hasTouch,
        deviceScaleFactor: 1,
        serviceWorkers: "block",
    });
    const result = {
        path: target.path,
        name: target.name || target.path,
        viewport: viewport.name,
        url: null,
        status: null,
        h1: null,
        screenshot: null,
        pageErrors: [],
        consoleErrors: [],
        failedRequests: [],
        badResponses: [],
        assetFaults: [],
        brokenImages: [],
        overflow: null,
        retried: false,
        reasons: [],
        warnings: [],
        pass: false,
    };
    try {
        await installGuard(context, base.origin, blocked);
        const url = resolveTargetUrl(base, target.path);
        result.url = url;
        const { page, state, response, navError, retried } = await openWithRetry(
            context,
            url,
            base.origin,
            blocked,
        );
        result.retried = retried;
        result.status = response ? response.status() : null;
        if (response) {
            const mainUrl = response.url();
            const mainStatus = response.status();
            const at = state.badResponses.findIndex((r) => r.url === mainUrl && r.status === mainStatus);
            if (at !== -1) state.badResponses.splice(at, 1);
        }

        await page.waitForTimeout(250).catch(() => {});
        await scrollThrough(page);
        await page.waitForTimeout(250).catch(() => {});

        const brokenImages = await collectBrokenImages(page);
        const overflow = viewport.isMobile ? await collectOverflow(page, viewport.width) : null;
        const h1 = await collectH1(page);

        const fileName =
            String(index + 1).padStart(2, "0") + "-" + slugify(target.path) + "--" + viewport.name + ".png";
        try {
            await page.screenshot({ path: path.join(outDir, fileName), fullPage: true });
            result.screenshot = fileName;
        } catch (err) {
            result.warnings.push("screenshot failed: " + firstLine(err));
        }

        result.pageErrors = state.pageErrors;
        result.consoleErrors = state.consoleErrors;
        result.failedRequests = state.failedRequests;
        result.badResponses = state.badResponses;
        result.assetFaults = state.assetFaults;
        result.brokenImages = brokenImages;
        result.overflow = overflow;
        result.h1 = h1;

        // Fail rules.
        if (result.status === null) {
            result.reasons.push(navError ? "navigation failed: " + navError : "no document response");
        } else if (result.status >= 400) {
            result.reasons.push("http status " + result.status);
        }
        result.reasons.push(...faultReasons(state));
        if (brokenImages.length) {
            result.reasons.push(
                brokenImages.length + " broken image(s): " + truncate(brokenImages[0], 160),
            );
        }
        const serverErrors = state.badResponses.filter((r) => r.status >= 500);
        if (serverErrors.length) {
            result.reasons.push(
                serverErrors.length +
                    " same-origin request(s) with status >= 500: " +
                    truncate(serverErrors[0].url, 120) +
                    " (" +
                    serverErrors[0].status +
                    ")",
            );
        }
        if (overflow && overflow.overflow) {
            result.reasons.push(
                "horizontal overflow: scrollWidth " +
                    overflow.scrollWidth +
                    " > viewport " +
                    overflow.viewportWidth,
            );
        }

        // Route handlers do not see server redirects, so check where we ended up.
        if (result.status !== null && !isSameOrigin(page.url(), base.origin)) {
            result.reasons.push("ended up off the local site: " + truncate(page.url(), 160));
        }

        // Warnings only, never a failure.
        if (retried) result.warnings.push("first navigation timed out, this is the second try");
        if (state.failedRequests.length) {
            result.warnings.push(
                state.failedRequests.length +
                    " same-origin request(s) failed: " +
                    truncate(state.failedRequests[0].url, 120),
            );
        }
        const clientErrors = state.badResponses.filter((r) => r.status >= 400 && r.status < 500);
        if (clientErrors.length) {
            result.warnings.push(
                clientErrors.length +
                    " same-origin request(s) with status 4xx: " +
                    truncate(clientErrors[0].url, 120),
            );
        }

        result.pass = result.reasons.length === 0;
    } finally {
        await context.close().catch(() => {});
    }
    return result;
}

function isSameOrigin(url, origin) {
    try {
        return new URL(url).origin === origin;
    } catch {
        return false;
    }
}

function formatResultLine(result) {
    const head = (result.pass ? "PASS" : "FAIL") + "  " + result.path + "  " + result.viewport;
    const parts = [];
    if (result.reasons.length) parts.push(result.reasons.join("; "));
    if (result.warnings.length) parts.push("warnings: " + result.warnings.join("; "));
    return parts.length ? head + "  ->  " + parts.join("  |  ") : head;
}

function loadRoutesPages() {
    if (!fs.existsSync(ROUTES_JSON)) {
        throw new UsageError("routes.json not found beside the script: " + ROUTES_JSON);
    }
    let data;
    try {
        data = JSON.parse(fs.readFileSync(ROUTES_JSON, "utf8"));
    } catch (err) {
        throw new UsageError("routes.json is not valid JSON: " + (err && err.message));
    }
    const pages = data && Array.isArray(data.pages) ? data.pages : null;
    if (!pages) {
        throw new UsageError('routes.json must look like {"pages":[{"path":"/","name":"Home"}]}.');
    }
    const cleaned = pages
        .filter((p) => p && typeof p.path === "string" && p.path.trim())
        .map((p) => ({ path: p.path.trim(), name: p.name || p.path.trim() }));
    if (!cleaned.length) throw new UsageError("routes.json contains no pages.");
    return cleaned;
}

async function runCheck(options) {
    const { base, flags } = options;
    const outDir = resolveOutDir(flags);
    const targets = [];
    if (hasFlag(flags, "all")) {
        for (const page of loadRoutesPages()) targets.push(page);
    }
    for (const raw of options.positionals) targets.push({ path: raw.trim(), name: raw.trim() });
    if (!targets.length) {
        printUsage();
        throw new UsageError("check needs at least one path, or --all to read routes.json.");
    }
    // A bad path is a usage error before anything is driven.
    for (const target of targets) resolveTargetUrl(base, target.path);

    const reportFile = path.join(outDir, "report-check.json");
    const guard = await requireGuard(base);
    if (!guard.ok) {
        writeReport(reportFile, { command: "check", baseUrl: base.origin, guard, result: { ok: false } });
        process.exitCode = 1;
        return;
    }

    const blocked = [];
    const chromium = loadChromium();
    const browser = await chromium.launch({ channel: "chrome", headless: !options.headed });
    const results = [];
    const startedAt = new Date().toISOString();
    try {
        for (let i = 0; i < targets.length; i++) {
            for (const viewport of VIEWPORTS) {
                const result = await inspectPage({
                    browser,
                    base,
                    target: targets[i],
                    viewport,
                    outDir,
                    blocked,
                    index: i,
                });
                results.push(result);
                console.log(formatResultLine(result));
            }
        }
    } finally {
        await browser.close().catch(() => {});
    }

    const failed = results.filter((r) => !r.pass).length;
    const report = {
        command: "check",
        baseUrl: base.origin,
        startedAt,
        finishedAt: new Date().toISOString(),
        guard,
        pages: targets,
        results,
        blockedRequests: blocked,
        summary: { total: results.length, passed: results.length - failed, failed },
    };
    writeReport(reportFile, report);
    printBlocked(blocked);
    console.log("");
    console.log(failed === 0 ? "RESULT: PASS" : "RESULT: FAIL (" + failed + " of " + results.length + ")");
    process.exitCode = failed === 0 ? 0 : 1;
}

function writeReport(file, report) {
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
}

function printBlocked(blocked) {
    console.log("");
    console.log("BLOCKED REQUESTS (" + blocked.length + "):");
    if (!blocked.length) {
        console.log("  (none)");
        return;
    }
    for (const entry of blocked.slice(0, 200)) {
        console.log("  " + entry.method + " " + entry.url + "  [" + entry.reason + "]");
    }
    if (blocked.length > 200) console.log("  ... and " + (blocked.length - 200) + " more");
}

// ---------------------------------------------------------------- shot

async function performAction(page, action) {
    const kind = action.name;
    const value = action.value;
    try {
        if (kind === "click") {
            await clickVisibleText(page, value);
        } else if (kind === "click-css") {
            await clickBySelector(page, value);
        } else if (kind === "fill") {
            const eq = String(value).indexOf("=");
            if (eq === -1) {
                throw new ActionError('--fill needs selector=value, got "' + value + '".');
            }
            const selector = value.slice(0, eq).trim();
            const text = value.slice(eq + 1);
            const locator = page.locator(selector).first();
            if (!(await locator.isVisible().catch(() => false))) {
                throw new ActionError('--fill: no visible element matches "' + selector + '".');
            }
            await locator.fill(text, { timeout: 20000 });
        } else if (kind === "press") {
            await page.keyboard.press(String(value));
        } else if (kind === "wait") {
            const ms = Number(value);
            if (!Number.isFinite(ms) || ms < 0) {
                throw new ActionError('--wait needs a positive number of milliseconds, got "' + value + '".');
            }
            await page.waitForTimeout(ms);
        } else if (kind === "scroll") {
            const pixels = Number(value);
            if (String(value).trim() === "" || !Number.isFinite(pixels)) {
                throw new ActionError('--scroll needs a number of pixels, got "' + value + '".');
            }
            await page.evaluate((y) => window.scrollBy({ top: y, behavior: "instant" }), pixels);
        } else {
            throw new ActionError("Unknown action --" + kind + ".");
        }
    } catch (err) {
        if (err instanceof ActionError) throw err;
        throw new ActionError("--" + kind + ' failed: ' + firstLine(err));
    }
}

async function clickVisibleText(page, text) {
    const needle = String(text).trim();
    if (!needle) throw new ActionError("--click needs some visible text to look for.");
    const locators = [
        page.getByRole("button", { name: needle, exact: false }),
        page.getByRole("link", { name: needle, exact: false }),
        page.getByText(needle, { exact: false }),
    ];
    for (const locator of locators) {
        const count = await locator.count().catch(() => 0);
        let best = null;
        let bestArea = Number.POSITIVE_INFINITY;
        for (let i = 0; i < count; i++) {
            const element = locator.nth(i);
            const visible = await element.isVisible().catch(() => false);
            if (!visible) continue;
            const box = await element.boundingBox().catch(() => null);
            const area = box ? box.width * box.height : Number.POSITIVE_INFINITY;
            if (area < bestArea) {
                bestArea = area;
                best = element;
            }
        }
        if (best) {
            await best.click({ timeout: 20000 });
            return;
        }
    }
    throw new ActionError(
        '--click: no visible element with the text "' + needle + '" was found on ' + page.url() + ".",
    );
}

async function clickBySelector(page, selector) {
    const css = String(selector).trim();
    if (!css) throw new ActionError("--click-css needs a selector.");
    const locator = page.locator(css);
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
        const element = locator.nth(i);
        const visible = await element.isVisible().catch(() => false);
        if (!visible) continue;
        await element.click({ timeout: 20000 });
        return;
    }
    throw new ActionError(
        '--click-css: no visible element matches the selector "' + css + '" on ' + page.url() + ".",
    );
}

async function runShot(options) {
    const { base, flags } = options;
    const outDir = resolveOutDir(flags);
    const pathArg = options.positionals[0];
    if (!pathArg) {
        printUsage();
        throw new UsageError("shot needs a path.");
    }
    const mobile = hasFlag(flags, "mobile");
    const actions = flags
        .filter((f) => ACTION_FLAGS.includes(f.name))
        .map((f) => ({ name: f.name, value: f.value }));
    // A bad path is a usage error before anything is driven.
    const url = resolveTargetUrl(base, pathArg);

    const stem = slugify(pathArg) + (mobile ? "-mobile" : "");
    const reportFile = path.join(outDir, "report-shot-" + stem + ".json");
    const fileName = "shot-" + stem + ".png";
    // A screenshot left over from an earlier run must not pass for this one.
    fs.rmSync(path.join(outDir, fileName), { force: true });

    const guard = await requireGuard(base);
    if (!guard.ok) {
        writeReport(reportFile, {
            command: "shot",
            baseUrl: base.origin,
            path: pathArg,
            guard,
            result: { ok: false },
        });
        process.exitCode = 1;
        return;
    }

    const blocked = [];
    const chromium = loadChromium();
    const browser = await chromium.launch({ channel: "chrome", headless: !options.headed });
    const viewport = mobile ? VIEWPORTS[1] : VIEWPORTS[0];
    const info = { url: null, status: null, title: null, h1: null, text: null, screenshot: null };
    const reasons = [];
    let faults = null;
    try {
        const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            isMobile: viewport.isMobile,
            hasTouch: viewport.hasTouch,
            deviceScaleFactor: 1,
            serviceWorkers: "block",
        });
        try {
            await installGuard(context, base.origin, blocked);
            const { page, state, response, navError } = await openWithRetry(context, url, base.origin, blocked);
            faults = state;
            info.status = response ? response.status() : null;
            if (navError) {
                reasons.push("navigation failed: " + navError);
            } else if (info.status === null) {
                reasons.push("no document response");
            } else if (info.status >= 400) {
                reasons.push("http status " + info.status);
            }
            if (!navError) {
                // Late errors, such as hydration faults, get a moment to show.
                await page.waitForTimeout(500);
                try {
                    for (const action of actions) {
                        await performAction(page, action);
                        // A click can navigate or fetch; let it settle before the next step.
                        await page.waitForTimeout(400);
                        await page.waitForLoadState("networkidle", { timeout: IDLE_WAIT_MS }).catch(() => {});
                    }
                } catch (err) {
                    reasons.push(firstLine(err));
                }
                if (!isSameOrigin(page.url(), base.origin)) {
                    reasons.push("ended up off the local site: " + truncate(page.url(), 160));
                }
            }
            // Saved even on a failure: it is the picture of the fault.
            try {
                await page.screenshot({ path: path.join(outDir, fileName) });
                info.screenshot = fileName;
            } catch (err) {
                reasons.push("screenshot failed: " + firstLine(err));
            }
            info.url = page.url();
            info.title = await page.title().catch(() => null);
            info.h1 = await collectH1(page);
            info.text = await collectVisibleText(page, TEXT_LIMIT);
            reasons.push(...faultReasons(state));
        } finally {
            await context.close().catch(() => {});
        }
    } catch (err) {
        reasons.push(firstLine(err));
    } finally {
        await browser.close().catch(() => {});
    }

    const ok = reasons.length === 0;
    writeReport(reportFile, {
        command: "shot",
        baseUrl: base.origin,
        path: pathArg,
        actions: actions.map((a) => a.name + " " + a.value),
        guard,
        result: ok ? { ok } : { ok, reasons },
        page: info,
        faults,
        blockedRequests: blocked,
    });

    console.log("URL: " + (info.url || "(none)"));
    console.log("STATUS: " + (info.status === null ? "(none)" : info.status));
    console.log("TITLE: " + (info.title || "(none)"));
    console.log("H1: " + (info.h1 || "(none)"));
    console.log("SCREENSHOT: " + (info.screenshot || "(none)"));
    console.log("TEXT:");
    console.log(info.text || "(no visible text)");
    printBlocked(blocked);
    console.log("");
    for (const reason of reasons) console.log("FAILED: " + reason);
    console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
    process.exitCode = ok ? 0 : 1;
}

// ---------------------------------------------------------------- selftest

// Key names only. A value is never kept, printed or written to a report.
function secretKeysInEnvFiles() {
    const found = [];
    for (const name of ENV_FILES) {
        let text;
        try {
            text = fs.readFileSync(path.join(REPO_ROOT, "v2", name), "utf8");
        } catch (err) {
            if (err && err.code === "ENOENT") continue;
            found.push(name + ": could not be read (" + ((err && err.code) || "error") + ")");
            continue;
        }
        for (const match of text.replace(/\r\n?/g, "\n").matchAll(ENV_LINE)) {
            const key = match[1];
            if (key.startsWith("NEXT_PUBLIC_")) continue;
            // Anything not shaped like a variable name could be a stray piece of a value.
            const shown = /^[A-Z][A-Z0-9_]{0,63}$/.test(key) ? key : "(a key with an unusual name)";
            found.push(name + ": " + shown);
        }
    }
    return found;
}

async function runGuardProbes(base) {
    const checks = [];
    const record = (name, ok, detail) => {
        checks.push({ name, ok: !!ok, detail: detail || "" });
    };

    // 0. Nothing secret within reach of the dev server.
    const fileKeys = secretKeysInEnvFiles();
    record("env files hold only NEXT_PUBLIC_ keys", fileKeys.length === 0, fileKeys.join(", "));
    const shellKeys = SECRET_ENV_NAMES.filter((name) => process.env[name] !== undefined);
    record("no secret names in this shell", shellKeys.length === 0, shellKeys.join(", "));

    // 1. The base URL rail refuses anything remote, without needing a browser.
    const badBases = [
        "https://www.samwillsmixing.com",
        "http://localhost.evil.com",
        "http://user@localhost:3100",
        "https://samwillsmixing.com/api/contact",
    ];
    for (const candidate of badBases) {
        let refused = false;
        let message = "";
        try {
            resolveBaseUrl(candidate);
        } catch (err) {
            refused = true;
            message = firstLine(err);
        }
        record("base URL refused: " + candidate, refused, message);
    }
    for (const candidate of ["http://localhost:3100", "http://127.0.0.1:3100", "https://localhost:8443"]) {
        let accepted = false;
        try {
            resolveBaseUrl(candidate);
            accepted = true;
        } catch {
            accepted = false;
        }
        record("base URL accepted: " + candidate, accepted);
    }

    // 2. The guard really stops a mutating request from reaching the network.
    const blocked = [];
    const responses = [];
    const chromium = loadChromium();
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
        const context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
            serviceWorkers: "block",
        });
        try {
            await installGuard(context, base.origin, blocked);
            context.on("response", (res) => {
                responses.push({ url: res.url(), status: res.status() });
            });
            const { page, navError } = await openWithRetry(context, base.origin + "/", base.origin, blocked);
            record("opened " + base.origin + "/", !navError, navError || "");

            const outcome = await page
                .evaluate(async () => {
                    const target = "/api/__guard_selftest";
                    let fetchOutcome = "resolved";
                    let fetchDetail = "";
                    try {
                        const res = await fetch(target, {
                            method: "POST",
                            body: "verify-site-guard-selftest",
                        });
                        fetchOutcome = "resolved";
                        fetchDetail = "status " + res.status;
                    } catch (err) {
                        fetchOutcome = "rejected";
                        fetchDetail = String((err && err.message) || err);
                    }
                    let beaconOutcome = "unknown";
                    try {
                        const ok = navigator.sendBeacon(target, "verify-site-guard-selftest");
                        beaconOutcome = ok ? "sent" : "blocked";
                    } catch {
                        beaconOutcome = "threw";
                    }
                    let log = [];
                    try {
                        log = JSON.parse(JSON.stringify(window.__verifyGuardLog || []));
                    } catch {
                        log = [];
                    }
                    return { fetchOutcome, fetchDetail, beaconOutcome, log };
                })
                .catch((err) => ({
                    fetchOutcome: "evaluate failed",
                    fetchDetail: firstLine(err),
                    beaconOutcome: "unknown",
                    log: [],
                }));

            record(
                "fetch POST never reached the network",
                outcome.fetchOutcome === "rejected",
                outcome.fetchOutcome + " " + truncate(outcome.fetchDetail, 120),
            );
            record(
                "sendBeacon never reached the network",
                outcome.beaconOutcome === "blocked",
                outcome.beaconOutcome,
            );

            const fetchLogged = outcome.log.some((e) => e.kind === "fetch" && e.path === "/api/__guard_selftest");
            const beaconLogged = outcome.log.some((e) => e.kind === "beacon" && e.path === "/api/__guard_selftest");
            record("guard recorded the fetch attempt", fetchLogged);
            record("guard recorded the sendBeacon attempt", beaconLogged);

            const blockedByGuard = blocked.filter((b) => b.url.includes("/api/__guard_selftest"));
            record(
                "route guard aborted the POST",
                blockedByGuard.length > 0,
                blockedByGuard.length ? blockedByGuard[0].method + " " + blockedByGuard[0].url : "not in the blocked list",
            );
            const responsesSeen = responses.filter((r) => r.url.includes("/api/__guard_selftest"));
            record(
                "no response ever came back for the POST",
                responsesSeen.length === 0,
                responsesSeen.length ? responsesSeen[0].status + " " + responsesSeen[0].url : "",
            );

            // 3. Admin and cron stay blocked even for a plain GET.
            for (const probe of GUARD_GET_PROBES) {
                const url = base.origin + probe;
                const got = await page
                    .evaluate(async (target) => {
                        try {
                            const res = await fetch(target);
                            return "resolved, status " + res.status;
                        } catch {
                            return "rejected";
                        }
                    }, probe)
                    .catch((err) => "evaluate failed: " + firstLine(err));
                const stopped = blocked.some(
                    (b) => b.method === "GET" && b.url === url && b.reason === "admin/cron path is blocked",
                );
                const answered = responses.some((r) => r.url === url);
                record("route guard blocked GET " + probe, got === "rejected" && stopped && !answered, got);
            }
        } finally {
            await context.close().catch(() => {});
        }
    } finally {
        await browser.close().catch(() => {});
    }

    return { checks, blocked, failed: checks.filter((c) => !c.ok).length };
}

function formatProbe(probe) {
    return (probe.ok ? "PASS  " : "FAIL  ") + probe.name + (probe.detail ? "  [" + probe.detail + "]" : "");
}

// check and shot call this first, so nobody can skip the self-test.
async function requireGuard(base) {
    const { checks, failed } = await runGuardProbes(base);
    const summary = { ok: failed === 0, total: checks.length, failed: checks.filter((c) => !c.ok) };
    if (summary.ok) {
        console.log("GUARD: PASS (" + checks.length + " probes)");
        return summary;
    }
    for (const probe of summary.failed) console.log(formatProbe(probe));
    console.log("");
    console.log("RESULT: FAIL (guard self-test failed, nothing was driven)");
    return summary;
}

async function runSelftest(options) {
    const { checks, blocked, failed } = await runGuardProbes(options.base);
    for (const probe of checks) console.log(formatProbe(probe));
    printBlocked(blocked);
    console.log("");
    console.log(failed === 0 ? "RESULT: PASS" : "RESULT: FAIL (" + failed + " of " + checks.length + ")");
    process.exitCode = failed === 0 ? 0 : 1;
}

// ---------------------------------------------------------------- main

async function main() {
    const argv = process.argv.slice(2);
    const command = argv[0];
    if (!command || command === "-h" || command === "--help") {
        printUsage();
        process.exitCode = 2;
        return;
    }
    let parsed;
    try {
        parsed = parseArgs(argv.slice(1));
    } catch (err) {
        console.error("ERROR: " + firstLine(err));
        printUsage();
        process.exitCode = 2;
        return;
    }
    const flags = parsed.flags;
    const headed = hasFlag(flags, "headed");
    let base;
    try {
        base = resolveBaseUrl(
            flagValue(flags, "base") || process.env.VERIFY_BASE_URL || "http://localhost:3100",
        );
    } catch (err) {
        console.error("ERROR: " + firstLine(err));
        process.exitCode = 2;
        return;
    }

    try {
        if (command === "check") {
            await runCheck({ base, flags, positionals: parsed.positionals, headed });
        } else if (command === "shot") {
            await runShot({ base, flags, positionals: parsed.positionals, headed });
        } else if (command === "selftest") {
            await runSelftest({ base, flags, positionals: parsed.positionals, headed });
        } else {
            console.error('Unknown command "' + command + '".');
            printUsage();
            process.exitCode = 2;
        }
    } catch (err) {
        if (err instanceof UsageError) {
            console.error("ERROR: " + firstLine(err));
            process.exitCode = 2;
            return;
        }
        console.error("ERROR: " + ((err && err.stack) || err));
        process.exitCode = 1;
    }
}

main();
