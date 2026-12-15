import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { SetupChecklist } from "./SetupChecklist";

const mockNavigate = jest.fn();
jest.mock("react-router-dom", () => ({ useNavigate: () => mockNavigate }));

let element, root;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); mockNavigate.mockReset(); element = document.createElement("div"); root = createRoot(element); });
afterEach(async () => { await act(async () => root.unmount()); });

test("a new business sees only the steps it has not done, from real counts", async () => {
  await act(async () => root.render(<SetupChecklist canSetUp businessId="b1" setup={{ products: 12, tables: 0, staff: 1, bills: 0 }} />));
  expect(element.textContent).toContain("1 of 4 done");
  const starts = [...element.querySelectorAll("button")].filter((button) => button.textContent === "Start");
  expect(starts).toHaveLength(3);
  await act(async () => starts[0].click());
  expect(mockNavigate).toHaveBeenCalledWith("/qr-management");
});

test("it hides when everything is set up, for staff without setup rights, and after Hide", async () => {
  await act(async () => root.render(<SetupChecklist canSetUp businessId="b1" setup={{ products: 1, tables: 1, staff: 2, bills: 1 }} />));
  expect(element.textContent).toBe("");
  await act(async () => root.render(<SetupChecklist canSetUp={false} businessId="b1" setup={{ products: 0, tables: 0, staff: 1, bills: 0 }} />));
  expect(element.textContent).toBe("");
  await act(async () => root.render(<SetupChecklist canSetUp businessId="b2" setup={{ products: 0, tables: 0, staff: 1, bills: 0 }} />));
  await act(async () => [...element.querySelectorAll("button")].find((button) => button.textContent === "Hide").click());
  expect(element.textContent).toBe("");
  expect(localStorage.getItem("cashflow-setup-dismissed:b2")).toBe("1");
});
