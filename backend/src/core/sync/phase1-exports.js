import { EXPORT_CURSOR, readExportPage } from "../../shared/utils/export-cursor.js";
import { createHttpError } from "../../shared/utils/http-error.js";
import { REPORT_KEYS } from "../reports/report-schedules.js";
import { videoEmbedUrl } from "../../features/sales-extensions/qr-studio/qr-brand.service.js";

// AdminCore Phase 1 exports (contract: AdminCore docs/pos-phase1-contract.md §1). Read-only projections:
// nothing here writes, and secrets, guest device data, salaries and personal addresses never leave the POS.

const iso = (value) => (value ? new Date(value).toISOString() : null);
const num = (value) => (value === null || value === undefined ? null : Number(value));
const outletFilter = (query) => query.outlet_id || query.outletId || null;
const businessWide = (query) => {
  if (outletFilter(query)) throw createHttpError({ statusCode: 400, code: "EXPORT_OUTLET_FILTER_UNSUPPORTED", message: "This export is business-wide; remove the outlet filter" });
};
const range = (query, field) => {
  const bounds = {};
  for (const [name, op] of [["from", "gte"], ["to", "lte"]]) {
    if (!query[name]) continue;
    const date = new Date(String(query[name]));
    if (Number.isNaN(date.getTime())) throw createHttpError({ statusCode: 400, code: "EXPORT_FILTER_INVALID", message: `${name} must be an ISO date` });
    bounds[op] = date;
  }
  return Object.keys(bounds).length ? { [field]: bounds } : {};
};
const stamp = (business, row) => ({ business_id: business.id, tenant_id: business.tenantId, tenantId: business.tenantId, ...row });
const page = (query) => ({ take: Number(query.limit ?? 100), skip: Number(query.offset ?? 0) });
const ownDoc = (business, data) => {
  if (data?.business_id && data.business_id !== business.id) throw new Error("Export returned a record outside the verified business");
  return data || {};
};

// A resource held in one document or one row: everything is returned on the first page.
const singlePage = (query, rows) => {
  const context = query[EXPORT_CURSOR];
  if (!context) return Number(query.offset || 0) > 0 ? [] : rows;
  if (context.state.offset > 0) throw createHttpError({ statusCode: 409, code: "EXPORT_CURSOR_INVALID", message: "This export is a single page; restart from the first page" });
  context.state.bounds.default = null;
  context.reads.default = { count: rows.length, last: null };
  return rows;
};

const shiftRow = (business, data, updatedAt) => stamp(business, {
  id: data.id, outlet_id: data.outlet_id || null, status: data.status === "open" ? "open" : "closed",
  title: `Shift ${data.opened_by_name || "staff"} ${String(data.opened_at || "").slice(0, 10)}`.trim(),
  opened_at: data.opened_at || null, opened_by: data.opened_by || null, opened_by_name: data.opened_by_name || null,
  opening_cash: num(data.opening_cash) ?? 0,
  closed_at: data.closed_at || null, closed_by: data.closed_by || null, closed_by_name: data.closed_by_name || null,
  closing_cash: num(data.closing_cash), expected_cash: num(data.expected_cash), variance: num(data.variance),
  // Open shifts have no frozen report; it is never computed inside an export.
  report: data.status === "open" ? null : data.report || null,
  created_at: data.opened_at || null, updated_at: iso(updatedAt),
});

const SWAP_STATUSES = new Set(["pending", "approved", "rejected", "cancelled"]);

