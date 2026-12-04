import React, { act } from "react";
import { createRoot } from "react-dom/client";
import axios from "axios";
import { ReceiptPrintActions, helperForBill, resetPrinterHelpersCache } from "./ReceiptPrintActions";
import { printReceipt } from "./printReceipt";
import { buildSetupFile } from "../../printer/PrinterHelpers";

jest.mock("axios");
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("./printReceipt", () => ({ printReceipt: jest.fn(() => Promise.resolve()) }));

let element, root;
beforeEach(() => {
  jest.useRealTimers();
  global.IS_REACT_ACT_ENVIRONMENT = true;
  resetPrinterHelpersCache();
  axios.get.mockReset(); axios.post.mockReset(); printReceipt.mockReset(); printReceipt.mockResolvedValue(undefined);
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
