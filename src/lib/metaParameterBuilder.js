const { ParamBuilder, PlainDataObject, PII_DATA_TYPE } = require("capi-param-builder-nodejs");
const config = require("../config");

const META_COOKIE_NAMES = new Set(["_fbc", "_fbp"]);

function cleanString(value, maxLength = 4000) {
  const text = String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (!text) return undefined;
  return text.length <= maxLength ? text : text.slice(0, maxLength);
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function readHeader(req, name) {
  const headers = (req && req.headers) || {};
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function buildQueryParams(pageUrl, trackingEvent) {
  const params = {};
  if (pageUrl) {
    for (const [key, value] of pageUrl.searchParams.entries()) {
      params[key] = value;
    }
  }

  const attribution = trackingEvent.attribution || {};
  const fbclid = cleanString(attribution.fbclid);
  if (fbclid) {
    params.fbclid = fbclid;
  }

  return params;
}

function buildCookies(trackingEvent) {
  const client = trackingEvent.client || {};
  const cookies = {};
  const fbc = cleanString(client.fbc);
  const fbp = cleanString(client.fbp);

  if (fbc) cookies._fbc = fbc;
  if (fbp) cookies._fbp = fbp;

  return cookies;
}

function resolveRequestHost(pageUrl, req) {
  if (pageUrl && pageUrl.host) {
    return pageUrl.host;
  }
  return cleanString(readHeader(req, "host")) || "";
}

function resolveRequestScheme(pageUrl, req) {
  if (pageUrl && pageUrl.protocol) {
    return pageUrl.protocol.replace(/:$/, "");
  }

  const forwardedProto = cleanString(readHeader(req, "x-forwarded-proto"));
  if (forwardedProto) {
    return forwardedProto.split(",")[0].trim();
  }

  return cleanString(req && req.protocol) || (req && req.secure ? "https" : "http");
}

function resolveRequestUri(pageUrl, req) {
  if (pageUrl) {
    return `${pageUrl.pathname}${pageUrl.search}`;
  }
  return cleanString((req && (req.originalUrl || req.url)) || "");
}

function resolveReferrer(trackingEvent, req) {
  const client = trackingEvent.client || {};
  return (
    cleanString(client.referrer, 2000) ||
    cleanString(client.landing_referrer, 2000) ||
    cleanString(readHeader(req, "referer"), 2000) ||
    cleanString(readHeader(req, "referrer"), 2000) ||
    null
  );
}

function resolveXForwardedFor(req) {
  return cleanString(readHeader(req, "cf-connecting-ip"), 2000) || cleanString(readHeader(req, "x-forwarded-for"), 2000) || null;
}

function resolveRemoteAddress(trackingEvent, req) {
  const client = trackingEvent.client || {};
  return (
    cleanString(client.ip_address, 120) ||
    cleanString(req && req.ip, 120) ||
    cleanString(req && req.socket && req.socket.remoteAddress, 120) ||
    null
  );
}

function buildPlainDataObject(trackingEvent, req) {
  const client = trackingEvent.client || {};
  const pageUrl = parseUrl(client.page_location);
  return new PlainDataObject(
    resolveRequestHost(pageUrl, req),
    buildQueryParams(pageUrl, trackingEvent),
    buildCookies(trackingEvent),
    resolveReferrer(trackingEvent, req),
    resolveXForwardedFor(req),
    resolveRemoteAddress(trackingEvent, req),
    resolveRequestScheme(pageUrl, req),
    resolveRequestUri(pageUrl, req)
  );
}

function sanitizeCookieSettings(cookie) {
  if (!cookie || !META_COOKIE_NAMES.has(cookie.name)) {
    return undefined;
  }

  const name = cleanString(cookie.name, 20);
  const value = cleanString(cookie.value);
  const domain = cleanString(cookie.domain, 255);
  const maxAge = Number.parseInt(cookie.maxAge, 10);

  if (!name || !value || !Number.isFinite(maxAge) || maxAge <= 0) {
    return undefined;
  }

  return {
    name,
    value,
    maxAge,
    domain,
  };
}

function buildMetaParameterData(trackingEvent, req) {
  try {
    const builder = new ParamBuilder(config.trackingAllowedHostnames);
    const cookiesToSet = builder.processRequestFromContext(buildPlainDataObject(trackingEvent, req)) || [];

    return {
      status: "ok",
      fbc: cleanString(builder.getFbc()),
      fbp: cleanString(builder.getFbp()),
      client_ip_address: cleanString(builder.getClientIpAddress(), 2000),
      event_source_url: cleanString(builder.getEventSourceUrl(), 4000),
      referrer_url: cleanString(builder.getReferrerUrl(), 4000),
      cookies_to_set: cookiesToSet.map(sanitizeCookieSettings).filter(Boolean),
    };
  } catch (error) {
    return {
      status: "error",
      error: cleanString(error && error.message, 500) || "parameter_builder_failed",
      cookies_to_set: [],
    };
  }
}

function normalizeAndHashMetaPii(value, dataType) {
  const text = cleanString(value);
  if (!text) {
    return undefined;
  }

  try {
    const builder = new ParamBuilder(config.trackingAllowedHostnames);
    const hashed = builder.getNormalizedAndHashedPII(text, dataType);
    return cleanString(hashed, 255);
  } catch {
    return undefined;
  }
}

function isSecureRequest(req) {
  const forwardedProto = cleanString(readHeader(req, "x-forwarded-proto"));
  if (forwardedProto && forwardedProto.split(",")[0].trim().toLowerCase() === "https") {
    return true;
  }
  return Boolean(req && (req.secure || req.protocol === "https"));
}

function buildSetCookieHeader(cookie, req) {
  if (!cookie || !cookie.name || !cookie.value) {
    return undefined;
  }

  const parts = [
    `${cookie.name}=${encodeURIComponent(cookie.value)}`,
    `Max-Age=${cookie.maxAge}`,
    "Path=/",
    "SameSite=Lax",
  ];

  if (cookie.domain) {
    parts.push(`Domain=${cookie.domain}`);
  }
  if (isSecureRequest(req)) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function appendMetaParameterCookies(res, cookiesToSet, req) {
  if (!res || !Array.isArray(cookiesToSet) || cookiesToSet.length === 0) {
    return [];
  }

  const headers = cookiesToSet.map((cookie) => buildSetCookieHeader(cookie, req)).filter(Boolean);
  if (headers.length === 0) {
    return [];
  }

  if (typeof res.append === "function") {
    res.append("Set-Cookie", headers);
  } else if (typeof res.setHeader === "function") {
    const existing = res.getHeader && res.getHeader("Set-Cookie");
    const nextValue = existing ? [].concat(existing, headers) : headers;
    res.setHeader("Set-Cookie", nextValue);
  }

  return headers;
}

module.exports = {
  appendMetaParameterCookies,
  buildMetaParameterData,
  normalizeAndHashMetaPii,
  PII_DATA_TYPE,
  _test: {
    buildPlainDataObject,
    buildSetCookieHeader,
  },
};
