// AdminCore Phase 1 contract (AdminCore docs/pos-phase1-contract.md §7): the 14 new exports (envelope, paging,
// isolation, outlet filters, secrets kept out), feature control (read, merge, plan check, overrides, outlet
// switches, idempotency, audit), subscription updates that keep switches, placeholder exports removed, hardware,
// plan catalog, capabilities and the Inventory plan gate.
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

process.env.ADMINCORE_ENABLED = "true";
process.env.ADMINCORE_API_KEY = `phase1-test-key-${randomUUID()}`;
process.env.ADMINCORE_API_BASE_URL = "http://127.0.0.1:1";
const { default: app } = await import("../src/app.js");
const { default: prisma } = await import("../src/database/prisma/client.js");
const { connectDatabase } = await import("../src/config/db.js");
const { usersService } = await import("../src/core/users/users.service.js");
const { stopRealtime } = await import("../src/services/realtime/realtime.service.js");
const { ADMINCORE_SYNC_RESOURCES } = await import("../src/core/sync/sync.service.js");
const { SAAS_PLANS } = await import("../src/core/saas/saas-plans.js");
const { featuresService } = await import("../src/core/features/features.service.js");

const suffix = randomUUID().slice(0, 8), A = `ph1-${suffix}`, B = `ph1b-${suffix}`, tenant = (id) => `tenant-${id}`;
const password = randomUUID();
const api = http.createServer(app);
let base, checks = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (value, message) => { assert.ok(value, message); checks++; };
const call = async (method, route, body, headers = {}) => {
  const response = await fetch(base + route, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await response.json().catch(() => null);
  return { status: response.status, body: json, data: json?.data ?? json, code: json?.error?.code || json?.code, message: json?.error?.message || json?.message };
};
const bridge = (businessId) => ({ "x-admincore-api-key": process.env.ADMINCORE_API_KEY, "x-business-id": businessId, "x-tenant-id": tenant(businessId) });
const exportAll = async (resource, { businessId = A, limit = 250, extra = "" } = {}) => {
  const rows = [];
  let cursor = null, offset = 0;
  for (let guard = 0; guard < 50; guard++) {
    const qs = `limit=${limit}&offset=${offset}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${extra}`;
    const res = await call("GET", `/api/sync/export/${resource}?${qs}`, null, bridge(businessId));
    assert.equal(res.status, 200, `${resource}: ${res.message}`);
    assert.equal(res.body.meta.pagination.strategy, "bounded-id-v1", resource);
    assert.equal(res.body.meta.sync_contract, "admincore-pos-v1", resource);
    rows.push(...res.body.items);
    if (!res.body.meta.pagination.has_more) return { rows, body: res.body };
    cursor = res.body.meta.pagination.next_cursor; offset = res.body.meta.pagination.next_offset;
  }
  throw new Error(`${resource}: paging did not finish`);
};
const common = (rows, resource) => {
  for (const row of rows) {
    for (const field of ["id", "business_id", "tenant_id", "tenantId", "outlet_id", "status", "title", "created_at", "updated_at"]) assert.ok(Object.hasOwn(row, field), `${resource} row lacks ${field}`);
    assert.equal(row.business_id, A, `${resource}: row from another business`);
  }
  eq(new Set(rows.map((row) => row.id)).size, rows.length, `${resource}: ids are unique`);
};
const absent = (rows, needles, resource) => {
  const text = JSON.stringify(rows);
  for (const needle of needles) assert.ok(!text.includes(needle), `${resource} leaks ${needle}`);
  checks++;
};

try {
  await connectDatabase();
  for (const id of [A, B]) await prisma.business.create({ data: { id, tenantId: tenant(id), name: id === A ? "Phase One Cafe" : "Other Cafe" } });
  const [o1, o2] = await Promise.all(["Main", "Second"].map((name, index) => prisma.outlet.create({ data: { businessId: A, name, code: `PH${index}${suffix}` } })));
  const oB = await prisma.outlet.create({ data: { businessId: B, name: "Main", code: `PHB${suffix}` } });
  const make = (businessId, role, extra = {}) => usersService.createUser({ businessId, tenantId: tenant(businessId), payload: { email: `${role}-${businessId}-${randomUUID().slice(0, 4)}@t.test`, password, role, name: `${role} ${businessId}`, profile_required: false, ...extra } });
  const [owner, cashier] = await Promise.all([make(A, "Owner"), make(A, "Manager", { permissions: ["billing"] })]);
  await make(B, "Owner");

  // ---------------------------------------------------------------- fixtures for the 14 exports
  const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString();
  const closedShift = { id: `shift_${A}_${randomUUID()}`, business_id: A, outlet_id: o1.id, status: "closed", opened_at: iso(-1), opened_by: owner.id, opened_by_name: "Ravi", opening_cash: 2000,
    closed_at: iso(-0.5), closed_by: owner.id, closed_by_name: "Ravi", closing_cash: 18420, expected_cash: 18450, variance: -30, report: { cash_sales: 16450, bill_count: 112 } };
  const openShift = { id: `shift_${A}_${randomUUID()}`, business_id: A, outlet_id: o2.id, status: "open", opened_at: iso(0), opened_by: owner.id, opened_by_name: "Asha", opening_cash: 500, closed_at: null };
  const docs = [
    [`shift-history:${closedShift.id}`, closedShift],
    [`shift:${A}:${o1.id}`, closedShift], // the till document after closing: the same shift, exported once
    [`shift:${A}:${o2.id}`, openShift],
    [`shift-history:shift_${B}_${randomUUID()}`, { ...closedShift, id: `shift_${B}_x`, business_id: B }],
    [`shift-swaps:${A}`, [{ id: "swap-2", business_id: A, requester_id: owner.id, requester_name: "Ravi", target_staff_name: "Asha", requested_for: iso(1), note: "Family function", status: "pending" },
      { id: "swap-1", business_id: A, requester_id: owner.id, requester_name: "Ravi", target_staff_name: "Any available staff", requested_for: iso(2), note: "", status: "approved", decided_by: owner.id, decided_at: iso(0) }]],
    [`qr-brand:${A}:business`, { business_id: A, outlet_id: null, brand: { accent: "#123abc", welcome: "Hi", logo: "data:image/png;base64,AAAA", cover: null, featured: [], videos: [{ title: "Tour", url: "https://youtu.be/dQw4w9WgXcQ" }] }, updated_by: owner.id }],
    [`report-schedule:${A}:sch_${randomUUID()}`, { id: "sch_1", business_id: A, report_key: "gst", format: "csv", frequency: "daily", recipients: ["owner@cafe-private.test", "ca@firm.test"], active: true, created_by_name: "Ravi", created_at: iso(-3), last_run_at: null, last_status: null, last_period: null }],
    [`report-schedule:${A}:run:sch_1:2026-12-01`, { claim: true, business_id: A }],
    [`print:${A}:${randomUUID()}`, { id: "job-1", business_id: A, type: "receipt", target: "default", title: "Bill 1", payload: { customer_phone: "9876543210", lines: ["SECRET-RECEIPT-LINE"] }, copies: 1, auto_print: true, status: "completed", error: null, created_at: iso(0), updated_at: iso(0), completed_at: iso(0) }],
    [`printer-agent:${A}:helper-on`, { helper: true, agent_id: "helper-on", business_id: A, outlet_id: o1.id, name: "Counter", key_hash: "HASH-NEVER-EXPORTED", printers: ["EPSON TM-T82"], version: "1.1.0", last_seen_at: new Date().toISOString(), created_at: iso(-1) }],
    [`printer-agent:${A}:helper-off`, { helper: true, agent_id: "helper-off", business_id: A, outlet_id: o2.id, name: "Kitchen", key_hash: "HASH-NEVER-EXPORTED", printers: [], version: "1.1.0", last_seen_at: iso(-1), created_at: iso(-1) }],
  ];
  for (const [key, data] of docs) await prisma.stateDocument.create({ data: { key, data } });
  await prisma.batch.createMany({ data: [
    { businessId: A, sku: "MILK", batchNo: "B-EXP", expiryDate: new Date(iso(-2)), quantity: 5, outletId: o1.id },
    { businessId: A, sku: "MILK", batchNo: "B-NEAR", expiryDate: new Date(iso(3)), quantity: 5, outletId: o1.id, unitCost: 12.5 },
    { businessId: A, sku: "MILK", batchNo: "B-OK", expiryDate: new Date(iso(60)), quantity: 5, outletId: o2.id },
    { businessId: A, sku: "MILK", batchNo: "B-EMPTY", expiryDate: new Date(iso(60)), quantity: 0, outletId: o2.id },
    { businessId: B, sku: "MILK", batchNo: "B-OTHER", expiryDate: new Date(iso(60)), quantity: 5, outletId: oB.id },
  ] });
  const link = await prisma.qrLink.create({ data: { businessId: A, outletId: o1.id, token: `tok${suffix}`, kind: "menu", name: "Table menu", config: { headline: "Menu" } } });
  await prisma.qrLinkScan.createMany({ data: [1, 2, 3].map(() => ({ qrLinkId: link.id, businessId: A, userAgent: "UA-PRIVATE-AGENT", ipHash: "IPHASH-PRIVATE" })) });
  await prisma.diningArea.create({ data: { businessId: A, name: "Rooftop", sortOrder: 2 } });
  await prisma.marketingTemplate.create({ data: { businessId: A, channel: "sms", name: "Diwali", body: "Hi {#var#}", variables: [{ source: "field", value: "first_name" }] } });
  await prisma.marketingConfig.create({ data: { businessId: A, smsEnabled: true, smsProvider: "msg91", whatsappVerifyToken: "VERIFY-TOKEN-SECRET", smsWebhookKey: `SMSWEBHOOKKEY${suffix}`, smsCredentialsEnc: "ENCRYPTED-SMS" } });
  await prisma.payProfile.create({ data: { businessId: A, userId: owner.id, payType: "monthly", monthlySalary: 45678, pan: "ABCDE1234F", uan: "100200300400", bankName: "SBI", bankAccountLast4: "4321", ifsc: "SBIN0001234", allowances: [{ name: "HRA", amount: 5000 }] } });

  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve)); base = `http://127.0.0.1:${api.address().port}`;

  // ---------------------------------------------------------------- exports
  const shifts = (await exportAll("cashier-shifts")).rows; common(shifts, "cashier-shifts");
  eq(shifts.map((row) => [row.id, row.status]).sort(), [[closedShift.id, "closed"], [openShift.id, "open"]].sort(), "each shift once; other business excluded");
  eq([shifts.find((row) => row.status === "open").report, shifts.find((row) => row.status === "closed").variance], [null, -30]);
  eq((await exportAll("cashier-shifts", { extra: `&outlet_id=${o2.id}` })).rows.map((row) => row.id), [openShift.id], "outlet filter");
  eq((await exportAll("cashier-shifts", { limit: 1 })).rows.length, 2, "two cursor groups page without repeats");

  const swaps = (await exportAll("shift-swaps")).rows; common(swaps, "shift-swaps");
  eq(swaps.map((row) => [row.id, row.status, row.title]), [["swap-1", "approved", "Ravi → Any available staff"], ["swap-2", "pending", "Ravi → Asha"]]);
  eq((await call("GET", "/api/sync/export/shift-swaps?offset=1", null, bridge(A))).status, 409, "single-page resource refuses later pages");

  const batches = (await exportAll("inventory-batches", { limit: 1 })).rows; common(batches, "inventory-batches");
  eq(Object.fromEntries(batches.map((row) => [row.batch_no, row.status])), { "B-EXP": "expired", "B-NEAR": "near_expiry", "B-OK": "active", "B-EMPTY": "depleted" }, "paged one at a time, no gaps");
  eq(batches.find((row) => row.batch_no === "B-NEAR").unit_cost, 12.5);
  eq((await exportAll("inventory-batches", { extra: `&outlet_id=${o1.id}` })).rows.length, 2);

  const links = (await exportAll("qr-links")).rows; common(links, "qr-links");
  eq([links.length, links[0].kind, links[0].status, links[0].outlet_id], [1, "menu", "active", o1.id]);
  const scans = (await exportAll("qr-link-scans", { limit: 2 })).rows; common(scans, "qr-link-scans");
  eq([scans.length, scans[0].outlet_id, scans[0].title], [3, o1.id, "Table menu"]);
  absent(scans, ["IPHASH-PRIVATE", "UA-PRIVATE-AGENT", "ipHash", "userAgent"], "qr-link-scans");
  const filteredScans = await exportAll("qr-link-scans", { extra: `&from=${encodeURIComponent(iso(-1))}` });
  eq([filteredScans.rows.length, filteredScans.body.meta.pagination.complete_scope], [3, false], "a date-filtered export is not a complete scope");
  eq((await exportAll("qr-link-scans", { extra: `&outlet_id=${o2.id}` })).rows.length, 0);

  const brands = (await exportAll("qr-brands")).rows; common(brands, "qr-brands");
  eq([brands[0].has_logo, brands[0].has_cover, brands[0].title, brands[0].videos[0].embed_url], [true, false, "Business guest menu brand", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]);
  absent(brands, ["data:"], "qr-brands");

  const areas = (await exportAll("dining-areas")).rows; common(areas, "dining-areas");
  eq([areas[0].name, areas[0].table_count, areas[0].sort_order], ["Rooftop", 0, 2], "an area with no tables is exported");
  const outletFiltered = await call("GET", `/api/sync/export/dining-areas?outlet_id=${o1.id}`, null, bridge(A));
  eq([outletFiltered.status, outletFiltered.code], [400, "EXPORT_OUTLET_FILTER_UNSUPPORTED"]);
  eq((await call("GET", `/api/sync/export/payroll?outlet_id=${o1.id}`, null, bridge(A))).code, "EXPORT_OUTLET_FILTER_UNSUPPORTED", "older business-wide exports use the same code");

  eq((await exportAll("payment-gateway")).rows, [], "no gateway settings: no rows");
  eq(await prisma.paymentGatewayConfig.count({ where: { businessId: A } }), 0, "the export did not create settings");
  await prisma.paymentGatewayConfig.create({ data: { businessId: A, keyId: "rzp_test_ABCDEFGH1234", keySecretEnc: "ENC-KEY-SECRET", webhookSecretEnc: null, webhookKey: `WEBHOOKKEY${suffix}` } });
  await prisma.paymentGatewayEvent.create({ data: { id: `evt_${suffix}`, businessId: A, event: "payment.captured" } });
  const gateway = (await exportAll("payment-gateway")).rows; common(gateway, "payment-gateway");
  eq([gateway[0].status, gateway[0].mode, gateway[0].key_id_last4, gateway[0].key_secret_set, gateway[0].webhook_secret_set, gateway[0].last_event], ["incomplete", "test", "1234", true, false, "payment.captured"]);
  absent(gateway, ["ENC-KEY-SECRET", `WEBHOOKKEY${suffix}`, "rzp_test_ABCDEFGH", "/webhook/", "Enc"], "payment-gateway");

  const templates = (await exportAll("marketing-templates")).rows; common(templates, "marketing-templates");
  eq([templates[0].channel, templates[0].variables.length], ["sms", 1]);
  const marketing = (await exportAll("marketing-config")).rows; common(marketing, "marketing-config");
  eq([marketing[0].status, marketing[0].sms_credentials_set, marketing[0].whatsapp_configured], ["enabled", true, false]);
  absent(marketing, ["VERIFY-TOKEN-SECRET", `SMSWEBHOOKKEY${suffix}`, "ENCRYPTED-SMS", "/webhook", "Enc", "webhooks"], "marketing-config");

  const pay = (await exportAll("pay-profiles")).rows; common(pay, "pay-profiles");
  eq([pay[0].user_name, pay[0].pay_type, pay[0].allowance_count, pay[0].statutory_ids_complete, pay[0].bank_details_complete], [owner.name, "monthly", 1, true, true]);
  absent(pay, ["45678", "ABCDE1234F", "100200300400", "SBIN0001234", "4321", "5000", "monthlySalary", "pan\""], "pay-profiles");

  const schedules = (await exportAll("report-schedules")).rows; common(schedules, "report-schedules");
  eq([schedules.length, schedules[0].title, schedules[0].recipient_count, schedules[0].recipient_domains], [1, "GST / tax · daily", 2, ["cafe-private.test", "firm.test"]], "claim keys excluded");
  absent(schedules, ["owner@", "ca@"], "report-schedules");

  const jobs = (await exportAll("printer-jobs")).rows; common(jobs, "printer-jobs");
  eq([jobs.length, jobs[0].status, jobs[0].title], [1, "completed", "receipt → default"]);
  absent(jobs, ["payload", "9876543210", "SECRET-RECEIPT-LINE"], "printer-jobs");

  eq((await exportAll("backup-status")).rows, [], "no backup yet: no rows");
  await prisma.stateDocument.create({ data: { key: `backup-status:${A}`, data: { business_id: A, last_success_at: iso(-1), last_verified: true, last_bytes: 1234, last_failure_at: iso(0), last_error: "bucket unreachable", storage: "S3 bucket" } } });
  const backup = (await exportAll("backup-status")).rows; common(backup, "backup-status");
  eq([backup[0].status, backup[0].last_error], ["failed", "bucket unreachable"], "a failure after the last good copy is reported");

  // Frozen snapshot path works for a new resource.
  const frozen = await call("GET", "/api/sync/export/inventory-batches?consistent=true&limit=2", null, bridge(A));
  eq(frozen.status, 202, frozen.message);

  // Session users: export permissions follow export-access.js.
  const login = async (user) => ({ "x-cf-session-id": (await call("POST", "/api/auth/login", { email: user.email, password })).data.session_id });
  const [ownerH, cashierH] = await Promise.all([owner, cashier].map(login));
  eq((await call("GET", "/api/sync/export/cashier-shifts?limit=5", null, cashierH)).status, 200, "a manager with billing may read shifts");
  eq((await call("GET", "/api/sync/export/pay-profiles?limit=5", null, cashierH)).status, 403, "but not pay profiles without payroll");

  // ---------------------------------------------------------------- placeholders removed, hardware is real
  for (const resource of ["notifications", "import-export", "webhooks"]) {
    const res = await call("GET", `/api/sync/export/${resource}?limit=5`, null, bridge(A));
    eq([res.status, res.body?.error?.code || res.code], [400, "UNSUPPORTED_SYNC_RESOURCE"], resource);
    // A frozen-snapshot request is refused the same way, before any export job is queued.
    const snap = await call("GET", `/api/sync/export/${resource}?consistent=true&limit=5`, null, bridge(A));
    eq([snap.status, snap.body?.error?.code || snap.code], [400, "UNSUPPORTED_SYNC_RESOURCE"], `${resource} snapshot`);
  }
  const hardware = await call("GET", "/api/sync/export/hardware", null, bridge(A));
  eq(hardware.body.items.map((row) => [row.agent_id, row.status]).sort(), [["helper-off", "offline"], ["helper-on", "online"]]);
  absent(hardware.body.items, ["HASH-NEVER-EXPORTED", "printer_jobs_are_runtime_only"], "hardware");

  // ---------------------------------------------------------------- capabilities and plans
  const caps = (await call("GET", "/api/admincore/capabilities", null, bridge(A))).data;
  eq([caps.feature_control, caps.plan_catalog, caps.synthetic_exports_removed, caps.export_contract, caps.actor_checks], [1, 1, 1, 2, 1]);
  eq(caps.exports, ADMINCORE_SYNC_RESOURCES, "exports are the served list");
  for (const resource of caps.exports) {
    const res = await call("GET", `/api/sync/export/${resource}?limit=5`, null, bridge(A));
    assert.equal(res.status, 200, `${resource} answers 200 (${res.message})`);
  }
  checks++;
  const plans = (await call("GET", "/api/admincore/plans", null, bridge(A))).data;
  eq(plans.plans.map((plan) => [plan.key, plan.feature_keys, plan.limits]), Object.values(SAAS_PLANS).map((plan) => [plan.key, plan.features, plan.limits]));
  eq([plans.plans[0].core_modules, plans.admincore_map.pro, plans.admincore_map.free], [["billing", "products", "reports", "staff"], "growth", "starter"]);

  // ---------------------------------------------------------------- feature control
  const featuresUrl = `/api/admincore/tenants/${A}/features`;
  eq((await call("GET", `${featuresUrl}?tenant_id=${tenant(B)}`, null, bridge(A))).code, "ADMINCORE_TENANT_MISMATCH");
  let state = (await call("GET", `${featuresUrl}?tenant_id=${tenant(A)}`, null, bridge(A))).data;
  eq([state.plan, state.allowed_features, state.business.every((row) => row.source === "plan_default"), state.outlet_toggles_enforced], ["starter", ["table-management"], true, true]);
  const put = (body, headers = {}) => call("PUT", featuresUrl, { tenant_id: tenant(A), request_id: `fc_${randomUUID().slice(0, 12)}`, reason: "Test", actor: { id: "ac_1", email: "ops@test", name: "Ops" }, ...body }, { ...bridge(A), ...headers });

  eq((await put({ business: { kot: true } })).code, "FEATURE_NOT_IN_PLAN", "outside the plan without an override");
  eq((await put({ business: { "made-up": true } })).code, "FEATURE_UNKNOWN");
  eq((await put({ outlets: { [oB.id]: { kot: false } } })).status, 404, "another business's outlet");
  eq((await put({ business: { kot: "yes" } })).code, "FEATURE_CONTROL_INVALID");
  eq((await put({ business: {} })).code, "FEATURE_CONTROL_INVALID");
  eq((await put({ business: { kot: false }, reason: "" })).code, "FEATURE_CONTROL_INVALID");
  eq((await put({ business: { kot: false }, request_id: "short" })).code, "ADMINCORE_INVALID_REQUEST_ID");
  eq((await put({ business: { kot: false } }, { "x-admincore-actor-mode": "tenant" })).code, "ADMINCORE_ACTOR_MODE_UNSUPPORTED");
  eq((await put({ business: { kot: false }, expected_version: "sha256-stale" })).code, "FEATURE_STATE_CHANGED");

  const requestId = `fc_${randomUUID().slice(0, 12)}`;
  const body = { request_id: requestId, business: { kot: true }, allow_outside_plan: true, outlets: { [o2.id]: { "table-management": false } }, expected_version: state.version };
  const first = await put(body);
  eq(first.status, 200, first.message);
  eq([first.data.overrides_applied, first.data.changed.length, first.data.business.every((row) => row.source === "saved")], [["kot"], 2, true]);
  const replay = await put(body);
  eq([replay.status, replay.data.changed, replay.data.overrides_applied], [200, first.data.changed, first.data.overrides_applied], "a replay returns the same result");
  eq((await put({ ...body, reason: "Different" })).code, "IDEMPOTENCY_KEY_REUSED");
  state = (await call("GET", `${featuresUrl}?tenant_id=${tenant(A)}`, null, bridge(A))).data;
  eq(state.business.filter((row) => row.enabled).map((row) => row.feature_key).sort(), ["kot", "table-management"], "merge: unlisted keys kept");
  eq(state.outlets.find((row) => row.outlet_id === o2.id).features.find((row) => row.feature_key === "table-management").effective, false);
  await featuresService.assertWithinPlan(A, ["kot"]); checks++; // the override is part of the entitlement
  const audit = await prisma.adminCoreSyncLog.findFirst({ where: { tenantId: tenant(A), resource: "feature-toggles" }, orderBy: { createdAt: "desc" } });
  eq([audit?.data.direction, audit?.data.metadata.request_id, audit?.data.metadata.reason], ["admincore_to_pos", requestId, "Test"]);
  const nothing = await put({ business: { kot: true } });
  eq([nothing.status, nothing.data.changed], [200, []], "a request that changes nothing");

  // Outlet switches are enforced on requests that name the outlet.
  eq((await call("GET", `/api/table-management/areas?outlet_id=${o1.id}`, null, ownerH)).status, 200);
  const blocked = await call("GET", `/api/table-management/areas?outlet_id=${o2.id}`, null, ownerH);
  eq([blocked.status, blocked.code], [403, "FEATURE_DISABLED"], "switched off at this outlet");

  // ---------------------------------------------------------------- subscription updates keep switches
  await put({ business: { "table-management": false } });
  const subscription = (payload) => call("PUT", `/api/admincore/tenants/${A}/subscription`, payload, bridge(A));
  eq((await subscription({ enabled_features: ["table-management", "kot"] })).status, 200);
  const enabledNow = async () => (await call("GET", `${featuresUrl}?tenant_id=${tenant(A)}`, null, bridge(A))).data.business.filter((row) => row.enabled).map((row) => row.feature_key).sort();
  eq(await enabledNow(), ["kot"], "same entitlement: a switched-off key stays off");
  await subscription({ enabled_features: ["table-management"] });
  eq(await enabledNow(), [], "downgrade turns off keys no longer allowed");
  await subscription({ plan: "growth", enabled_features: SAAS_PLANS.growth.features });
  eq(await enabledNow(), ["inventory", "kot", "qr-studio"], "upgrade turns on newly allowed keys; the owner's off switch stays off");

  // ---------------------------------------------------------------- Inventory is a plan feature; billing still deducts stock
  await subscription({ plan: "starter", enabled_features: SAAS_PLANS.starter.features });
  const stockGate = await call("GET", "/api/inventory", null, ownerH);
  eq([stockGate.status, stockGate.code], [403, "FEATURE_DISABLED"], "Inventory screens are off on Starter");
  const product = await prisma.product.create({ data: { businessId: A, name: "Filter Coffee", category: "Drinks", price: 40, stock: 10 } });
  const bill = await call("POST", "/api/billing", { items: [{ product_id: product.id, quantity: 2 }], payment_type: "Cash", outlet_id: o1.id }, ownerH);
  eq(bill.status, 201, bill.message);
  eq(Number((await prisma.product.findUnique({ where: { id: product.id } })).stock), 8, "the bill still deducted stock");

  console.log(`AdminCore Phase 1 passed (${checks} checks): 14 exports (paging, isolation, outlet filters, no secrets), placeholders removed, real hardware, capabilities, plan catalog, feature control (merge, plan check, overrides, outlet switches enforced, idempotency, audit), subscription updates keep switches, Inventory plan gate.`);
} finally {
  if (api.listening) await new Promise((resolve) => api.close(resolve));
  for (const businessId of [A, B]) {
    const users = await prisma.user.findMany({ where: { businessId }, select: { id: true } });
    await prisma.authSession.deleteMany({ where: { userId: { in: users.map((user) => user.id) } } }).catch(() => {});
    await prisma.stateDocument.deleteMany({ where: { OR: [{ key: { contains: businessId } }, { data: { path: ["business_id"], equals: businessId } }] } }).catch(() => {});
    await prisma.adminCoreSyncLog.deleteMany({ where: { tenantId: tenant(businessId) } }).catch(() => {});
    await prisma.business.deleteMany({ where: { id: businessId } }).catch(() => {});
  }
  await stopRealtime(); await prisma.$disconnect();
}
process.exit(0);
