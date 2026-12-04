import React, { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { API_URL } from "../../../lib/apiUrl";
import { apiData } from "../../../lib/apiData";
import { getApiErrorMessage } from "../../../lib/apiErrors";
import { printReceipt } from "./printReceipt";

// Receipt buttons for the till and Bills. When a printer helper is running for the bill's outlet the receipt goes
// straight to the printer (automatically after a sale if the helper is set to); otherwise, or when that fails, the
// browser's print window is used. The status line reports what actually happened to the print job.

let helpersCache = { at: 0, data: null, request: null };
const loadHelpers = async () => {
  if (helpersCache.data && Date.now() - helpersCache.at < 30000) return helpersCache.data;
  helpersCache.request ||= axios.get(`${API_URL}/api/printer/helpers`, { withCredentials: true, skipCache: true })
    .then((response) => { helpersCache = { at: Date.now(), data: apiData(response) || [], request: null }; return helpersCache.data; })
    .catch(() => { helpersCache = { at: Date.now(), data: [], request: null }; return []; });
  return helpersCache.request;
};
export const resetPrinterHelpersCache = () => { helpersCache = { at: 0, data: null, request: null }; };
const billOutlet = (bill) => bill?.outlet_id || bill?.outletId || bill?.metadata?.outlet_id || null;
export const helperForBill = (helpers, bill) => {
  const online = (helpers || []).filter((helper) => helper.online);
  const outletId = billOutlet(bill);
  return online.find((helper) => outletId && helper.outlet_id === outletId) || online.find((helper) => !helper.outlet_id) || null;
};

export function ReceiptPrintActions({ bill, settings, autoPrint = false, testId = "print-receipt", children = null }) {
  const [helper, setHelper] = useState(null);
  const [status, setStatus] = useState(null);
  const autoSent = useRef(null);
  const polling = useRef(0);
  const browserPrint = useCallback(async () => {
    try { await printReceipt({ bill, settings }); } catch { toast.error("Could not open the print dialog. Try again."); }
  }, [bill, settings]);

  useEffect(() => {
    let active = true;
    setStatus(null);
    if (!bill?.id || bill.offline) { setHelper(null); return undefined; }
    loadHelpers().then((helpers) => { if (active) setHelper(helperForBill(helpers, bill)); });
    return () => { active = false; polling.current += 1; };
  }, [bill]);

  const follow = useCallback(async (jobId, name) => {
    const ticket = ++polling.current;
    const started = Date.now();
    while (ticket === polling.current && Date.now() - started < 20000) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (ticket !== polling.current) return;
      try {
        const job = apiData(await axios.get(`${API_URL}/api/printer/${jobId}`, { withCredentials: true, skipCache: true }));
        if (job?.status === "completed") { setStatus({ kind: "done", text: `Printed on ${name}` }); return; }
        if (job?.status === "failed" || job?.status === "expired") { setStatus({ kind: "error", text: `Not printed: ${job.error || "the printer reported a problem"}` }); return; }
      } catch { /* keep waiting */ }
    }
    if (ticket === polling.current) setStatus({ kind: "error", text: `${name} has not printed it yet. Check the printer, or print in the browser.` });
  }, []);

  const send = useCallback(async (auto) => {
    if (!helper) return;
    setStatus({ kind: "busy", text: `Sending to ${helper.name}…` });
    try {
      const job = apiData(await axios.post(`${API_URL}/api/printer/receipts`, { bill_id: bill.id, auto }, { withCredentials: true }));
      setStatus({ kind: "busy", text: `Printing on ${job.helper?.name || helper.name}…` });
      await follow(job.job_id, job.helper?.name || helper.name);
    } catch (error) {
      if (auto && error?.response?.status === 409) { setStatus(null); resetPrinterHelpersCache(); return; }
      setStatus({ kind: "error", text: getApiErrorMessage(error, "The receipt could not be sent to the printer") });
    }
  }, [bill, helper, follow]);

  // After a sale: print by itself when the outlet's helper is set to print every bill.
  useEffect(() => {
    if (autoPrint && helper?.auto_print && bill?.id && autoSent.current !== bill.id) { autoSent.current = bill.id; void send(true); }
  }, [autoPrint, helper, bill, send]);

  return (
    <>
      <div className="cf-billing-panel__actions" style={{ marginBottom: 12 }}>
        {helper ? (
          <>
            <button className="cf-btn cf-btn--primary" data-testid={testId} disabled={status?.kind === "busy"} onClick={() => send(false)} type="button">Print receipt</button>
            <button className="cf-btn cf-btn--secondary" data-testid={`${testId}-browser`} onClick={browserPrint} type="button">Print in browser</button>
          </>
        ) : (
          <button className="cf-btn cf-btn--primary" data-testid={testId} onClick={browserPrint} type="button">Print receipt</button>
        )}
        {children}
      </div>
      {helper ? <p className="cf-card__meta" style={{ marginTop: -6 }}>Printer: {helper.name}{helper.printer_name ? ` (${helper.printer_name})` : ""}</p> : null}
      {status ? (
        <p role={status.kind === "error" ? "alert" : "status"} data-testid="receipt-print-status" style={{ fontWeight: 600, color: status.kind === "error" ? "var(--cf-red)" : status.kind === "done" ? "var(--cf-green, #15803d)" : undefined }}>
          {status.kind === "done" ? "✓ " : ""}{status.text}
        </p>
      ) : null}
    </>
  );
}
