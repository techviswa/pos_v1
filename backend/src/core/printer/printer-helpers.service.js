import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import prisma from "../../database/prisma/client.js";
import { createHttpError } from "../../shared/utils/http-error.js";
import { PAPER_WIDTHS } from "./receipt-layout.js";
import { env } from "../../config/env.js";

const originOf = (url) => { try { return new URL(url).origin; } catch { return ""; } };
/** Sites whose tills may hand receipts to the helper directly on the shop computer (works without internet). */
export const localPrintOrigins = () => {
  const listed = Array.isArray(env.corsOrigins) ? env.corsOrigins : [];
  return [...new Set([...listed, env.qrOrdering.publicBaseUrl].map(originOf).filter(Boolean))];
};

// Printer helpers: a small program on the shop computer that prints receipts without the browser's print window.
// An owner/manager adds a helper in Settings and gets a one-time pairing code (15 minutes); the setup file on the
// shop computer exchanges it for the helper's own key. Only a SHA-256 fingerprint of the key is stored here.
// Documents: printer-agent:<business>:<id> (settings and status), printer-agent-index:<id> (business lookup when a
// helper signs in), printer-pairing:<sha256(code)> (pending pairing).

const MAX_HELPERS = 10;
const PAIRING_MS = 15 * 60 * 1000;
export const ONLINE_MS = 90 * 1000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const helperKey = (businessId, id) => `printer-agent:${businessId}:${id}`;
const indexKey = (id) => `printer-agent-index:${id}`;
const pairingKey = (codeHash) => `printer-pairing:${codeHash}`;
const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const fail = (statusCode, message, code = "PRINTER_HELPER_INVALID") => { throw createHttpError({ statusCode, code, message }); };
const now = () => new Date();
const normalizeCode = (code) => String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const text = (value, limit, label) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.trim().length > limit) fail(400, `Keep the ${label} within ${limit} characters`);
  return value.trim();
};

async function readHelper(businessId, id) {
  const row = await prisma.stateDocument.findUnique({ where: { key: helperKey(businessId, String(id || "")) } });
  return row?.data?.business_id === businessId && row.data.helper ? row.data : null;
}
const saveHelper = (helper) => prisma.stateDocument.upsert({ where: { key: helperKey(helper.business_id, helper.agent_id) }, create: { key: helperKey(helper.business_id, helper.agent_id), data: helper }, update: { data: helper } });

/** What screens see: never the key fingerprint or pairing hash. */
export const publicHelper = (helper, at = Date.now()) => ({
  id: helper.agent_id, name: helper.name, outlet_id: helper.outlet_id || null, printer_name: helper.printer_name || "", mode: helper.mode || "windows",
  network_address: helper.network_address || "", paper_mm: helper.paper_mm || 80, auto_print: helper.auto_print !== false, copies: helper.copies || 1,
  paired: Boolean(helper.key_hash), pairing_expires_at: helper.pairing?.expires_at || null, computer: helper.computer || "", printers: helper.printers || [],
  default_printer: helper.default_printer || "", version: helper.version || null, last_seen_at: helper.last_seen_at || null,
  online: Boolean(helper.key_hash && helper.last_seen_at && at - Date.parse(helper.last_seen_at) < ONLINE_MS),
  created_at: helper.created_at,
});

async function issuePairing(helper) {
  if (helper.pairing?.code_hash) await prisma.stateDocument.deleteMany({ where: { key: pairingKey(helper.pairing.code_hash) } });
  const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  const expiresAt = new Date(Date.now() + PAIRING_MS).toISOString();
  const codeHash = sha256(code);
  await prisma.stateDocument.create({ data: { key: pairingKey(codeHash), data: { business_id: helper.business_id, agent_id: helper.agent_id, expires_at: expiresAt } } });
  helper.pairing = { code_hash: codeHash, expires_at: expiresAt };
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at: expiresAt };
}

async function assertOutlet(businessId, outletId) {
  if (!outletId) return null;
  const outlet = await prisma.outlet.findFirst({ where: { id: String(outletId), businessId }, select: { id: true } });
  if (!outlet) fail(404, "Outlet not found");
  return outlet.id;
}

