import React, { useState } from "react";
import { useNavigate } from "react-router-dom";

// First-run guide on the dashboard. Each step is done when the business really has that data
// (counts come from /api/dashboard/stats -> setup), so it disappears on its own once set up.
const STEPS = [
  { key: "products", title: "Add your menu", detail: "Dishes with prices, food type and tax.", path: "/products", done: (s) => s.products > 0 },
  { key: "tables", title: "Set up your tables", detail: "Tables and their QR codes for ordering at the table.", path: "/qr-management", done: (s) => s.tables > 0 },
  { key: "staff", title: "Invite your team", detail: "Give cashiers, waiters and the kitchen their own sign-in.", path: "/staff", done: (s) => s.staff > 1 },
  { key: "bills", title: "Make your first bill", detail: "Open Billing, tap a dish and generate the bill.", path: "/billing", done: (s) => s.bills > 0 },
];

const storageKey = (businessId) => `cashflow-setup-dismissed:${businessId || "default"}`;

export function SetupChecklist({ setup, businessId, canSetUp }) {
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(() => {
    try { return window.localStorage.getItem(storageKey(businessId)) === "1"; } catch { return false; }
  });
  if (!setup || !canSetUp || dismissed) return null;
  const steps = STEPS.map((step) => ({ ...step, complete: step.done(setup) }));
  const doneCount = steps.filter((step) => step.complete).length;
  if (doneCount === steps.length) return null;
  const dismiss = () => {
    try { window.localStorage.setItem(storageKey(businessId), "1"); } catch { /* private mode: hide for this visit only */ }
    setDismissed(true);
  };
  return (
    <section className="tk-setup" aria-label="Get set up">
      <div className="tk-setup__head">
        <div>
          <h2>Get set up</h2>
          <p>{doneCount} of {steps.length} done. Finish these and you are ready for your first service.</p>
        </div>
        <button type="button" className="tk-setup__hide" onClick={dismiss}>Hide</button>
      </div>
      <div className="tk-setup__bar" aria-hidden="true"><span style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
      <ol className="tk-setup__steps">
        {steps.map((step, index) => (
          <li key={step.key} className={step.complete ? "is-done" : ""}>
            <span className="tk-setup__mark" aria-hidden="true">{step.complete ? "✓" : index + 1}</span>
            <div>
              <strong>{step.title}</strong>
              <small>{step.complete ? "Done" : step.detail}</small>
            </div>
            {!step.complete ? <button type="button" className="cf-btn cf-btn--secondary cf-btn--small" onClick={() => navigate(step.path)}>Start</button> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
