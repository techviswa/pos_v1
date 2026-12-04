import QRCode from "qrcode";

// The receipt as simple printable lines for the printer helper, with the same content as the receipt the till prints
// in the browser (frontend/src/core/billing/receipt/printReceipt.js). Built on the server from the saved bill.
// Line kinds: {t:"text", text, align, bold, size:"small"|"normal"|"large"}, {t:"row", left, right, bold, size},
// {t:"rule"}, {t:"qr", data, modules, bits} (bits: row-major "0"/"1" of a modules x modules QR symbol).

export const PAPER_WIDTHS = [58, 80];
const amount = (value) => Number(value || 0);
const clean = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();

const formatMoney = (value, symbol = "₹") => `${symbol}${amount(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatDateTime = (value, timeZone) => {
  const date = value ? new Date(value) : new Date();
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return new Intl.DateTimeFormat("en-IN", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(safe);
};

const itemOptions = (item) => [
  item.variation_name || (typeof item.variation === "string" ? item.variation : item.variation?.name),
  ...(Array.isArray(item.addons) ? item.addons.map((addon) => addon?.name || addon) : []),
  ...(Array.isArray(item.removals) ? item.removals.map((removal) => `No ${removal?.name || removal}`) : []),
  item.custom_note || item.customNote,
].filter((option) => typeof option === "string" && option.trim());

/** Same fields the browser receipt prints (toReceiptData), from a serialized bill. */
export function receiptData(bill = {}) {
  const payments = (Array.isArray(bill.payments) ? bill.payments : []).filter((payment) => payment && !["failed", "cancelled"].includes(payment.status));
  const gst = bill.gst_breakup || null;
  return {
    number: bill.invoice_number || bill.id,
    issuedAt: bill.created_at || null,
    service: ((label) => [label, bill.token_number && !String(label || "").includes(String(bill.token_number)) ? `Token ${bill.token_number}` : ""].filter(Boolean).join(" · "))(bill.fulfillment_label || bill.order_type),
    customer: [bill.customer_name || bill.customerName, bill.customer_phone].filter((part) => part && part !== "Walk-in" && part !== "Walk-in Customer").join(" · "),
    notes: bill.notes || "",
    items: (Array.isArray(bill.items) ? bill.items : []).map((item) => ({
      name: item.name || "Item",
      quantity: amount(item.quantity) || 1,
      total: amount(item.line_total ?? item.total ?? amount(item.price) * (amount(item.quantity) || 1)),
      options: itemOptions(item),
    })),
    subtotal: amount(bill.subtotal),
    discountLabel: bill.discount_label || "Discount",
    discount: amount(bill.discount_amount),
    loyaltyDiscount: amount(bill.loyalty_discount),
    serviceCharge: amount(bill.service_charge),
    gst: gst ? { rate: amount(gst.gst_rate), cgst: amount(gst.cgst), sgst: amount(gst.sgst), igst: amount(gst.igst) } : null,
    tax: amount(bill.tax),
    tip: amount(bill.tip_amount),
    total: amount(bill.total),
    payments: payments.length
      ? payments.map((payment) => ({ method: payment.method || "Payment", amount: amount(payment.amount), pending: payment.status && payment.status !== "confirmed" }))
      : bill.payment_type ? [{ method: bill.payment_type, amount: amount(bill.total), pending: false }] : [],
    due: amount(bill.due_amount),
    offerTitle: bill.printable_offer_title || "",
    offerMessage: bill.printable_offer_message || "",
  };
}

/** A QR symbol as a line the helper can draw (or send to a receipt printer's own QR command). */
export function qrLine(data) {
  const { modules } = QRCode.create(String(data), { errorCorrectionLevel: "M" });
  let bits = "";
  for (let row = 0; row < modules.size; row += 1) for (let col = 0; col < modules.size; col += 1) bits += modules.get(row, col) ? "1" : "0";
  return { t: "qr", data: String(data), modules: modules.size, bits };
}

/**
 * Printable lines for a bill. profile: business profile (shopName, address, phone, gst, currency, footer, timezone).
 * feedbackUrl: optional link printed as a QR code ("Scan to rate your visit").
 */
export function buildReceiptLayout({ bill, profile = {}, paperMm = 80, feedbackUrl = "" }) {
  const data = receiptData(bill);
  const money = (value) => formatMoney(value, profile.currency || "₹");
  const lines = [];
  const text = (value, options = {}) => { if (clean(value)) lines.push({ t: "text", text: clean(value), align: options.align || "left", bold: Boolean(options.bold), size: options.size || "normal" }); };
  const row = (left, right, options = {}) => lines.push({ t: "row", left: clean(left), right: clean(right), bold: Boolean(options.bold), size: options.size || "normal" });
  const rule = () => lines.push({ t: "rule" });

  text(profile.shopName || "Receipt", { align: "center", bold: true, size: "large" });
  for (const line of [profile.address, profile.phone ? `Phone ${profile.phone}` : "", profile.gst ? `GSTIN ${profile.gst}` : ""]) text(line, { align: "center", size: "small" });
  rule();
  text(data.gst ? "TAX INVOICE" : "RECEIPT", { align: "center", bold: true });
  row("Invoice", data.number, { bold: true });
  row("Date", formatDateTime(data.issuedAt, profile.timezone || "Asia/Kolkata"));
  if (data.service) row("Order", data.service);
  if (data.customer) row("Customer", data.customer);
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
  if (feedbackUrl) { rule(); text("Scan to rate your visit", { align: "center", size: "small" }); lines.push(qrLine(feedbackUrl)); }
  rule();
  text(profile.footer || "Thank you!", { align: "center", size: "small" });
  return { paper_mm: PAPER_WIDTHS.includes(Number(paperMm)) ? Number(paperMm) : 80, lines };
}

/** A short page that proves the helper reaches the printer. */
export function buildTestLayout({ profile = {}, helperName = "", printerName = "", paperMm = 80, now = new Date() }) {
  return {
    paper_mm: PAPER_WIDTHS.includes(Number(paperMm)) ? Number(paperMm) : 80,
    lines: [
      { t: "text", text: clean(profile.shopName || "Printer test"), align: "center", bold: true, size: "large" },
      { t: "rule" },
      { t: "text", text: "Printer helper connected", align: "center", bold: true, size: "normal" },
      { t: "row", left: "Helper", right: clean(helperName) || "-", bold: false, size: "normal" },
      { t: "row", left: "Printer", right: clean(printerName) || "Windows default", bold: false, size: "normal" },
      { t: "row", left: "Time", right: formatDateTime(now, profile.timezone || "Asia/Kolkata"), bold: false, size: "normal" },
      { t: "row", left: "Amount check", right: formatMoney(1234.5, profile.currency || "₹"), bold: false, size: "normal" },
      { t: "rule" },
      { t: "text", text: "If this prints clearly, bills will print here automatically.", align: "center", bold: false, size: "small" },
    ],
  };
}
