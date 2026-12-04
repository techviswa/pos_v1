import { Router } from "express";

import { requireAnyPermission, requirePermission } from "../../shared/middleware/authGuard.middleware.js";
import { asyncHandler } from "../../shared/utils/asyncHandler.js";
import { printerController } from "./printer.controller.js";
import { timingSafeEqual } from "node:crypto";
import { createHttpError } from "../../shared/utils/http-error.js";
import { createRateLimiter } from "../../shared/middleware/rateLimit.middleware.js";
import { printerHelpersService } from "./printer-helpers.service.js";
import { receiptPrintingService } from "./receipt-printing.service.js";

const router = Router();
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const manage = requirePermission("settings");

// Pairing is public (the shop computer has no staff session); a code is 8 characters and lives 15 minutes.
const pairLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10, code: "PAIRING_RATE_LIMITED" });
router.post("/agent/pair", pairLimiter, asyncHandler(async (req, res) => {
  const body = req.body || {};
  ok(res, await printerHelpersService.pair({ code: body.code, computer: body.computer, printers: body.printers, defaultPrinter: body.default_printer, version: body.version }), 201);
}));

// Helpers sign in with their id and key: paired helpers (Settings) or ones configured in PRINTER_AGENTS_JSON.
router.use("/agent", asyncHandler(async (req, _res, next) => {
  const id = String(req.get("x-printer-agent-id") || "");
  const key = String(req.get("x-printer-agent-key") || "");
  const paired = await printerHelpersService.authenticate(id, key);
  if (paired) {
    req.context = { ...req.context, businessId: paired.businessId };
    req.printerAgentId = id;
    req.pairedHelper = true;
    return next();
  }
  const agents = JSON.parse(process.env.PRINTER_AGENTS_JSON || "{}");
  const config = agents[id];
  const expected = Buffer.from(String(config?.key || ""));
  const actual = Buffer.from(key);
  if (!config?.business_id || !expected.length || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw createHttpError({ statusCode: 401, message: "Invalid printer agent credentials" });
  }
  req.context = { ...req.context, businessId: config.business_id };
  req.printerAgentId = id;
  return next();
}));

router.post("/agent/heartbeat", asyncHandler(async (req, res) => {
  if (!req.pairedHelper) return printerController.agentHeartbeat(req, res);
  const config = await printerHelpersService.heartbeat({ businessId: req.context.businessId, helperId: req.printerAgentId, report: req.body || {} });
  return ok(res, { status: "online", config });
}));
router.post("/agent/claim-next", asyncHandler(printerController.claimNext));
router.post("/agent/jobs/:jobId/complete", asyncHandler(printerController.complete));
router.post("/agent/jobs/:jobId/fail", asyncHandler(printerController.fail));

// Settings: add, set up, configure and test printer helpers.
router.get("/helpers", requireAnyPermission("settings", "billing", "bills"), asyncHandler(async (req, res) => ok(res, await printerHelpersService.list({ businessId: req.context.businessId, outletScope: req.context.outletScope || null }))));
router.post("/helpers", manage, asyncHandler(async (req, res) => ok(res, await printerHelpersService.create({ businessId: req.context.businessId, payload: req.body || {}, user: req.user }), 201)));
router.put("/helpers/:helperId", manage, asyncHandler(async (req, res) => ok(res, await printerHelpersService.update({ businessId: req.context.businessId, helperId: req.params.helperId, payload: req.body || {} }))));
router.delete("/helpers/:helperId", manage, asyncHandler(async (req, res) => ok(res, await printerHelpersService.remove({ businessId: req.context.businessId, helperId: req.params.helperId }))));
router.post("/helpers/:helperId/pairing", manage, asyncHandler(async (req, res) => ok(res, await printerHelpersService.repair({ businessId: req.context.businessId, helperId: req.params.helperId }))));
router.post("/helpers/:helperId/test", manage, asyncHandler(async (req, res) => ok(res, await receiptPrintingService.printTest({ businessId: req.context.businessId, helperId: req.params.helperId }), 202)));

// Till and Bills: send a bill's receipt to the outlet's printer helper.
router.post("/receipts", requireAnyPermission("billing", "bills"), asyncHandler(async (req, res) => ok(res, await receiptPrintingService.printBill({
  tenantId: req.context.tenantId, businessId: req.context.businessId, billId: req.body?.bill_id, outletScope: req.context.outletScope || null, auto: req.body?.auto === true,
}), 202)));

router.get("/agents", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.listAgents));
router.get("/", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.list));
router.post("/", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.create));
router.get("/:jobId", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.getById));
router.post("/:jobId/complete", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.complete));
router.post("/:jobId/fail", requireAnyPermission("billing", "bills", "kot"), asyncHandler(printerController.fail));

export default router;
