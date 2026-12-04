import React, { act } from "react";
import { createRoot } from "react-dom/client";
import axios from "axios";
import { ReceiptPrintActions, choosePrintTarget, helperForBill, resetPrinterHelpersCache } from "./ReceiptPrintActions";
import { localHelperStatus, printLocally } from "../../printer/localHelper";
import { setOfflineScope, saveOfflineData } from "../../../lib/offlineCache";
import { printReceipt } from "./printReceipt";
import { buildSetupFile } from "../../printer/PrinterHelpers";

jest.mock("axios");
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("./printReceipt", () => ({ ...jest.requireActual("./printReceipt"), printReceipt: jest.fn(() => Promise.resolve()) }));
jest.mock("../../printer/localHelper", () => ({ localHelperStatus: jest.fn(), printLocally: jest.fn(), resetLocalHelperCache: jest.fn() }));

let element, root;
beforeEach(() => {
  jest.useRealTimers();
  global.IS_REACT_ACT_ENVIRONMENT = true;
  resetPrinterHelpersCache();
  axios.get.mockReset(); axios.post.mockReset(); printReceipt.mockReset(); printReceipt.mockResolvedValue(undefined); localHelperStatus.mockReset(); localHelperStatus.mockResolvedValue(null); printLocally.mockReset();
  element = document.createElement("div"); document.body.appendChild(element); root = createRoot(element);
});
afterEach(async () => { await act(async () => root.unmount()); element.remove(); });

const bill = { id: "bill-1", outlet_id: "out-1", total: 100, items: [] };
const counter = { id: "pa_1", name: "Counter", outlet_id: "out-1", online: true, auto_print: false, printer_name: "EPSON TM-T82" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the outlet's own online helper is chosen before an all-outlets helper; offline helpers never", () => {
  const all = { ...counter, id: "pa_all", outlet_id: null };
  expect(helperForBill([all, counter], bill).id).toBe("pa_1");
  expect(helperForBill([all, { ...counter, online: false }], bill).id).toBe("pa_all");
  expect(helperForBill([{ ...counter, outlet_id: "out-2" }], bill)).toBeNull();
  expect(helperForBill([{ ...counter, online: false }], bill)).toBeNull();
});

test("without a helper the receipt opens the browser print window", async () => {
  axios.get.mockResolvedValue({ data: [] });
  await act(async () => { root.render(<ReceiptPrintActions bill={bill} settings={{}} />); await flush(); });
  expect(element.querySelector('[data-testid="print-receipt-browser"]')).toBeNull();
  await act(async () => element.querySelector('[data-testid="print-receipt"]').click());
  expect(printReceipt).toHaveBeenCalledWith({ bill, settings: {} });
  expect(axios.post).not.toHaveBeenCalled();
});

test("with an online helper the receipt goes to the printer and reports when it printed", async () => {
  axios.get.mockImplementation(async (url) => (url.endsWith("/api/printer/helpers")
    ? { data: { success: true, data: [counter] } }
    : { data: { success: true, data: { id: "job-1", status: "completed" } } }));
  axios.post.mockResolvedValue({ data: { success: true, data: { job_id: "job-1", helper: { id: "pa_1", name: "Counter" } } } });
  await act(async () => { root.render(<ReceiptPrintActions bill={bill} settings={{}} />); await flush(); });
  expect(element.textContent).toContain("Printer: Counter (EPSON TM-T82)");
  await act(async () => element.querySelector('[data-testid="print-receipt"]').click());
  expect(axios.post).toHaveBeenCalledWith(expect.stringContaining("/api/printer/receipts"), { bill_id: "bill-1", auto: false }, expect.anything());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1700)); });
  expect(element.querySelector('[data-testid="receipt-print-status"]').textContent).toContain("Printed on Counter");
  expect(printReceipt).not.toHaveBeenCalled();
  await act(async () => element.querySelector('[data-testid="print-receipt-browser"]').click());
  expect(printReceipt).toHaveBeenCalledTimes(1);
});

test("a till set to print every bill sends it once by itself; a failed job is shown", async () => {
  axios.get.mockImplementation(async (url) => (url.endsWith("/api/printer/helpers")
    ? { data: [{ ...counter, auto_print: true }] }
    : { data: { id: "job-2", status: "failed", error: "Printer is out of paper" } }));
  axios.post.mockResolvedValue({ data: { job_id: "job-2", helper: { name: "Counter" } } });
  await act(async () => { root.render(<ReceiptPrintActions bill={bill} settings={{}} autoPrint />); await flush(); });
  await act(async () => { root.render(<ReceiptPrintActions bill={bill} settings={{}} autoPrint />); await flush(); });
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[0][1]).toEqual({ bill_id: "bill-1", auto: true });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1700)); });
  expect(element.querySelector('[data-testid="receipt-print-status"]').textContent).toContain("Printer is out of paper");
});

