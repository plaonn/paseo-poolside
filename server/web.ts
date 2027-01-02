import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { dashboardCss, dashboardScript } from "../shared/dashboard-core";
import { POOLSIDE_LOGO_URI } from "../shared/brand";
import {
  FAVICON_ICO,
  ICON_192,
  ICON_512,
} from "../shared/web-icons";
import type { PublicUsageDoc } from "../shared/public-view";
import {
  WEB_HOST,
  webPortSchema,
  type WebSettingsValues,
  type WebStatus,
} from "../shared/web";

const MAX_URL_LENGTH = 512;

const COMMON_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export const HTML_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// Only for the page itself, and only when the host opted in. The directive is
// left out rather than widened: "*" does not match browser extension origins.
export const EMBED_HTML_CSP = HTML_CSP.replace("; frame-ancestors 'none'", "");
export const ASSET_CSP = "default-src 'none'; frame-ancestors 'none'";

const HTML_BODY = Buffer.from(
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>Poolside</title>
  <meta name="theme-color" content="#141517">
  <link rel="icon" href="./favicon.ico" sizes="16x16 32x32" type="image/x-icon">
  <link rel="icon" href="./icon-192.png" sizes="192x192" type="image/png">
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="stylesheet" href="./style.css">
</head>
<body>
  <header class="web-head">
    <div class="web-title">
      <img class="web-logo" src="${POOLSIDE_LOGO_URI}" width="24" height="24" alt="">
      <h1>Poolside</h1>
    </div>
  </header>
  <div id="meta" role="status">Loading…</div>
  <main id="app"></main>
  <footer class="web-footer"><a href="https://github.com/plaonn/paseo-poolside" target="_blank" rel="noopener noreferrer"><svg class="gh-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" fill="currentColor"/></svg><span>Poolside on GitHub</span></a></footer>
  <script src="./app.js" defer></script>
</body>
</html>
`,
  "utf8",
);

const CSS_BODY = Buffer.from(dashboardCss("web"), "utf8");
const JS_BODY = Buffer.from(dashboardScript("web"), "utf8");
const MANIFEST_BODY = Buffer.from(JSON.stringify({
  name: "Poolside", short_name: "Poolside",
  start_url: "./", scope: "./", display: "standalone",
  background_color: "#141517", theme_color: "#141517",
  icons: [
    { src: "./icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "./icon-512.png", sizes: "512x512", type: "image/png" },
  ],
}), "utf8");
const NOT_FOUND_BODY = Buffer.from("Not Found\n", "utf8");
const BAD_REQUEST_BODY = Buffer.from("Bad Request\n", "utf8");
const FORBIDDEN_BODY = Buffer.from("Forbidden\n", "utf8");
const METHOD_NOT_ALLOWED_BODY = Buffer.from("Method Not Allowed\n", "utf8");
const UNAVAILABLE_JSON_BODY = Buffer.from('{"error":"unavailable"}\n', "utf8");

function send(
  res: ServerResponse,
  status: number,
  body: Buffer,
  contentType: string,
  csp: string,
  headOnly: boolean,
  extraHeaders?: Record<string, string>,
  framable = false,
) {
  const { "X-Frame-Options": frameOptions, ...headers } = COMMON_HEADERS;
  res.writeHead(status, {
    ...headers,
    ...(!framable && { "X-Frame-Options": frameOptions }),
    "Content-Security-Policy": csp,
    "Content-Type": contentType,
    "Content-Length": String(body.byteLength),
    ...extraHeaders,
  });
  if (headOnly) res.end();
  else res.end(body);
}

function parseRoute(rawUrl: string | undefined): string | null {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > MAX_URL_LENGTH ||
    !rawUrl.startsWith("/") ||
    /[\x00-\x1f\x7f\\]/.test(rawUrl)
  ) {
    return null;
  }
  const q = rawUrl.indexOf("?");
  const rawPath = q < 0 ? rawUrl : rawUrl.slice(0, q);
  if (rawPath.includes("..") || /%(?:2f|5c|00)/i.test(rawPath)) return null;
  return rawPath;
}

// A page on another site can point its own name at 127.0.0.1 (DNS rebinding) and
// read this server as same-origin. Its Host header still carries that name. The
// port is not checked, so a local port forward keeps working.
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/;

function isLoopbackRequest(req: IncomingMessage) {
  let hosts = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i].toLowerCase() === "host") hosts++;
  const host = req.headers.host?.toLowerCase();
  if (hosts !== 1 || !host || !LOOPBACK_HOST.test(host)) return false;
  const origin = req.headers.origin;
  return origin === undefined || origin.toLowerCase() === `http://${host}`;
}