const handlers = {
  async "cashier-shifts"({ business, query, client }) {
    const outletId = outletFilter(query);
    const scoped = (prefix, extra = []) => ({ AND: [{ key: { startsWith: prefix } }, { data: { path: ["business_id"], equals: business.id } },
      ...(outletId ? [{ data: { path: ["outlet_id"], equals: String(outletId) } }] : []), ...extra] });
    const closed = await readExportPage(client.stateDocument, { where: scoped(`shift-history:shift_${business.id}_`),
      select: { key: true, data: true, updatedAt: true }, orderBy: { key: "asc" }, ...page(query) }, query, { idField: "key", group: "closed" });
    // The current till document holds the open shift; once closed it is the same record as its history copy.
    const open = await readExportPage(client.stateDocument, { where: scoped(`shift:${business.id}:`, [{ data: { path: ["status"], equals: "open" } }]),
      select: { key: true, data: true, updatedAt: true }, orderBy: { key: "asc" }, ...page(query) }, query, { idField: "key", group: "open" });
    const seen = new Set();
    return [...closed, ...open].flatMap(({ data, updatedAt }) => {
      ownDoc(business, data);
      if (!data?.id || seen.has(data.id)) return [];
      seen.add(data.id);
      return [shiftRow(business, data, updatedAt)];
    });
  },

  async "shift-swaps"({ business, query, client }) {
    businessWide(query);
    const doc = await client.stateDocument.findUnique({ where: { key: `shift-swaps:${business.id}` }, select: { data: true } });
    const rows = (Array.isArray(doc?.data) ? doc.data : []).filter((swap) => swap?.id && (!swap.business_id || swap.business_id === business.id))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((swap) => stamp(business, {
        id: String(swap.id), outlet_id: null, status: SWAP_STATUSES.has(swap.status) ? swap.status : "pending",
        title: `${swap.requester_name || "Staff"} → ${swap.target_staff_name || "Any available staff"}`,
        requester_id: swap.requester_id || null, requester_name: swap.requester_name || null,
        target_staff_id: swap.target_staff_id || null, target_staff_name: swap.target_staff_name || null,
        requested_for: swap.requested_for || null, note: String(swap.note || "").slice(0, 500),
        decided_by: swap.decided_by || null, decided_at: swap.decided_at || null,
        created_at: swap.created_at || swap.requested_for || null, updated_at: swap.decided_at || swap.requested_for || null,
      }));
    return singlePage(query, rows);
  },

  async "inventory-batches"({ business, query, client }) {
    const outletId = outletFilter(query);
    const rows = await readExportPage(client.batch, { where: { businessId: business.id, ...(outletId ? { outletId: String(outletId) } : {}) },
      orderBy: { id: "asc" }, ...page(query) }, query);
    const now = Date.now(), week = 7 * 86400000;
    return rows.map((batch) => {
      if (batch.businessId !== business.id) throw new Error("Export returned a record outside the verified business");
      const expiry = batch.expiryDate.getTime();
      const status = expiry < now ? "expired" : Number(batch.quantity) <= 0 ? "depleted" : expiry - now <= week ? "near_expiry" : "active";
      return stamp(business, { id: batch.id, outlet_id: batch.outletId || null, status, title: batch.batchNo, sku: batch.sku, batch_no: batch.batchNo,
        expiry_date: iso(batch.expiryDate), inventory_item_id: batch.inventoryItemId || null, quantity: Number(batch.quantity),
        unit_cost: num(batch.unitCost), receipt_id: batch.receiptId || null, created_at: iso(batch.createdAt), updated_at: iso(batch.updatedAt) });
    });
  },

  async "qr-links"({ business, query, client }) {
    const outletId = outletFilter(query);
    const rows = await readExportPage(client.qrLink, { where: { businessId: business.id, ...(outletId ? { outletId: String(outletId) } : {}) },
      orderBy: { id: "asc" }, ...page(query) }, query);
    return rows.map((link) => stamp(business, { id: link.id, outlet_id: link.outletId || null, status: link.active ? "active" : "inactive",
      title: link.name, kind: link.kind, name: link.name, token: link.token, config: link.config || {}, scan_count: link.scanCount,
      last_scanned_at: iso(link.lastScannedAt), created_at: iso(link.createdAt), updated_at: iso(link.updatedAt) }));
  },

  async "qr-link-scans"({ business, query, client }) {
    const outletId = outletFilter(query);
    const rows = await readExportPage(client.qrLinkScan, {
      where: { businessId: business.id, ...range(query, "scannedAt"), ...(outletId ? { qrLink: { outletId: String(outletId) } } : {}) },
      select: { id: true, businessId: true, qrLinkId: true, scannedAt: true, qrLink: { select: { name: true, outletId: true } } },
      orderBy: { id: "asc" }, ...page(query) }, query);
    return rows.map((scan) => stamp(business, { id: scan.id, outlet_id: scan.qrLink?.outletId || null, status: "recorded",
      title: scan.qrLink?.name || "QR code", qr_link_id: scan.qrLinkId, scanned_at: iso(scan.scannedAt),
      created_at: iso(scan.scannedAt), updated_at: iso(scan.scannedAt) }));
  },

  async "qr-brands"({ business, query, client }) {
    const outletId = outletFilter(query);
    const prefix = `qr-brand:${business.id}:`;
    const rows = await readExportPage(client.stateDocument, { where: outletId ? { key: `${prefix}${String(outletId)}` } : { key: { startsWith: prefix } },
      select: { key: true, data: true, updatedAt: true }, orderBy: { key: "asc" }, ...page(query) }, query, { idField: "key" });
    const outletIds = rows.map((row) => row.data?.outlet_id).filter(Boolean);
    const outlets = outletIds.length ? await client.outlet.findMany({ where: { businessId: business.id, id: { in: outletIds } }, select: { id: true, name: true } }) : [];
    return rows.map(({ key, data, updatedAt }) => {
      ownDoc(business, data);
      const brand = data.brand || {};
      const outletName = outlets.find((outlet) => outlet.id === data.outlet_id)?.name;
      return stamp(business, { id: key, outlet_id: data.outlet_id || null, status: "active", title: `${outletName || "Business"} guest menu brand`,
        accent: brand.accent || null, welcome: brand.welcome || "", has_logo: Boolean(brand.logo), has_cover: Boolean(brand.cover),
        featured_product_ids: (brand.featured || []).slice(0, 6),
        videos: (brand.videos || []).slice(0, 3).map((video) => ({ title: video.title || "", url: video.url, embed_url: videoEmbedUrl(video.url) })),
        updated_by: data.updated_by || null, created_at: null, updated_at: iso(updatedAt) });
    });
  },

  async "dining-areas"({ business, query, client }) {
    businessWide(query);
    const rows = await readExportPage(client.diningArea, { where: { businessId: business.id },
      select: { id: true, businessId: true, name: true, code: true, sortOrder: true, active: true, createdAt: true, updatedAt: true, _count: { select: { tables: true } } },
      orderBy: { id: "asc" }, ...page(query) }, query);
    return rows.map((area) => stamp(business, { id: area.id, outlet_id: null, status: area.active ? "active" : "inactive", title: area.name,
      name: area.name, code: area.code || null, sort_order: area.sortOrder, table_count: area._count?.tables || 0,
      created_at: iso(area.createdAt), updated_at: iso(area.updatedAt) }));
  },

  async "payment-gateway"({ business, query, client }) {
    businessWide(query);
    // findUnique, never loadGatewayConfig: that one creates a config row, and an export must not write.
    const config = await client.paymentGatewayConfig.findUnique({ where: { businessId: business.id } });
    if (!config) return singlePage(query, []);
    const last = await client.paymentGatewayEvent.findFirst({ where: { businessId: business.id }, orderBy: { createdAt: "desc" }, select: { event: true, createdAt: true } });
    const complete = Boolean(config.keyId && config.keySecretEnc && config.webhookSecretEnc);
    return singlePage(query, [stamp(business, {
      id: config.id, outlet_id: null, status: config.enabled ? "enabled" : complete ? "disabled" : "incomplete", title: "Razorpay",
      provider: config.provider || "razorpay", enabled: config.enabled,
      mode: config.keyId?.startsWith("rzp_live_") ? "live" : config.keyId?.startsWith("rzp_test_") ? "test" : null,
      key_id_last4: config.keyId ? config.keyId.slice(-4) : null, key_secret_set: Boolean(config.keySecretEnc), webhook_secret_set: Boolean(config.webhookSecretEnc),
      last_event: last?.event || null, last_event_at: iso(last?.createdAt), created_at: iso(config.createdAt), updated_at: iso(config.updatedAt),
    })]);
  },

  async "marketing-templates"({ business, query, client }) {
    businessWide(query);
    const rows = await readExportPage(client.marketingTemplate, { where: { businessId: business.id }, orderBy: { id: "asc" }, ...page(query) }, query);
    return rows.map((template) => stamp(business, { id: template.id, outlet_id: null, status: "active", title: template.name,
      channel: template.channel, name: template.name, whatsapp_template_name: template.whatsappTemplateName || null, language: template.language || null,
      dlt_template_id: template.dltTemplateId || null, provider_template_id: template.providerTemplateId || null, body: template.body,
      variables: Array.isArray(template.variables) ? template.variables : [], created_at: iso(template.createdAt), updated_at: iso(template.updatedAt) }));
  },

  async "marketing-config"({ business, query, client }) {
    businessWide(query);
    const config = await client.marketingConfig.findUnique({ where: { businessId: business.id } });
    if (!config) return singlePage(query, []);
    return singlePage(query, [stamp(business, {
      id: config.id, outlet_id: null, status: config.whatsappEnabled || config.smsEnabled ? "enabled" : "disabled", title: "Marketing channels",
      whatsapp_enabled: config.whatsappEnabled, whatsapp_configured: Boolean(config.whatsappPhoneNumberId && config.whatsappAccessTokenEnc),
      whatsapp_access_token_set: Boolean(config.whatsappAccessTokenEnc), whatsapp_app_secret_set: Boolean(config.whatsappAppSecretEnc),
      sms_enabled: config.smsEnabled, sms_provider: config.smsProvider || null, sms_sender_id: config.smsSenderId || null,
      sms_dlt_entity_id: config.smsDltEntityId || null, sms_credentials_set: Boolean(config.smsCredentialsEnc),
      send_window_start: config.sendWindowStart, send_window_end: config.sendWindowEnd, utc_offset_minutes: config.utcOffsetMinutes,
      weekly_cap: config.weeklyCap, whatsapp_cost_per_message: Number(config.whatsappCostPerMessage), sms_cost_per_message: Number(config.smsCostPerMessage),
      created_at: iso(config.createdAt), updated_at: iso(config.updatedAt),
    })]);
  },

  async "pay-profiles"({ business, query, client }) {
    businessWide(query);
    const rows = await readExportPage(client.payProfile, { where: { businessId: business.id },
      select: { id: true, businessId: true, userId: true, payType: true, pfEnabled: true, esiEnabled: true, overtimeEligible: true, allowances: true, deductions: true,
        pan: true, uan: true, esiNumber: true, bankName: true, bankAccountLast4: true, ifsc: true, active: true, createdAt: true, updatedAt: true, user: { select: { name: true } } },
      orderBy: { id: "asc" }, ...page(query) }, query);
    // Only structure and completeness: amounts, tax ids and bank details stay in the POS.
    return rows.map((profile) => stamp(business, { id: profile.id, outlet_id: null, status: profile.active ? "active" : "inactive",
      title: profile.user?.name || "Staff", user_id: profile.userId, user_name: profile.user?.name || null, pay_type: profile.payType,
      pf_enabled: profile.pfEnabled, esi_enabled: profile.esiEnabled, overtime_eligible: profile.overtimeEligible,
      allowance_count: Array.isArray(profile.allowances) ? profile.allowances.length : 0, deduction_count: Array.isArray(profile.deductions) ? profile.deductions.length : 0,
      statutory_ids_complete: Boolean(profile.pan && profile.uan && (!profile.esiEnabled || profile.esiNumber)),
      bank_details_complete: Boolean(profile.bankName && profile.bankAccountLast4 && profile.ifsc),
      created_at: iso(profile.createdAt), updated_at: iso(profile.updatedAt) }));
  },

  async "report-schedules"({ business, query, client }) {
    businessWide(query);
    const rows = await readExportPage(client.stateDocument, { where: { key: { startsWith: `report-schedule:${business.id}:sch_` } },
      select: { key: true, data: true, updatedAt: true }, orderBy: { key: "asc" }, ...page(query) }, query, { idField: "key" });
    return rows.map(({ data, updatedAt }) => {
      ownDoc(business, data);
      const recipients = Array.isArray(data.recipients) ? data.recipients : [];
      return stamp(business, { id: data.id, outlet_id: null, status: data.active === false ? "paused" : "active",
        title: `${REPORT_KEYS[data.report_key] || data.report_key} · ${data.frequency}`, report_key: data.report_key, format: data.format, frequency: data.frequency,
        recipient_count: recipients.length, recipient_domains: [...new Set(recipients.map((email) => String(email).split("@")[1]).filter(Boolean))],
        last_run_at: data.last_run_at || null, last_status: data.last_status || null, last_period: data.last_period || null,
        created_by_name: data.created_by_name || null, created_at: data.created_at || null, updated_at: iso(updatedAt) });
    });
  },

  async "printer-jobs"({ business, query, client }) {
    businessWide(query);
    const rows = await readExportPage(client.stateDocument, { where: { key: { startsWith: `print:${business.id}:` }, ...range(query, "updatedAt") },
      select: { key: true, data: true, updatedAt: true }, orderBy: { key: "asc" }, ...page(query) }, query, { idField: "key" });
    // The payload (receipt contents, customer details) never leaves the POS.
    return rows.map(({ data, updatedAt }) => {
      ownDoc(business, data);
      return stamp(business, { id: data.id, outlet_id: null, status: data.status || "queued", title: `${data.type || "receipt"} → ${data.target || "default"}`,
        type: data.type || "receipt", target: data.target || "default", copies: data.copies || 1, auto_print: Boolean(data.auto_print),
        error: data.error ? String(data.error).slice(0, 200) : null, claimed_by: data.claimed_by || null, claimed_at: data.claimed_at || null,
        completed_at: data.completed_at || null, created_at: data.created_at || null, updated_at: data.updated_at || iso(updatedAt) });
    });
  },

  async "backup-status"({ business, query, client }) {
    businessWide(query);
    const key = `backup-status:${business.id}`;
    const doc = await client.stateDocument.findUnique({ where: { key }, select: { data: true, updatedAt: true } });
    if (!doc) return singlePage(query, []);
    const data = ownDoc(business, doc.data);
    const failedLast = data.last_failure_at && (!data.last_success_at || Date.parse(data.last_failure_at) > Date.parse(data.last_success_at));
    // The latest attempt decides: a failure after the last good copy is reported as failed.
    const status = failedLast ? "failed" : data.last_verified ? "verified" : "never";
    return singlePage(query, [stamp(business, { id: key, outlet_id: null, status, title: "Nightly off-site backup",
      last_success_at: data.last_success_at || null, last_verified: Boolean(data.last_verified), last_bytes: data.last_bytes ?? null,
      last_failure_at: data.last_failure_at || null, last_error: data.last_error || null, storage: data.storage || null,
      created_at: null, updated_at: iso(doc.updatedAt) })]);
  },
};

export const PHASE1_EXPORT_RESOURCES = Object.freeze(Object.keys(handlers));
// Resources read through more than one cursor group.
export const PHASE1_GROUPED_RESOURCES = Object.freeze(["cashier-shifts"]);

export const exportPhase1Rows = ({ resource, business, query = {}, client }) => handlers[resource]({ business, query, client });
