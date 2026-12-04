import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { API_URL } from "../../lib/apiUrl";
import { apiData } from "../../lib/apiData";
import { getApiErrorMessage } from "../../lib/apiErrors";
import { useOptionalActiveOutlet } from "../outlets/store/ActiveOutletContext";
import { resetPrinterHelpersCache } from "../billing/receipt/ReceiptPrintActions";

// Settings > Receipt printers: printer helpers print receipts straight to the shop computer's printer.

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "never");
const serverAddress = () => (API_URL || window.location.origin).replace(/\/$/, "");

/** The Windows setup file: downloads the helper from this site, pairs it with the code and starts it at sign-in. */
export const buildSetupFile = ({ code, server = serverAddress(), scriptUrl = `${window.location.origin}/printer-helper/pos-printer-helper.ps1` }) => [
  "@echo off",
  "title Taskoora printer helper setup",
  "echo Setting up the Taskoora printer helper on this computer...",
  'set "TP_DIR=%LOCALAPPDATA%\\TaskooraPrinter"',
  'if not exist "%TP_DIR%" mkdir "%TP_DIR%"',
  `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri '${scriptUrl}' -OutFile (Join-Path $env:LOCALAPPDATA 'TaskooraPrinter\\pos-printer-helper.ps1')"`,
  'if errorlevel 1 (echo Could not download the printer helper. Check the internet connection and try again. & pause & exit /b 1)',
  `powershell -NoProfile -ExecutionPolicy Bypass -File "%TP_DIR%\\pos-printer-helper.ps1" -Install -Server "${server}" -Code "${code}"`,
  "echo.",
  "pause",
  "",
].join("\r\n");

