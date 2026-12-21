const { test } = require("node:test");
const assert = require("node:assert/strict");
const { smoke } = require("../scripts/public-smoke");

const origin = "https://blastgroup.org";

test("valid health, agenda and browser config pass without sending events", async () => {
  const requests = [];
  const result = await smoke({ fetcher(url, options) {
    requests.push([url.pathname, options.method || "GET", options.headers.Origin]);
    const body = {
      "/api/health": { ok: true },
      "/api/mentorship/availability": { slots: [{ start: "2030-01-01T15:00:00Z" }] },
      "/api/v1/tracking/site-events/config": { ga4_measurement_id: "G-TEST" },
    }[url.pathname];
    return Promise.resolve(Response.json(body, { headers: { "Access-Control-Allow-Origin": origin } }));
  } });
  assert.deepEqual(result.map(({ status }) => status), ["PASS", "PASS", "PASS"]);
  assert.deepEqual(requests, [
    ["/api/health", "GET", undefined],
    ["/api/mentorship/availability", "GET", origin],
    ["/api/v1/tracking/site-events/config", "GET", origin],
  ]);
});

test("classifies Cloudflare tunnel error instead of reporting an app failure", async () => {
  const result = await smoke({ fetcher: async () => new Response("error code: 1033", { status: 530 }) });
  assert.ok(result.every(({ status, detail }) => status === "FAIL" && detail.includes("1033")));
});

test("empty agenda warns, but an absent measurement ID fails", async () => {
  const result = await smoke({ fetcher: async (url) => Response.json(
    url.pathname === "/api/health" ? { ok: true }
      : url.pathname.endsWith("/availability") ? { slots: [] } : {},
    { headers: { "Access-Control-Allow-Origin": origin } }
  ) });
  assert.deepEqual(result.map(({ status }) => status), ["PASS", "WARN", "FAIL"]);
});

test("detects failed browser CORS despite successful HTTP responses", async () => {
  const result = await smoke({ fetcher: async () => Response.json({ ok: true }) });
  assert.equal(result[0].status, "PASS");
  assert.ok(result.slice(1).every(({ status, detail }) => status === "FAIL" && detail.includes("CORS")));
});