export const printerHelpersService = {
  async list({ businessId, outletScope = null }) {
    const rows = await prisma.stateDocument.findMany({ where: { key: { startsWith: `printer-agent:${businessId}:` } } });
    return rows.map((row) => row.data).filter((data) => data?.helper && data.business_id === businessId)
      .filter((helper) => !outletScope || (helper.outlet_id && outletScope.includes(helper.outlet_id)))
      .map((helper) => publicHelper(helper)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  },

  async create({ businessId, payload = {}, user }) {
    const name = text(payload.name, 40, "helper name") || "Counter printer";
    const outletId = await assertOutlet(businessId, payload.outlet_id);
    const count = await prisma.stateDocument.count({ where: { key: { startsWith: `printer-agent:${businessId}:` } } });
    if (count >= MAX_HELPERS) fail(409, `A business can have up to ${MAX_HELPERS} printer helpers. Remove one you no longer use.`);
    const agentId = `pa_${randomBytes(9).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    const helper = { helper: true, agent_id: agentId, business_id: businessId, name, outlet_id: outletId, printer_name: "", mode: "windows", network_address: "",
      paper_mm: 80, auto_print: true, copies: 1, key_hash: null, created_at: now().toISOString(), created_by: user?.id || null };
    const pairing = await issuePairing(helper);
    await prisma.stateDocument.create({ data: { key: indexKey(agentId), data: { business_id: businessId, agent_id: agentId } } });
    await saveHelper(helper);
    return { helper: publicHelper(helper), pairing };
  },

  /** A new pairing code; the computer that had this helper stops printing until it is set up again. */
  async repair({ businessId, helperId }) {
    const helper = await readHelper(businessId, helperId);
    if (!helper) fail(404, "Printer helper not found");
    helper.key_hash = null;
    const pairing = await issuePairing(helper);
    await saveHelper(helper);
    return { helper: publicHelper(helper), pairing };
  },

  async update({ businessId, helperId, payload = {} }) {
    const helper = await readHelper(businessId, helperId);
    if (!helper) fail(404, "Printer helper not found");
    if (payload.name !== undefined) helper.name = text(payload.name, 40, "helper name") || helper.name;
    if (payload.outlet_id !== undefined) helper.outlet_id = await assertOutlet(businessId, payload.outlet_id);
    if (payload.printer_name !== undefined) helper.printer_name = text(payload.printer_name, 200, "printer name");
    if (payload.mode !== undefined) {
      if (!["windows", "network"].includes(payload.mode)) fail(400, "Choose a Windows printer or a network receipt printer");
      helper.mode = payload.mode;
    }
    if (payload.network_address !== undefined) {
      const address = text(payload.network_address, 100, "printer address");
      if (address && !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(address)) fail(400, "Enter the printer address like 192.168.1.50 or 192.168.1.50:9100");
      helper.network_address = address;
    }
    if (helper.mode === "network" && !helper.network_address) fail(400, "Enter the network printer's address");
    if (payload.paper_mm !== undefined) {
      if (!PAPER_WIDTHS.includes(Number(payload.paper_mm))) fail(400, "Choose 58 mm or 80 mm paper");
      helper.paper_mm = Number(payload.paper_mm);
    }
    if (payload.auto_print !== undefined) helper.auto_print = payload.auto_print === true;
    if (payload.copies !== undefined) {
      const copies = Number(payload.copies);
      if (!Number.isInteger(copies) || copies < 1 || copies > 3) fail(400, "Print 1 to 3 copies");
      helper.copies = copies;
    }
    await saveHelper(helper);
    return publicHelper(helper);
  },

  async remove({ businessId, helperId }) {
    const helper = await readHelper(businessId, helperId);
    if (!helper) fail(404, "Printer helper not found");
    const keys = [helperKey(businessId, helper.agent_id), indexKey(helper.agent_id), ...(helper.pairing?.code_hash ? [pairingKey(helper.pairing.code_hash)] : [])];
    await prisma.stateDocument.deleteMany({ where: { key: { in: keys } } });
    return { removed: true };
  },

  /** Public: the setup file on the shop computer exchanges a pairing code for this helper's key (shown once). */
  async pair({ code, computer, printers, defaultPrinter, version }) {
    const normalized = normalizeCode(code);
    if (normalized.length !== 8) fail(400, "Enter the 8-character pairing code from Settings", "PAIRING_CODE_INVALID");
    const codeHash = sha256(normalized);
    const pending = await prisma.stateDocument.findUnique({ where: { key: pairingKey(codeHash) } });
    if (!pending?.data?.agent_id || Date.parse(pending.data.expires_at) < Date.now()) fail(400, "This pairing code is wrong or has expired. Create a new one in Settings.", "PAIRING_CODE_INVALID");
    const helper = await readHelper(pending.data.business_id, pending.data.agent_id);
    if (!helper || helper.pairing?.code_hash !== codeHash) fail(400, "This pairing code is no longer valid. Create a new one in Settings.", "PAIRING_CODE_INVALID");
    const key = randomBytes(32).toString("base64url");
    Object.assign(helper, { key_hash: sha256(key), pairing: null, paired_at: now().toISOString(), last_seen_at: now().toISOString() });
    this.applyReport(helper, { computer, printers, default_printer: defaultPrinter, version });
    await prisma.stateDocument.deleteMany({ where: { key: pairingKey(codeHash) } });
    await saveHelper(helper);
    return { agent_id: helper.agent_id, key, name: helper.name, config: this.config(helper) };
  },

  applyReport(helper, report = {}) {
    if (typeof report.computer === "string") helper.computer = report.computer.slice(0, 60);
    if (Array.isArray(report.printers)) helper.printers = report.printers.filter((name) => typeof name === "string" && name.trim()).map((name) => name.slice(0, 200)).slice(0, 50);
    if (typeof report.default_printer === "string") helper.default_printer = report.default_printer.slice(0, 200);
    if (typeof report.version === "string") helper.version = report.version.slice(0, 20);
    // Until someone chooses, print on the computer's default printer.
    if (!helper.printer_name && helper.default_printer) helper.printer_name = helper.default_printer;
  },

  config(helper) {
    return {
      printer_name: helper.printer_name || helper.default_printer || "", mode: helper.mode || "windows", network_address: helper.network_address || "",
      paper_mm: helper.paper_mm || 80, copies: helper.copies || 1, auto_print: Boolean(helper.auto_print), local_origins: localPrintOrigins(),
    };
  },

  /** Signs a helper in from its id and key. Returns { businessId, helper } or null. */
  async authenticate(agentId, key) {
    if (!/^pa_[a-z0-9]{6,20}$/.test(String(agentId || "")) || !key) return null;
    const index = await prisma.stateDocument.findUnique({ where: { key: indexKey(agentId) } });
    const businessId = index?.data?.business_id;
    if (!businessId) return null;
    const helper = await readHelper(businessId, agentId);
    if (!helper?.key_hash) return null;
    const expected = Buffer.from(helper.key_hash, "hex"), actual = Buffer.from(sha256(key), "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? { businessId, helper } : null;
  },

  /** Records that a helper is running (and which printers it sees); returns its current settings. */
  async heartbeat({ businessId, helperId, report = {} }) {
    const helper = await readHelper(businessId, helperId);
    if (!helper) return null;
    helper.last_seen_at = now().toISOString();
    this.applyReport(helper, report);
    await saveHelper(helper);
    return this.config(helper);
  },

  /** The online helper that prints for an outlet: one set to that outlet first, else one for the whole business. */
  async forOutlet({ businessId, outletId, autoOnly = false }) {
    const helpers = (await this.list({ businessId })).filter((helper) => helper.online && (!autoOnly || helper.auto_print));
    return helpers.find((helper) => outletId && helper.outlet_id === outletId) || helpers.find((helper) => !helper.outlet_id) || null;
  },
};
