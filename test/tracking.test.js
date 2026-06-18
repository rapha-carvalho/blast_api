const test = require("node:test");
const assert = require("node:assert/strict");

const siteTrackingRouter = require("../src/routes/siteTracking");
const trackingDispatch = require("../src/lib/trackingDispatch");
const metaParameterBuilder = require("../src/lib/metaParameterBuilder");

function makeTrackingEvent(overrides = {}) {
  return {
    source_app: "blastgroup_site",
    event_name: "view_content",
    event_id: "evt_1",
    event_time: 1760000000,
    idempotency_key: "evt_1",
    client: {
      page_location: "https://blastgroup.org/cursos/sql-zero-avancado/?utm_source=google",
      referrer: "",
      ga_client_id: "123456.1760000000",
      ga_session_id: "1760000000",
      session_started_at: 1760000000,
      landing_page_location: "https://blastgroup.org/cursos/sql-zero-avancado/?utm_source=google",
      landing_referrer: "",
    },
    attribution: {
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "sql_course",
      utm_content: "hero",
      utm_term: "sql",
      gclid: "test-gclid",
    },
    metadata: {
      page_path: "/cursos/sql-zero-avancado/?utm_source=google",
      landing_page_path: "/cursos/sql-zero-avancado/?utm_source=google",
      page_title: "SQL do Zero ao Avancado | Blast",
      page_type: "course_landing",
      content_name: "SQL do Zero ao Avancado",
      content_category: "course",
      content_id: "sql-zero-avancado",
    },
    commerce: {
      currency: "BRL",
      value: 249,
      items: [
        {
          item_id: "sql-zero-avancado",
          item_name: "SQL do Zero ao Avancado",
          item_category: "course",
          price: 249,
          quantity: 1,
        },
      ],
    },
    ...overrides,
  };
}

test("GA4 payload is skipped when client_id is missing", () => {
  const event = makeTrackingEvent({
    client: {
      ...makeTrackingEvent().client,
      ga_client_id: "",
    },
  });

  assert.equal(trackingDispatch._test.buildGa4Payload(event), undefined);
});

test("GA4 payload is skipped when session_id is missing or invalid", () => {
  const event = makeTrackingEvent({
    client: {
      ...makeTrackingEvent().client,
      ga_session_id: "abc",
    },
  });

  assert.equal(trackingDispatch._test.buildGa4Payload(event), undefined);
});

test("GA4 payload sends campaign_details before the mapped event", () => {
  const payload = trackingDispatch._test.buildGa4Payload(makeTrackingEvent());

  assert.equal(payload.client_id, "123456.1760000000");
  assert.equal(payload.events[0].name, "campaign_details");
  assert.equal(payload.events[0].params.source, "google");
  assert.equal(payload.events[0].params.medium, "cpc");
  assert.equal(payload.events[1].name, "view_item");
  assert.equal(payload.events[1].params.session_id, 1760000000);
  assert.equal(payload.events[1].params.engagement_time_msec, 1);
});

test("GA4 page_view is skipped when browser GA4 owns the page view", () => {
  const event = makeTrackingEvent({
    event_name: "page_view",
    ga4_browser_page_view: true,
  });

  assert.equal(trackingDispatch._test.getGa4SkipReason(event), "ga4_browser_owned_event");
});

test("Meta purchase payload derives value from cents and normalizes commerce fields", () => {
  const payload = trackingDispatch._test.buildMetaPayload(
    makeTrackingEvent({
      event_name: "purchase",
      commerce: {
        currency: "brl",
        value_cents: 49700,
        transaction_id: "cs_test_123",
        item_id: "mentoria-transicao-para-dados",
        item_name: "Mentoria Transicao para Dados",
        item_category: "mentoria",
      },
      metadata: {
        content_id: "mentoria-transicao-para-dados",
        content_name: "Mentoria Transicao para Dados",
        content_category: "mentoria",
      },
    })
  );

  const event = payload.data[0];
  assert.equal(event.event_name, "Purchase");
  assert.equal(event.custom_data.currency, "BRL");
  assert.equal(event.custom_data.value, 497);
  assert.equal(event.custom_data.order_id, "cs_test_123");
  assert.deepEqual(event.custom_data.content_ids, ["mentoria-transicao-para-dados"]);
  assert.deepEqual(event.custom_data.contents, [
    {
      id: "mentoria-transicao-para-dados",
      quantity: 1,
      item_price: 497,
    },
  ]);
});

test("Meta user_data replaces invalid fbc with fbclid-derived cookie value", () => {
  const payload = trackingDispatch._test.buildMetaPayload(
    makeTrackingEvent({
      client: {
        ...makeTrackingEvent().client,
        session_started_at: 1760000000,
        fbc: "modified-fbc",
      },
      attribution: {
        ...makeTrackingEvent().attribution,
        fbclid: "fbclid_TEST-123",
      },
    })
  );

  assert.equal(payload.data[0].user_data.fbc, "fb.1.1760000000000.fbclid_TEST-123");
});

