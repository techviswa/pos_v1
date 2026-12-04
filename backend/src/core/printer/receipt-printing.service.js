import env from "../../config/env.js";
import { createHttpError } from "../../shared/utils/http-error.js";
import { billingService } from "../billing/billing.service.js";
import { readBusinessProfile } from "../businesses/business-profile.js";
import { signFeedbackToken } from "../feedback/feedback-token.js";
import { getBillOutletId } from "../billing/bill-analytics.utils.js";
import { printerService } from "../../services/printer/printer.service.js";
import { printerHelpersService } from "./printer-helpers.service.js";
import { buildReceiptLayout, buildTestLayout } from "./receipt-layout.js";

const feedbackBase = () => String(process.env.AUTH_PUBLIC_URL || env.qrOrdering.publicBaseUrl || "").replace(/\/$/, "");

export const receiptPrintingService = {
  /**
   * Sends a bill's receipt to the printer helper of the bill's outlet. auto: only helpers set to print every bill.
   * Refuses (409 NO_PRINTER_ONLINE) when no helper is running, so the till falls back to the browser's print window.
   */
  async printBill({ tenantId, businessId, billId, outletScope = null, auto = false }) {
    const bill = await billingService.getInvoiceById({ tenantId, invoiceId: String(billId || "") });
    if (!bill || bill.business_id !== businessId) throw createHttpError({ statusCode: 404, message: "Bill not found" });
    const outletId = getBillOutletId(bill);
    if (outletScope && (!outletId || !outletScope.includes(outletId))) throw createHttpError({ statusCode: 403, code: "OUTLET_ACCESS_DENIED", message: "You do not have access to this outlet" });
    const helper = await printerHelpersService.forOutlet({ businessId, outletId, autoOnly: auto });
    if (!helper) throw createHttpError({ statusCode: 409, code: "NO_PRINTER_ONLINE", message: "No printer helper is running for this outlet. Print from the browser instead." });
    const profile = await readBusinessProfile(businessId);
    const feedbackUrl = feedbackBase() && !["void", "refunded"].includes(String(bill.status)) ? `${feedbackBase()}/feedback/${signFeedbackToken(bill.id)}` : "";
    const layout = buildReceiptLayout({ bill, profile, paperMm: helper.paper_mm, feedbackUrl });
    const job = await printerService.queuePrintJob({ businessId, type: "receipt", target: helper.id, payload: { layout }, copies: helper.copies, autoPrint: auto,
      title: `Bill ${bill.invoice_number || bill.id}`, reference: { bill_id: bill.id } });
    return { job_id: job.id, status: job.status, helper: { id: helper.id, name: helper.name, printer_name: helper.printer_name } };
  },

  async printTest({ businessId, helperId }) {
    const helper = (await printerHelpersService.list({ businessId })).find((row) => row.id === helperId);
    if (!helper) throw createHttpError({ statusCode: 404, message: "Printer helper not found" });
    if (!helper.paired) throw createHttpError({ statusCode: 409, code: "HELPER_NOT_PAIRED", message: "Set up this helper on the shop computer first" });
    const profile = await readBusinessProfile(businessId);
    const layout = buildTestLayout({ profile, helperName: helper.name, printerName: helper.mode === "network" ? helper.network_address : helper.printer_name, paperMm: helper.paper_mm });
    const job = await printerService.queuePrintJob({ businessId, type: "test", target: helper.id, payload: { layout }, title: "Test page" });
    return { job_id: job.id, status: job.status, online: helper.online };
  },
};
