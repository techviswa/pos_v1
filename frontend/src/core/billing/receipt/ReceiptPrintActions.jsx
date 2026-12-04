import React, { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { API_URL } from "../../../lib/apiUrl";
import { apiData } from "../../../lib/apiData";
import { getApiErrorMessage } from "../../../lib/apiErrors";
import { loadOfflineData, saveOfflineData } from "../../../lib/offlineCache";
import { localHelperStatus, printLocally, resetLocalHelperCache } from "../../printer/localHelper";
import { buildReceiptLayout } from "../../printer/receiptLayout";
import { printReceipt } from "./printReceipt";

// Receipt buttons for the till and Bills. When a printer helper is running for the bill's outlet the receipt goes
// straight to the printer (automatically after a sale if the helper is set to); otherwise, or when that fails, the
// browser's print window is used. Without internet (offline bills, or the server cannot be reached) the receipt is
// handed to the helper on this computer directly. The status line reports what actually happened to the print job.

let helpersCache = { at: 0, data: null, reachable: true, request: null };
const loadHelpers = async () => {
  if (helpersCache.data && Date.now() - helpersCache.at < 30000) return helpersCache;
  helpersCache.request ||= axios.get(`${API_URL}/api/printer/helpers`, { withCredentials: true, skipCache: true })
    .then((response) => {
      const data = apiData(response) || [];
      saveOfflineData("printer-helpers", data);
      helpersCache = { at: Date.now(), data, reachable: true, request: null };
      return helpersCache;
    })
    .catch((error) => {
      // No answer at all: use the copy saved while online, so the helper on this computer is still recognised.
      const reachable = Boolean(error?.response);
      helpersCache = { at: Date.now(), data: reachable ? [] : loadOfflineData("printer-helpers")?.data || [], reachable, request: null };
      return helpersCache;
    });
  return helpersCache.request;
};
export const resetPrinterHelpersCache = () => { helpersCache = { at: 0, data: null, reachable: true, request: null }; resetLocalHelperCache(); };
const billOutlet = (bill) => bill?.outlet_id || bill?.outletId || bill?.metadata?.outlet_id || null;
const servesBill = (helper, bill) => !helper.outlet_id || !billOutlet(bill) || helper.outlet_id === billOutlet(bill);
export const helperForBill = (helpers, bill) => {
  const online = (helpers || []).filter((helper) => helper.online);
  const outletId = billOutlet(bill);
  return online.find((helper) => outletId && helper.outlet_id === outletId) || online.find((helper) => !helper.outlet_id) || null;
};

/**
 * Where this bill's receipt prints: { helper, local, fallback }. `local` prints through the helper on this computer;
 * `fallback` is that local helper kept for when the server cannot be reached. Only a helper of this business (from
 * the saved helper list) is used locally.
 */
export const choosePrintTarget = ({ helpers, reachable, local, bill }) => {
  const known = local ? (helpers || []).find((helper) => helper.id === local.agent_id) : null;
  const localTarget = known && servesBill(known, bill)
    ? { ...known, name: known.name || local.name, printer_name: local.printer_name || known.printer_name, auto_print: Boolean(local.auto_print), paper_mm: local.paper_mm || known.paper_mm }
    : null;
  if (bill?.offline || !reachable) return localTarget ? { helper: localTarget, local: true, fallback: null } : null;
  const remote = helperForBill(helpers, bill);
  if (remote) return { helper: remote, local: false, fallback: localTarget };
  return localTarget ? { helper: localTarget, local: true, fallback: null } : null;
};

export function ReceiptPrintActions({ bill, settings, autoPrint = false, testId = "print-receipt", children = null }) {
  const [target, setTarget] = useState(null);
  const [status, setStatus] = useState(null);
  const autoSent = useRef(null);
  const polling = useRef(0);
  const helper = target?.helper || null;
  const browserPrint = useCallback(async () => {
    try { await printReceipt({ bill, settings }); } catch { toast.error("Could not open the print dialog. Try again."); }
  }, [bill, settings]);

  useEffect(() => {
    let active = true;
    setStatus(null);
    if (!bill?.id) { setTarget(null); return undefined; }
    Promise.all([loadHelpers(), localHelperStatus()]).then(([helpers, local]) => {
      if (active) setTarget(choosePrintTarget({ helpers: helpers.data, reachable: helpers.reachable, local, bill }));
    });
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

  const sendLocal = useCallback(async (localHelper) => {
    setStatus({ kind: "busy", text: `Printing on ${localHelper.name}…` });
    try {
      const layout = buildReceiptLayout({ bill, settings, paperMm: localHelper.paper_mm });
      await printLocally({ layout, title: `Receipt ${bill.offline ? bill.id : bill.invoice_number || bill.id}` });
      setStatus({ kind: "done", text: `Printed on ${localHelper.name}` });
    } catch (error) {
      setStatus({ kind: "error", text: `Not printed: ${error.message}` });
    }
  }, [bill, settings]);

  const send = useCallback(async (auto) => {
    if (!target) return;
    if (target.local) { await sendLocal(target.helper); return; }
    setStatus({ kind: "busy", text: `Sending to ${target.helper.name}…` });
    try {
      const job = apiData(await axios.post(`${API_URL}/api/printer/receipts`, { bill_id: bill.id, auto }, { withCredentials: true }));
      setStatus({ kind: "busy", text: `Printing on ${job.helper?.name || target.helper.name}…` });
      await follow(job.job_id, job.helper?.name || target.helper.name);
    } catch (error) {
      // The server cannot be reached: the helper on this computer prints it directly.
      if (!error?.response && target.fallback) { await sendLocal(target.fallback); return; }
      if (auto && error?.response?.status === 409) { setStatus(null); resetPrinterHelpersCache(); return; }
      setStatus({ kind: "error", text: getApiErrorMessage(error, "The receipt could not be sent to the printer") });
    }
  }, [bill, target, follow, sendLocal]);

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
      {helper ? <p className="cf-card__meta" style={{ marginTop: -6 }}>Printer: {helper.name}{helper.printer_name ? ` (${helper.printer_name})` : ""}{target.local ? " · on this computer" : ""}</p> : null}
      {status ? (
        <p role={status.kind === "error" ? "alert" : "status"} data-testid="receipt-print-status" style={{ fontWeight: 600, color: status.kind === "error" ? "var(--cf-red)" : status.kind === "done" ? "var(--cf-green, #15803d)" : undefined }}>
          {status.kind === "done" ? "✓ " : ""}{status.text}
        </p>
      ) : null}
    </>
  );
}