test("Meta user_data preserves valid fbc without truncating fbclid", () => {
  const fbclid = `AbC_${"x".repeat(320)}+test=value`;
  const fbc = `fb.1.1760000000000.${fbclid}`;
  const payload = trackingDispatch._test.buildMetaPayload(
    makeTrackingEvent({
      client: {
        ...makeTrackingEvent().client,
        fbc,
      },
      attribution: {
        ...makeTrackingEvent().attribution,
        fbclid,
      },
    })
  );

  assert.equal(payload.data[0].user_data.fbc, fbc);
});

test("Meta parameter builder derives CAPI parameters from page context", () => {
  const event = makeTrackingEvent({
    client: {
      ...makeTrackingEvent().client,
      page_location: "https://blastgroup.org/obrigado?fbclid=fbclid_FROM_URL",
      referrer: "https://facebook.com/ad?fbclid=fbclid_FROM_REFERRER",
      ip_address: "8.8.8.8",
    },
    attribution: {
      ...makeTrackingEvent().attribution,
      fbclid: "fbclid_FROM_BODY",
    },
  });
  const req = {
    headers: {
      host: "api.blastgroup.org",
      "x-forwarded-proto": "https",
      "x-forwarded-for": "8.8.8.8",
    },
    protocol: "https",
    socket: {
      remoteAddress: "10.0.0.1",
    },
  };

  const result = metaParameterBuilder.buildMetaParameterData(event, req);

  assert.equal(result.status, "ok");
  assert.match(result.fbc, /^fb\.1\.\d+\.fbclid_FROM_BODY\.\S+$/);
  assert.match(result.fbp, /^fb\.1\.\d+\.\d+\.\S+$/);
  assert.ok(result.event_source_url.startsWith("https://blastgroup.org/obrigado?fbclid=fbclid_FROM_URL."));
  assert.ok(result.referrer_url.startsWith("https://facebook.com/ad?fbclid=fbclid_FROM_REFERRER."));
  assert.ok(result.cookies_to_set.some((cookie) => cookie.name === "_fbc" && cookie.domain === "blastgroup.org"));
  assert.ok(result.cookies_to_set.some((cookie) => cookie.name === "_fbp" && cookie.domain === "blastgroup.org"));
});

test("Meta payload prefers parameter builder fields when available", () => {
  const metaParameterData = {
    fbc: "fb.1.1760000000000.builder_fbc.AQQCAQAA",
    fbp: "fb.1.1760000000000.123456789.AQQCAQAA",
    client_ip_address: "8.8.8.8.AQQAAQAA",
    event_source_url: "https://blastgroup.org/obrigado.AQQCAQAA",
    referrer_url: "https://facebook.com/ad.AQQAAQAA",
  };

  const payload = trackingDispatch._test.buildMetaPayload(makeTrackingEvent(), metaParameterData);
  const event = payload.data[0];

  assert.equal(event.event_source_url, metaParameterData.event_source_url);
  assert.equal(event.referrer_url, metaParameterData.referrer_url);
  assert.equal(event.user_data.fbc, metaParameterData.fbc);
  assert.equal(event.user_data.fbp, metaParameterData.fbp);
  assert.equal(event.user_data.client_ip_address, metaParameterData.client_ip_address);
});

test("Meta payload hashes optional email and phone user data", () => {
  const payload = trackingDispatch._test.buildMetaPayload(
    makeTrackingEvent({
      user: {
        email: "Aluno@Example.com ",
        phone: "+55 (11) 99999-9999",
      },
    })
  );
  const userData = payload.data[0].user_data;

  assert.match(userData.em[0], /^[a-f0-9]{64}(?:\.\S+)?$/);
  assert.match(userData.ph[0], /^[a-f0-9]{64}(?:\.\S+)?$/);
  assert.notEqual(userData.em[0], "Aluno@Example.com ");
  assert.notEqual(userData.ph[0], "+55 (11) 99999-9999");
});

test("Meta parameter cookies are serialized for first-party storage", () => {
  const header = metaParameterBuilder._test.buildSetCookieHeader(
    {
      name: "_fbc",
      value: "fb.1.1760000000000.test.AQQCAQAA",
      maxAge: 7776000,
      domain: "blastgroup.org",
    },
    {
      headers: {
        "x-forwarded-proto": "https",
      },
    }
  );

  assert.equal(
    header,
    "_fbc=fb.1.1760000000000.test.AQQCAQAA; Max-Age=7776000; Path=/; SameSite=Lax; Domain=blastgroup.org; Secure"
  );
});

test("site tracking exposes only public browser config", () => {
  const publicConfig = siteTrackingRouter._test.buildPublicTrackingConfig();

  assert.ok(Object.hasOwn(publicConfig, "ga4_measurement_id"));
  assert.ok(!Object.hasOwn(publicConfig, "ga4_api_secret"));
});