test("the setup file downloads the helper and pairs it with the code", () => {
  const file = buildSetupFile({ code: "ABCD2345", server: "https://api.example.com", scriptUrl: "https://pos.example.com/printer-helper/pos-printer-helper.ps1" });
  expect(file).toContain("Invoke-WebRequest -UseBasicParsing -Uri 'https://pos.example.com/printer-helper/pos-printer-helper.ps1'");
  expect(file).toContain('-Install -Server "https://api.example.com" -Code "ABCD2345"');
  expect(file.split("\r\n").length).toBeGreaterThan(5);
});

const localStatus = { agent_id: "pa_1", name: "Counter", printer_name: "EPSON TM-T82", auto_print: true, paper_mm: 58 };

test("the local helper is used only for this business's own helpers and the bill's outlet", () => {
  const offlineBill = { ...bill, offline: true };
  expect(choosePrintTarget({ helpers: [counter], reachable: true, local: localStatus, bill: offlineBill })).toMatchObject({ local: true, helper: { id: "pa_1", auto_print: true, paper_mm: 58 } });
  expect(choosePrintTarget({ helpers: [], reachable: false, local: localStatus, bill: offlineBill })).toBeNull();
  expect(choosePrintTarget({ helpers: [{ ...counter, outlet_id: "out-2" }], reachable: false, local: localStatus, bill: offlineBill })).toBeNull();
  expect(choosePrintTarget({ helpers: [counter], reachable: true, local: localStatus, bill })).toMatchObject({ local: false, fallback: { id: "pa_1" } });
  expect(choosePrintTarget({ helpers: [counter], reachable: true, local: null, bill: offlineBill })).toBeNull();
});

test("an offline bill prints by itself on this computer's helper, with no server call", async () => {
  setOfflineScope({ id: "u1", business_id: "b1" });
  saveOfflineData("printer-helpers", [counter]);
  const networkDown = Object.assign(new Error("Network Error"), { response: undefined });
  axios.get.mockRejectedValue(networkDown);
  localHelperStatus.mockResolvedValue(localStatus);
  printLocally.mockResolvedValue({ status: "completed" });
  const offlineBill = { id: "OFFLINE-AB12CD34", offline: true, outlet_id: "out-1", items: [{ name: "Masala Chai", quantity: 2, price: 40 }], subtotal: 80, total: 80, payment: "Cash" };
  await act(async () => { root.render(<ReceiptPrintActions bill={offlineBill} settings={{ shopName: "Bheemas Cafe" }} autoPrint />); await flush(); });
  await act(async () => { await flush(); });
  expect(axios.post).not.toHaveBeenCalled();
  expect(printLocally).toHaveBeenCalledTimes(1);
  const { layout, title } = printLocally.mock.calls[0][0];
  const text = layout.lines.map((line) => line.text || `${line.left} ${line.right}`).join(" | ");
  expect([layout.paper_mm, title]).toEqual([58, "Receipt OFFLINE-AB12CD34"]);
  expect(text).toContain("PROVISIONAL RECEIPT");
  expect(text).toContain("Masala Chai x2");
  expect(element.querySelector('[data-testid="receipt-print-status"]').textContent).toContain("Printed on Counter");
  expect(element.textContent).toContain("on this computer");
  setOfflineScope(null);
});

test("when the server cannot be reached mid-print, this computer's helper prints it", async () => {
  axios.get.mockResolvedValue({ data: [counter] });
  localHelperStatus.mockResolvedValue({ ...localStatus, auto_print: false });
  axios.post.mockRejectedValue(Object.assign(new Error("Network Error"), { response: undefined }));
  printLocally.mockRejectedValue(new Error("Printer is out of paper"));
  await act(async () => { root.render(<ReceiptPrintActions bill={bill} settings={{}} />); await flush(); });
  await act(async () => { element.querySelector('[data-testid="print-receipt"]').click(); await flush(); });
  expect(printLocally).toHaveBeenCalledTimes(1);
  expect(element.querySelector('[data-testid="receipt-print-status"]').textContent).toContain("Printer is out of paper");
});
