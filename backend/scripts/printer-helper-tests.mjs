// Printer helpers: pairing, helper sign-in, receipts queued from bills (outlet scope), expiry and recovery of
// abandoned jobs, removal; then the real Windows helper prints one receipt to "Microsoft Print to PDF" and one page to
// a simulated network receipt printer (skipped where Windows PowerShell or that printer is not available).
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
// The helper calls this test's own server, so it must run without blocking this process.
const runHelper = (env) => promisify(execFile)("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helperScript, "-Once"], { env, timeout: 120000 });
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import app from "../src/app.js";
import prisma from "../src/database/prisma/client.js";
import { connectDatabase } from "../src/config/db.js";
import { usersService } from "../src/core/users/users.service.js";
import { printerService } from "../src/services/printer/printer.service.js";
import { buildReceiptLayout } from "../src/core/printer/receipt-layout.js";
import { stopRealtime } from "../src/services/realtime/realtime.service.js";

const suffix = randomUUID().slice(0, 8), id = `prn-${suffix}`, other = `prn2-${suffix}`, password = randomUUID();
const api = http.createServer(app);
let base, checks = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const call = async (method, route, body, headers = {}) => {
  const response = await fetch(base + route, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await response.json().catch(() => null);
  return { status: response.status, data: json?.data ?? json, message: json?.error?.message || json?.message };
};
const helperScript = path.resolve(import.meta.dirname, "../../frontend/public/printer-helper/pos-printer-helper.ps1");
const windowsHelper = process.platform === "win32" && existsSync(helperScript) && (() => {
  try { return execFileSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Printer | Where-Object Name -eq 'Microsoft Print to PDF').Name"], { encoding: "utf8" }).includes("Microsoft Print to PDF"); } catch { return false; }
})();
const temp = mkdtempSync(path.join(os.tmpdir(), "printer-helper-"));
try {
  await connectDatabase();
  for (const businessId of [id, other]) await prisma.business.create({ data: { id: businessId, tenantId: `tenant-${businessId}`, name: businessId === id ? "Printer Cafe" : "Other Cafe" } });
  const [main, second] = await Promise.all(["Main", "Second"].map((name, index) => prisma.outlet.create({ data: { businessId: id, name, code: `P${index}${suffix}` } })));
  const otherOutlet = await prisma.outlet.create({ data: { businessId: other, name: "Main", code: `PO${suffix}` } });
  const product = await prisma.product.create({ data: { businessId: id, name: "Filter Coffee", category: "Drinks", price: 40, stock: 100 } });
  const make = (businessId, role, extra = {}) => usersService.createUser({ businessId, tenantId: `tenant-${businessId}`, payload: { email: `${role}-${businessId}-${randomUUID().slice(0, 4)}@t.test`, password, role, name: role, profile_required: false, ...extra } });
  const [owner, cashier, secondCashier, otherOwner] = await Promise.all([make(id, "Owner"), make(id, "Cashier", { permissions: ["billing"], assigned_outlet_ids: [main.id] }), make(id, "Cashier", { permissions: ["billing"], assigned_outlet_ids: [second.id] }), make(other, "Owner")]);
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve)); base = `http://127.0.0.1:${api.address().port}`;
  const login = async (user) => ({ "x-cf-session-id": (await call("POST", "/api/auth/login", { email: user.email, password })).data.session_id });
  const [ownerH, cashierH, secondH, otherH] = await Promise.all([owner, cashier, secondCashier, otherOwner].map(login));

  // A bill at the main outlet.
  const bill = await call("POST", "/api/billing", { items: [{ product_id: product.id, quantity: 2 }], payment_type: "Cash", outlet_id: main.id }, cashierH);
  eq(bill.status, 201, bill.message);

  // Settings: add a helper; only screens with Settings may.
  eq((await call("POST", "/api/printer/helpers", { name: "Counter", outlet_id: main.id }, cashierH)).status, 403);
  const created = await call("POST", "/api/printer/helpers", { name: "Counter", outlet_id: main.id }, ownerH);
  eq([created.status, created.data.helper.paired, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(created.data.pairing.code)], [201, false, true]);
  const helperId = created.data.helper.id;
  eq((await call("POST", "/api/printer/receipts", { bill_id: bill.data.id }, cashierH)).status, 409, "not paired yet: the till falls back to the browser");

  // Pairing: a wrong code is refused; the right one works once.
  eq((await call("POST", "/api/printer/agent/pair", { code: "ABCD-EFGH" })).status, 400);
  const paired = await call("POST", "/api/printer/agent/pair", { code: created.data.pairing.code.toLowerCase(), computer: "SHOP-PC", printers: ["Microsoft Print to PDF", "EPSON TM-T82"], default_printer: "EPSON TM-T82", version: "test" });
  eq([paired.status, paired.data.agent_id, paired.data.config.printer_name], [201, helperId, "EPSON TM-T82"], "defaults to the computer's default printer");
  eq((await call("POST", "/api/printer/agent/pair", { code: created.data.pairing.code })).status, 400, "a code works once");
  const agent = { "x-printer-agent-id": helperId, "x-printer-agent-key": paired.data.key };
  eq((await call("POST", "/api/printer/agent/heartbeat", {}, { ...agent, "x-printer-agent-key": "wrong" })).status, 401);
  const beat = await call("POST", "/api/printer/agent/heartbeat", { printers: ["Microsoft Print to PDF", "EPSON TM-T82"], default_printer: "EPSON TM-T82" }, agent);
  eq([beat.status, beat.data.config.paper_mm], [200, 80]);
  const listed = (await call("GET", "/api/printer/helpers", null, ownerH)).data;
  eq([listed.length, listed[0].online, listed[0].computer, JSON.stringify(listed[0]).includes("key_hash")], [1, true, "SHOP-PC", false], "no key fingerprints leave the server");
  eq((await call("GET", "/api/printer/helpers", null, secondH)).data.length, 0, "outlet staff see their outlet's helpers only");
  eq((await call("PUT", `/api/printer/helpers/${helperId}`, { mode: "network", network_address: "" }, ownerH)).status, 400);
  eq((await call("PUT", `/api/printer/helpers/${helperId}`, { paper_mm: 57 }, ownerH)).status, 400);

  // Receipts: sent to the outlet's helper; staff of another outlet cannot print this bill.
  const sent = await call("POST", "/api/printer/receipts", { bill_id: bill.data.id }, cashierH);
  eq([sent.status, sent.data.helper.id], [202, helperId], sent.message);
  eq((await call("POST", "/api/printer/receipts", { bill_id: bill.data.id }, secondH)).status, 403);
  eq((await call("POST", "/api/printer/receipts", { bill_id: bill.data.id }, otherH)).status, 404, "another business cannot print it");
  const claimed = await call("POST", "/api/printer/agent/claim-next", {}, agent);
  const lines = claimed.data.payload.layout.lines;
  eq([claimed.status, claimed.data.id, lines[0].text, lines.some((line) => line.t === "row" && /Filter Coffee x2/.test(line.left)), lines.some((line) => line.t === "qr")], [200, sent.data.job_id, "Printer Cafe", true, true]);
  eq((await call("POST", "/api/printer/agent/claim-next", {}, agent)).status, 204, "nothing else to print");
  eq((await call("POST", `/api/printer/agent/jobs/${sent.data.job_id}/complete`, {}, agent)).data.status, "completed");
  eq((await call("GET", `/api/printer/${sent.data.job_id}`, null, cashierH)).data.status, "completed", "the till sees it printed");

  // Old jobs expire; a job whose helper stopped answering is queued again.
  const stale = await printerService.queuePrintJob({ businessId: id, target: helperId, payload: { layout: { paper_mm: 80, lines: [] } }, expiresInMs: -1000 });
  eq((await call("POST", "/api/printer/agent/claim-next", {}, agent)).status, 204);
  eq((await printerService.getPrintJob(stale.id, id)).status, "expired");
  const abandoned = await printerService.queuePrintJob({ businessId: id, target: helperId, payload: { layout: { paper_mm: 80, lines: [] } } });
  eq((await printerService.claimNextPrintJob({ businessId: id, agentId: helperId })).id, abandoned.id);
  const retried = await printerService.claimNextPrintJob({ businessId: id, agentId: helperId, now: new Date(Date.now() + 3 * 60 * 1000) });
  eq([retried.id, retried.attempts], [abandoned.id, 2], "picked up again after the helper went quiet");
  await printerService.completePrintJob(abandoned.id, id, helperId);

  // Another business's helper never sees these jobs.
  const otherHelper = await call("POST", "/api/printer/helpers", { name: "Theirs", outlet_id: otherOutlet.id }, otherH);
  const otherPaired = await call("POST", "/api/printer/agent/pair", { code: otherHelper.data.pairing.code });
  const otherAgent = { "x-printer-agent-id": otherPaired.data.agent_id, "x-printer-agent-key": otherPaired.data.key };
  await call("POST", "/api/printer/receipts", { bill_id: bill.data.id }, cashierH);
  eq((await call("POST", "/api/printer/agent/claim-next", {}, otherAgent)).status, 204);

  // The real helper program on Windows: one receipt to "Microsoft Print to PDF", one test page to a network printer.
  if (windowsHelper) {
    const appData = path.join(temp, "appdata"), pdf = path.join(temp, "receipt.pdf");
    const env = { ...process.env, LOCALAPPDATA: appData, TASKOORA_PRINT_TO_FILE: pdf };
    execFileSync("powershell", ["-NoProfile", "-Command", `New-Item -ItemType Directory -Force '${appData}\\TaskooraPrinter' | Out-Null; @{ server='${base}'; agent_id='${helperId}'; name='Counter'; key_protected=(ConvertTo-SecureString '${paired.data.key}' -AsPlainText -Force | ConvertFrom-SecureString) } | ConvertTo-Json | Set-Content -Encoding UTF8 '${appData}\\TaskooraPrinter\\config.json'`]);
    await call("PUT", `/api/printer/helpers/${helperId}`, { printer_name: "Microsoft Print to PDF" }, ownerH);
    const pending = (await printerService.listPrintJobs({ businessId: id, status: "queued" })).find((job) => job.target === helperId);
    await runHelper(env);
    const printedJob = await printerService.getPrintJob(pending.id, id);
    if (printedJob.status !== "completed") {
      const log = path.join(appData, "TaskooraPrinter", "helper.log");
      console.log(`Helper log:\n${existsSync(log) ? readFileSync(log, "utf8") : "(no log)"}\nJob: ${JSON.stringify(printedJob).slice(0, 400)}`);
    }
    eq(printedJob.status, "completed", "the helper printed the receipt");
    assert.ok(existsSync(pdf) && statSync(pdf).size > 1000, "a PDF page was produced"); checks++;

    const received = [];
    const printer = net.createServer((socket) => socket.on("data", (chunk) => received.push(chunk)));
    await new Promise((resolve) => printer.listen(0, "127.0.0.1", resolve));
    await call("PUT", `/api/printer/helpers/${helperId}`, { mode: "network", network_address: `127.0.0.1:${printer.address().port}`, paper_mm: 58 }, ownerH);
    const test = await call("POST", `/api/printer/helpers/${helperId}/test`, {}, ownerH);
    await runHelper(env);
    await new Promise((resolve) => setTimeout(resolve, 300));
    printer.close();
    const bytes = Buffer.concat(received);
    eq((await printerService.getPrintJob(test.data.job_id, id)).status, "completed");
    eq([bytes.includes(Buffer.from("Printer helper connected")), bytes.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00])), bytes.includes(Buffer.from("Rs.1,234.50"))], [true, true, true], "ESC/POS text, rupees as Rs. and a paper cut");

    // No internet: the till on the same computer hands the receipt to the helper directly. The helper keeps its
    // printer settings from the last connection and only accepts the POS site's own pages.
    await call("PUT", `/api/printer/helpers/${helperId}`, { mode: "windows", printer_name: "Microsoft Print to PDF", paper_mm: 80, copies: 1 }, ownerH);
    await runHelper(env);
    const saved = JSON.parse(readFileSync(path.join(appData, "TaskooraPrinter", "settings.json"), "utf8").replace(/^﻿/, ""));
    const origin = saved.local_origins?.[0];
    eq([saved.mode, saved.printer_name, Boolean(origin)], ["windows", "Microsoft Print to PDF", true], "settings kept on the computer for offline use");
    const configPath = path.join(appData, "TaskooraPrinter", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8").replace(/^﻿/, ""));
    writeFileSync(configPath, JSON.stringify({ ...config, server: "http://127.0.0.1:9" }));
    const offlinePdf = path.join(temp, "offline.pdf"), localPort = 17000 + Math.floor(Math.random() * 900);
    const helperProcess = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helperScript], { env: { ...env, TASKOORA_PRINT_TO_FILE: offlinePdf, TASKOORA_LOCAL_PORT: String(localPort) }, stdio: "ignore" });
    try {
      const local = `http://127.0.0.1:${localPort}`;
      let status = null;
      for (let attempt = 0; attempt < 60 && !status; attempt++) {
        status = await fetch(`${local}/status`, { headers: { origin } }).then((response) => response.json()).catch(() => null);
        if (!status) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      eq([status?.agent_id, status?.server_connected, status?.printer_name], [helperId, false, "Microsoft Print to PDF"], "the helper answers the till without internet");
      eq((await fetch(`${local}/status`)).status, 403, "requests without the POS origin are refused");
      eq((await fetch(`${local}/print`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" })).status, 403, "other web pages cannot print");
      const preflight = await fetch(`${local}/print`, { method: "OPTIONS", headers: { origin, "access-control-request-private-network": "true" } });
      eq([preflight.status, preflight.headers.get("access-control-allow-origin"), preflight.headers.get("access-control-allow-private-network")], [204, origin, "true"], "browser preflight allowed for the POS only");
      const layout = buildReceiptLayout({ bill: { id: "OFF-1", items: [{ name: "Masala Dosa", quantity: 1, price: 90 }], subtotal: 90, total: 90, payment_type: "Cash" }, profile: { shopName: "Printer Cafe" } });
      const printed = await fetch(`${local}/print`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ layout, title: "Receipt OFF-1" }) });
      eq([printed.status, (await printed.json()).status], [200, "completed"], "an offline bill printed straight away");
      assert.ok(existsSync(offlinePdf) && statSync(offlinePdf).size > 1000, "the offline receipt reached the printer"); checks++;
    } finally { helperProcess.kill(); }
  } else console.log("Windows helper run skipped (needs Windows PowerShell and Microsoft Print to PDF).");

  // Removing a helper signs it out.
  eq((await call("DELETE", `/api/printer/helpers/${helperId}`, null, ownerH)).status, 200);
  eq((await call("POST", "/api/printer/agent/heartbeat", {}, agent)).status, 401);
  console.log(`Printer helpers passed (${checks} checks): pairing, sign-in, outlet scope, receipts from bills, expiry, recovery, isolation${windowsHelper ? ", real Windows printing (PDF), network ESC/POS and printing without internet" : ""}.`);
} finally {
  if (api.listening) await new Promise((resolve) => api.close(resolve));
  rmSync(temp, { recursive: true, force: true });
  for (const businessId of [id, other]) {
    const users = await prisma.user.findMany({ where: { businessId }, select: { id: true } });
    await prisma.authSession.deleteMany({ where: { userId: { in: users.map((user) => user.id) } } }).catch(() => {});
    const helperIds = (await prisma.stateDocument.findMany({ where: { key: { startsWith: `printer-agent:${businessId}:` } } })).map((row) => row.data?.agent_id).filter(Boolean);
    await prisma.stateDocument.deleteMany({ where: { OR: [{ key: { contains: businessId } }, { key: { in: helperIds.map((helper) => `printer-agent-index:${helper}`) } }, { data: { path: ["business_id"], equals: businessId } }] } }).catch(() => {});
    await prisma.business.deleteMany({ where: { id: businessId } }).catch(() => {});
  }
  await stopRealtime(); await prisma.$disconnect();
}
process.exit(0);
