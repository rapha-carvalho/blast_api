const { parseArgs } = require("node:util");

const PUBLIC_ORIGIN = "https://blastgroup.org";
const DEFAULT_API = "https://api.blastgroup.org";

const checks = [
  {
    name: "API health",
    path: "/api/health",
    validate: (data) => data?.ok === true ? null : "missing healthy API response",
  },
  {
    name: "Mentorship availability",
    path: "/api/mentorship/availability",
    browser: true,
    validate: (data) => Array.isArray(data?.slots) ? null : "missing slots array",
    note: (data) => data.slots.length === 0 ? "no slots returned; confirm that is intentional" : null,
  },
  {
    name: "Browser GA4 config",
    path: "/api/v1/tracking/site-events/config",
    browser: true,
    validate: (data) => /^G-[A-Z0-9]+$/i.test(data?.ga4_measurement_id || "")
      ? null : "no valid browser measurement ID configured",
  },
];

async function checkEndpoint({ name, path, browser, validate, note }, api, origin, fetcher) {
  try {
    const response = await fetcher(new URL(path, api), {
      headers: browser ? { Accept: "application/json", Origin: origin } : { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 530 && /\b1033\b/.test(await response.text())) {
      return { name, status: "FAIL", detail: "HTTP 530 / Cloudflare 1033: no healthy tunnel connector" };
    }
    if (!response.ok) return { name, status: "FAIL", detail: `HTTP ${response.status}` };

    const allowedOrigin = response.headers.get("Access-Control-Allow-Origin");
    if (browser && allowedOrigin !== origin && allowedOrigin !== "*") {
      return { name, status: "FAIL", detail: `CORS does not allow ${origin}` };
    }

    let data;
    try {
      data = await response.json();
    } catch {
      return { name, status: "FAIL", detail: "response is not valid JSON" };
    }
    const issue = validate(data);
    if (issue) return { name, status: "FAIL", detail: issue };
    const notice = note?.(data);
    return notice ? { name, status: "WARN", detail: notice } : { name, status: "PASS", detail: "HTTP 200" };
  } catch (error) {
    const detail = error.name === "TimeoutError" ? "request timed out" : "request failed";
    return { name, status: "FAIL", detail };
  }
}

function smoke({ api = DEFAULT_API, origin = PUBLIC_ORIGIN, fetcher = fetch } = {}) {
  return Promise.all(checks.map((check) => checkEndpoint(check, api, origin, fetcher)));
}

async function main() {
  const { values } = parseArgs({
    options: { api: { type: "string" }, origin: { type: "string" } },
  });
  const results = await smoke(values);
  for (const { name, status, detail } of results) console.log(`${status} ${name}: ${detail}`);
  process.exitCode = results.some((result) => result.status === "FAIL") ? 1 : 0;
}

if (require.main === module) {
  main().catch(() => {
    console.error("Usage: npm run smoke:public -- [--api https://api.example.com] [--origin https://example.com]");
    process.exitCode = 1;
  });
}

module.exports = { smoke };