export function createWebRequestHandler(
  readUsage: () => PublicUsageDoc,
  // Read on every request, so the setting applies without rebinding.
  allowEmbed: () => boolean = () => false,
) {
  return function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const method = req.method ?? "";
    if (!isLoopbackRequest(req)) {
      send(
        res,
        403,
        FORBIDDEN_BODY,
        "text/plain; charset=utf-8",
        ASSET_CSP,
        method === "HEAD",
      );
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      send(
        res,
        405,
        METHOD_NOT_ALLOWED_BODY,
        "text/plain; charset=utf-8",
        ASSET_CSP,
        false,
        { Allow: "GET, HEAD" },
      );
      return;
    }
    const headOnly = method === "HEAD";
    const route = parseRoute(req.url);
    if (route === null) {
      send(
        res,
        400,
        BAD_REQUEST_BODY,
        "text/plain; charset=utf-8",
        ASSET_CSP,
        headOnly,
      );
      return;
    }

    switch (route) {
      case "/": {
        const framable = allowEmbed();
        send(
          res,
          200,
          HTML_BODY,
          "text/html; charset=utf-8",
          framable ? EMBED_HTML_CSP : HTML_CSP,
          headOnly,
          undefined,
          framable,
        );
        return;
      }
      case "/style.css":
        send(res, 200, CSS_BODY, "text/css; charset=utf-8", ASSET_CSP, headOnly);
        return;
      case "/app.js":
        send(
          res,
          200,
          JS_BODY,
          "text/javascript; charset=utf-8",
          ASSET_CSP,
          headOnly,
        );
        return;
      case "/favicon.ico":
        send(res, 200, FAVICON_ICO, "image/x-icon", ASSET_CSP, headOnly);
        return;
      case "/icon-192.png":
        send(res, 200, ICON_192, "image/png", ASSET_CSP, headOnly);
        return;
      case "/icon-512.png":
        send(res, 200, ICON_512, "image/png", ASSET_CSP, headOnly);
        return;
      case "/manifest.webmanifest":
        send(res, 200, MANIFEST_BODY, "application/manifest+json; charset=utf-8", ASSET_CSP, headOnly);
        return;
      case "/usage.json": {
        try {
          const body = Buffer.from(JSON.stringify(readUsage()), "utf8");
          send(
            res,
            200,
            body,
            "application/json; charset=utf-8",
            ASSET_CSP,
            headOnly,
          );
        } catch {
          send(
            res,
            500,
            UNAVAILABLE_JSON_BODY,
            "application/json; charset=utf-8",
            ASSET_CSP,
            headOnly,
          );
        }
        return;
      }
      default:
        send(
          res,
          404,
          NOT_FOUND_BODY,
          "text/plain; charset=utf-8",
          ASSET_CSP,
          headOnly,
        );
    }
  };
}

export type RunningWebServer = {
  readonly host: typeof WEB_HOST;
  readonly port: number;
  readonly server: Server;
  close(): Promise<void>;
};

function sanitizeBindError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (
    code === "EADDRINUSE" ||
    code === "EACCES" ||
    code === "EADDRNOTAVAIL"
  ) {
    return code;
  }
  return "error";
}

function isValidPort(port: number, allowEphemeralPort: boolean): boolean {
  if (allowEphemeralPort && port === 0) return true;
  return webPortSchema.safeParse(port).success;
}