test("site tracking allows configured education subdomain", () => {
  const req = {
    headers: {
      origin: "https://education.blastgroup.org",
      "user-agent": "node-test",
    },
    ip: "127.0.0.1",
    body: {
      event_name: "generate_lead",
      event_id: "evt_education",
      idempotency_key: "evt_education",
      event_time: 1760000000,
      page_location: "https://education.blastgroup.org/checkout/sql-zero-avancado",
      ga_client_id: "123456.1760000000",
      ga_session_id: "1760000000",
      session_started_at: 1760000000,
      ga4_browser_page_view: true,
      landing_page_location: "https://blastgroup.org/cursos/sql-zero-avancado/",
      landing_page_path: "/cursos/sql-zero-avancado/",
      utm_source: "newsletter",
      utm_medium: "email",
    },
  };

  const result = siteTrackingRouter._test.validateAndBuildTrackingEvent(req);
  assert.equal(result.errors, undefined);
  assert.equal(result.trackingEvent.event_name, "generate_lead");
  assert.equal(result.trackingEvent.client.ga_session_id, "1760000000");
  assert.equal(result.trackingEvent.ga4_browser_page_view, true);
  assert.equal(result.trackingEvent.metadata.landing_page_path, "/cursos/sql-zero-avancado/");
});

test("site tracking preserves long Meta click identifiers", () => {
  const fbclid = `AbC_${"x".repeat(320)}+test=value`;
  const fbc = `fb.1.1760000000000.${fbclid}`;
  const req = {
    headers: {
      origin: "https://blastgroup.org",
      "user-agent": "node-test",
    },
    ip: "127.0.0.1",
    body: {
      event_name: "page_view",
      event_id: "evt_meta_click_ids",
      idempotency_key: "evt_meta_click_ids",
      event_time: 1760000000,
      page_location: `https://blastgroup.org/?fbclid=${encodeURIComponent(fbclid)}`,
      fbc,
      fbclid,
    },
  };

  const result = siteTrackingRouter._test.validateAndBuildTrackingEvent(req);
  assert.equal(result.errors, undefined);
  assert.equal(result.trackingEvent.client.fbc, fbc);
  assert.equal(result.trackingEvent.attribution.fbclid, fbclid);
});

test("site tracking accepts optional user email and phone aliases", () => {
  const req = {
    headers: {
      origin: "https://blastgroup.org",
      "user-agent": "node-test",
    },
    ip: "127.0.0.1",
    body: {
      event_name: "generate_lead",
      event_id: "evt_user_data",
      idempotency_key: "evt_user_data",
      event_time: 1760000000,
      page_location: "https://blastgroup.org/mentoria-transicao-para-dados/",
      customer_email: "aluno@example.com",
      customer_phone: "+55 11 99999-9999",
    },
  };

  const result = siteTrackingRouter._test.validateAndBuildTrackingEvent(req);
  assert.equal(result.errors, undefined);
  assert.deepEqual(result.trackingEvent.user, {
    email: "aluno@example.com",
    phone: "+55 11 99999-9999",
  });
});

test("site tracking accepts purchase commerce payloads", () => {
  const req = {
    headers: {
      origin: "https://blastgroup.org",
      "user-agent": "node-test",
    },
    ip: "127.0.0.1",
    body: {
      event_name: "purchase",
      event_id: "evt_purchase",
      idempotency_key: "evt_purchase",
      event_time: 1760000000,
      page_location: "https://blastgroup.org/mentoria-transicao-para-dados/checkout/obrigado",
      transaction_id: "cs_test_123",
      value_cents: 49700,
      currency: "BRL",
      item_id: "mentoria-transicao-para-dados",
      item_name: "Mentoria Transicao para Dados",
      item_category: "mentoria",
    },
  };

  const result = siteTrackingRouter._test.validateAndBuildTrackingEvent(req);
  assert.equal(result.errors, undefined);
  assert.equal(result.trackingEvent.event_name, "purchase");
  assert.equal(result.trackingEvent.commerce.value, 497);
  assert.equal(result.trackingEvent.commerce.transaction_id, "cs_test_123");
  assert.deepEqual(result.trackingEvent.commerce.items, [
    {
      item_id: "mentoria-transicao-para-dados",
      item_name: "Mentoria Transicao para Dados",
      item_category: "mentoria",
      quantity: 1,
      price: 497,
    },
  ]);
});

test("site tracking rejects unconfigured hostnames", () => {
  const req = {
    headers: {
      origin: "https://example.com",
      "user-agent": "node-test",
    },
    ip: "127.0.0.1",
    body: {
      event_name: "page_view",
      event_id: "evt_bad_host",
      idempotency_key: "evt_bad_host",
      event_time: 1760000000,
      page_location: "https://example.com/",
    },
  };

  const result = siteTrackingRouter._test.validateAndBuildTrackingEvent(req);
  assert.ok(result.errors.some((message) => message.includes("page_location")));
  assert.ok(result.errors.some((message) => message.includes("origin")));
});
