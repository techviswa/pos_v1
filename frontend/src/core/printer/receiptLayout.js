import QRCode from "qrcode";
import { formatCurrency } from "../../lib/pos";
import { feedbackUrlFor, toReceiptData } from "../billing/receipt/printReceipt";

// The receipt as printable lines for the printer helper, built on this device (used when the till prints without
// internet). Same lines as the server's backend/src/core/printer/receipt-layout.js; keep the two in step.

const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
const formatDateTime = (value) => {
  const parsed = value ? new Date(value) : new Date();
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
};

export const qrLine = (data) => {
  const { modules } = QRCode.create(String(data), { errorCorrectionLevel: "M" });
  let bits = "";
  for (let row = 0; row < modules.size; row += 1) for (let col = 0; col < modules.size; col += 1) bits += modules.get(row, col) ? "1" : "0";
  return { t: "qr", data: String(data), modules: modules.size, bits };
};

export const buildReceiptLayout = ({ bill, settings = {}, paperMm = 80 }) => {
  const data = toReceiptData(bill);
  const money = (value) => formatCurrency(value, settings.currency);
  const lines = [];
  const text = (value, options = {}) => { if (clean(value)) lines.push({ t: "text", text: clean(value), align: options.align || "left", bold: Boolean(options.bold), size: options.size || "normal" }); };
  const row = (left, right, options = {}) => lines.push({ t: "row", left: clean(left), right: clean(right), bold: Boolean(options.bold), size: options.size || "normal" });
  const rule = () => lines.push({ t: "rule" });

  text(settings.shopName || "Receipt", { align: "center", bold: true, size: "large" });
  for (const line of [settings.address, settings.phone ? `Phone ${settings.phone}` : "", settings.gst ? `GSTIN ${settings.gst}` : ""]) text(line, { align: "center", size: "small" });
  rule();
  text(data.provisional ? "PROVISIONAL RECEIPT" : data.gst ? "TAX INVOICE" : "RECEIPT", { align: "center", bold: true });
  row(data.provisional ? "Ref" : "Invoice", data.number, { bold: true });
  row("Date", formatDateTime(data.issuedAt));
  if (data.service) row("Order", data.service);
  if (data.customer) row("Customer", data.customer);
  if (data.provisional) text("Taken offline. The tax invoice number is issued when this bill syncs.", { size: "small" });
  rule();
  for (const item of data.items) {
    row(`${item.name} x${item.quantity}`, money(item.total));
    if (item.options.length) text(`  ${item.options.join(", ")}`, { size: "small" });
  }
  if (data.notes) text(`Note: ${data.notes}`, { size: "small" });
  rule();
  row("Subtotal", money(data.subtotal));
  if (data.discount > 0) row(data.discountLabel, `-${money(data.discount)}`);
  if (data.loyaltyDiscount > 0) row("Loyalty points", `-${money(data.loyaltyDiscount)}`);
  if (data.serviceCharge > 0) row("Service charge", money(data.serviceCharge));
  if (data.gst && data.tax > 0) {
    if (data.gst.igst > 0) row(`IGST ${data.gst.rate}%`, money(data.gst.igst));
    else { row(`CGST ${data.gst.rate / 2}%`, money(data.gst.cgst)); row(`SGST ${data.gst.rate / 2}%`, money(data.gst.sgst)); }
  } else if (data.tax > 0) row("Tax", money(data.tax));
  if (data.tip > 0) row("Tip", money(data.tip));
  row("TOTAL", money(data.total), { bold: true, size: "large" });
  for (const payment of data.payments) row(`Paid by ${payment.method}${payment.pending ? " (pending)" : ""}`, money(payment.amount));
  if (data.due > 0) row("Balance due", money(data.due), { bold: true });
  if (data.offerTitle || data.offerMessage) { rule(); text(data.offerTitle, { align: "center", bold: true }); text(data.offerMessage, { align: "center", size: "small" }); }
  const feedbackUrl = feedbackUrlFor(bill);
  if (feedbackUrl) { rule(); text("Scan to rate your visit", { align: "center", size: "small" }); lines.push(qrLine(feedbackUrl)); }
  rule();
  text(settings.footer || "Thank you!", { align: "center", size: "small" });
  return { paper_mm: [58, 80].includes(Number(paperMm)) ? Number(paperMm) : 80, lines };
};