export function startWebServer(
  readUsage: () => PublicUsageDoc,
  port: number,
  options?: { allowEphemeralPort?: boolean; allowEmbed?: () => boolean },
): Promise<RunningWebServer> {
  const allowEphemeralPort = Boolean(options?.allowEphemeralPort);
  if (!isValidPort(port, allowEphemeralPort)) {
    return Promise.reject(Object.assign(new Error("Invalid port"), { code: "EINVAL" }));
  }

  const server = createServer(
    createWebRequestHandler(readUsage, options?.allowEmbed),
  );
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 64;

  let closing: Promise<void> | null = null;
  const close = () => {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
    return closing;
  };

  return new Promise<RunningWebServer>((resolve, reject) => {
    const onStartupError = (err: Error) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onStartupError);
      // Keep an error listener attached after startup so socket/server errors
      // never crash the host plugin process.
      server.on("error", () => {});
      const addr = server.address() as AddressInfo | null;
      const boundPort = addr?.port ?? port;
      resolve({ host: WEB_HOST, port: boundPort, server, close });
    };
    server.once("error", onStartupError);
    server.once("listening", onListening);
    server.listen(port, WEB_HOST);
  });
}

export function createWebController(
  readUsage: () => PublicUsageDoc,
  options?: { allowEphemeralPort?: boolean },
) {
  const allowEphemeralPort = Boolean(options?.allowEphemeralPort);
  let active: RunningWebServer | null = null;
  let configuredPort: number | null = null;
  let disposed = false;
  let allowEmbed = false;
  let current: WebStatus = {
    enabled: false,
    listening: false,
    port: null,
    error: null,
  };
  let queue: Promise<WebStatus> = Promise.resolve(current);

  async function stopActive() {
    const prev = active;
    active = null;
    configuredPort = null;
    if (prev) await prev.close();
  }

  function apply(
    config:
      | (Omit<WebSettingsValues, "allowEmbed"> & { allowEmbed?: boolean })
      | null,
  ): Promise<WebStatus> {
    const run = async (): Promise<WebStatus> => {
      // Anything but an explicit, valid opt-in refuses framing.
      allowEmbed = config?.allowEmbed === true;
      if (disposed) {
        await stopActive();
        current = { enabled: false, listening: false, port: null, error: null };
        return current;
      }
      if (!config) {
        await stopActive();
        current = {
          enabled: false,
          listening: false,
          port: null,
          error: "invalid_config",
        };
        return current;
      }
      if (!config.enabled) {
        await stopActive();
        current = { enabled: false, listening: false, port: null, error: null };
        return current;
      }
      if (!isValidPort(config.port, allowEphemeralPort)) {
        await stopActive();
        current = {
          enabled: true,
          listening: false,
          port: null,
          error: "invalid_port",
        };
        return current;
      }
      if (active && configuredPort === config.port) {
        current = {
          enabled: true,
          listening: true,
          port: active.port,
          error: null,
        };
        return current;
      }
      await stopActive();
      try {
        const started = await startWebServer(readUsage, config.port, {
          allowEphemeralPort,
          allowEmbed: () => allowEmbed,
        });
        if (disposed) {
          await started.close();
          current = { enabled: false, listening: false, port: null, error: null };
          return current;
        }
        active = started;
        configuredPort = config.port;
        current = {
          enabled: true,
          listening: true,
          port: started.port,
          error: null,
        };
        return current;
      } catch (err) {
        current = {
          enabled: true,
          listening: false,
          port: config.port,
          error: sanitizeBindError(err),
        };
        return current;
      }
    };
    queue = queue.then(run, run);
    return queue;
  }

  return {
    apply,
    ready: (): Promise<WebStatus> => queue.then(() => ({ ...current })),
    status: (): WebStatus => ({ ...current }),
    close(): Promise<void> {
      disposed = true;
      return apply({ enabled: false, port: 0 }).then(() => {});
    },
  };
}