const downloadSetup = (code, name) => {
  const blob = new Blob([buildSetupFile({ code })], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = `Setup printer helper - ${name.replace(/[^\w -]/g, "")}.cmd`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function PairingBox({ helper, pairing }) {
  return (
    <div className="cf-card cf-card--padded" style={{ background: "var(--cf-surface-2, #f8fafc)", marginTop: 8 }} data-testid="pairing-box">
      <strong>Set up "{helper.name}" on the shop computer</strong>
      <ol style={{ margin: "6px 0 6px 18px", padding: 0 }}>
        <li>On the computer connected to the receipt printer, open this page and click <b>Download setup file</b>.</li>
        <li>Double-click the downloaded file. If Windows says it protected your PC, choose <b>More info → Run anyway</b>.</li>
        <li>When it says "Connected", click <b>Test print</b> here.</li>
      </ol>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button className="cf-btn cf-btn--primary cf-btn--small" type="button" onClick={() => downloadSetup(pairing.code, helper.name)}>Download setup file</button>
        <span className="cf-card__meta">Code <b className="cf-table__mono">{pairing.code}</b> · works once, until {when(pairing.expires_at)}</span>
      </div>
    </div>
  );
}

export function PrinterHelpers() {
  const outlets = useOptionalActiveOutlet()?.outlets || [];
  const [helpers, setHelpers] = useState(null);
  const [pairings, setPairings] = useState({});
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState("");
  const request = useRef(0);
  const load = async () => {
    const ticket = ++request.current;
    try { const data = apiData(await axios.get(`${API_URL}/api/printer/helpers`, { withCredentials: true, skipCache: true })) || []; if (ticket === request.current) setHelpers(data); }
    catch (error) { if (ticket === request.current) { setHelpers([]); toast.error(getApiErrorMessage(error, "Printer helpers could not be loaded")); } }
  };
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, 15000);
    return () => clearInterval(timer);
  }, []);
  const act = async (key, work, success) => {
    setBusy(key);
    try { const result = await work(); if (success) toast.success(success); resetPrinterHelpersCache(); await load(); return result; }
    catch (error) { toast.error(getApiErrorMessage(error, "That did not work. Try again.")); return null; }
    finally { setBusy(""); }
  };
  const add = async (event) => {
    event.preventDefault();
    const result = await act("add", async () => apiData(await axios.post(`${API_URL}/api/printer/helpers`, form, { withCredentials: true })));
    if (result) { setPairings((current) => ({ ...current, [result.helper.id]: result.pairing })); setForm(null); }
  };
  const update = (helper, patch) => act(`save-${helper.id}`, async () => axios.put(`${API_URL}/api/printer/helpers/${helper.id}`, patch, { withCredentials: true }));
  const outletName = (id) => (id ? outlets.find((outlet) => outlet.id === id)?.name || "Outlet" : "All outlets");

  return (
    <div className="cf-settings-card" data-testid="printer-helpers">
      <div className="cf-settings-card__title">Receipt printers</div>
      <p className="cf-card__meta">Print bills straight to the shop's printer, without the print window. A small helper runs on the computer the printer is connected to. Without a helper, bills print through the browser as before.</p>
      <p className="cf-card__meta">Without internet, the till on the helper's own computer still prints straight to the printer (including offline bills). The first time, the browser may ask to allow access to this device: choose Allow.</p>
      {(helpers || []).map((helper) => (
        <div key={helper.id} className="cf-card cf-card--padded" style={{ marginBottom: 10 }} data-testid="printer-helper">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <strong>{helper.name} <span className="cf-card__meta">· {outletName(helper.outlet_id)}</span></strong>
            <span role="status" style={{ fontWeight: 600, color: helper.online ? "var(--cf-green, #15803d)" : helper.paired ? "var(--cf-red)" : undefined }}>
              {helper.online ? `Online on ${helper.computer || "shop computer"}` : helper.paired ? `Offline · last seen ${when(helper.last_seen_at)}` : "Waiting for setup"}
            </span>
          </div>
          {helper.paired ? (
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", marginTop: 8 }}>
              <label className="cf-card__meta">Printer type
                <select className="cf-select" aria-label="Printer type" value={helper.mode} onChange={(event) => update(helper, { mode: event.target.value, ...(event.target.value === "network" && !helper.network_address ? { network_address: "192.168.1.100" } : {}) })}>
                  <option value="windows">Printer installed on the computer</option>
                  <option value="network">Network receipt printer (IP)</option>
                </select>
              </label>
              {helper.mode === "network" ? (
                <label className="cf-card__meta">Printer address
                  <input className="cf-input" aria-label="Printer address" defaultValue={helper.network_address} placeholder="192.168.1.100" onBlur={(event) => event.target.value !== helper.network_address && update(helper, { network_address: event.target.value })} />
                </label>
              ) : (
                <label className="cf-card__meta">Printer
                  <select className="cf-select" aria-label="Printer" value={helper.printer_name} onChange={(event) => update(helper, { printer_name: event.target.value })}>
                    {[...new Set([helper.printer_name, ...(helper.printers || [])].filter(Boolean))].map((name) => <option key={name} value={name}>{name}{name === helper.default_printer ? " (Windows default)" : ""}</option>)}
                  </select>
                </label>
              )}
              <label className="cf-card__meta">Paper
                <select className="cf-select" aria-label="Paper width" value={helper.paper_mm} onChange={(event) => update(helper, { paper_mm: Number(event.target.value) })}>
                  <option value={80}>80 mm</option>
                  <option value={58}>58 mm</option>
                </select>
              </label>
              <label className="cf-card__meta">Copies
                <select className="cf-select" aria-label="Copies" value={helper.copies} onChange={(event) => update(helper, { copies: Number(event.target.value) })}>
                  {[1, 2, 3].map((count) => <option key={count} value={count}>{count}</option>)}
                </select>
              </label>
              <label className="cf-card__meta" style={{ alignSelf: "end" }}>
                <input type="checkbox" checked={helper.auto_print} onChange={(event) => update(helper, { auto_print: event.target.checked })} /> Print every bill automatically
              </label>
            </div>
          ) : null}
          {helper.mode === "network" ? <p className="cf-card__meta">Network printers print English letters and numbers only (₹ prints as "Rs."). For other scripts, install the printer on the computer and choose it above.</p> : null}
          {pairings[helper.id] && !helper.paired ? <PairingBox helper={helper} pairing={pairings[helper.id]} /> : null}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            {helper.paired ? <button className="cf-btn cf-btn--secondary cf-btn--small" type="button" disabled={busy !== ""} onClick={() => act(`test-${helper.id}`, async () => axios.post(`${API_URL}/api/printer/helpers/${helper.id}/test`, {}, { withCredentials: true }), helper.online ? "Test page sent" : "Test page queued: it prints when the helper is online")}>Test print</button> : null}
            <button className="cf-btn cf-btn--secondary cf-btn--small" type="button" disabled={busy !== ""} onClick={async () => {
              if (helper.paired && !window.confirm(`Set up "${helper.name}" again? The computer using it now stops printing until the new setup file is run.`)) return;
              const result = await act(`pair-${helper.id}`, async () => apiData(await axios.post(`${API_URL}/api/printer/helpers/${helper.id}/pairing`, {}, { withCredentials: true })));
              if (result) setPairings((current) => ({ ...current, [helper.id]: result.pairing }));
            }}>{helper.paired ? "Set up on another computer" : "New setup code"}</button>
            <button className="cf-btn cf-btn--danger cf-btn--small" type="button" disabled={busy !== ""} onClick={() => window.confirm(`Remove "${helper.name}"? That computer stops printing bills.`) && act(`remove-${helper.id}`, async () => axios.delete(`${API_URL}/api/printer/helpers/${helper.id}`, { withCredentials: true }), "Printer helper removed")}>Remove</button>
          </div>
        </div>
      ))}
      {helpers && !helpers.length && !form ? <p className="cf-card__meta">No printer helpers yet.</p> : null}
      {!helpers ? <p role="status" className="cf-card__meta">Loading…</p> : null}
      {form ? (
        <form onSubmit={add} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }} data-testid="add-printer-helper">
          <label className="cf-card__meta">Name<input className="cf-input" aria-label="Helper name" maxLength={40} required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label className="cf-card__meta">Prints bills of
            <select className="cf-select" aria-label="Helper outlet" value={form.outlet_id} onChange={(event) => setForm({ ...form, outlet_id: event.target.value })}>
              <option value="">All outlets</option>
              {outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}
            </select>
          </label>
          <button className="cf-btn cf-btn--primary cf-btn--small" type="submit" disabled={busy === "add"}>{busy === "add" ? "Adding…" : "Add"}</button>
          <button className="cf-btn cf-btn--secondary cf-btn--small" type="button" onClick={() => setForm(null)}>Cancel</button>
        </form>
      ) : <button className="cf-btn cf-btn--secondary" type="button" onClick={() => setForm({ name: "Counter printer", outlet_id: outlets.length === 1 ? outlets[0].id : "" })}>Add a receipt printer</button>}
    </div>
  );
}
