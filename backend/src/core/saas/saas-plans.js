// Core modules are in every plan and cannot be switched off. Feature keys are enforced and switchable
// (shared/constants/feature.constants.js). AdminCore reads this catalog from GET /api/admincore/plans.
export const CORE_MODULES = Object.freeze(["billing", "products", "reports", "staff"]);

export const SAAS_PLANS = {
  starter: {
    key: "starter",
    name: "Starter",
    monthly_price: 999,
    limits: { outlets: 1, staff: 5, products: 250, qr_tables: 15, monthly_orders: 1000 },
    core_modules: CORE_MODULES,
    features: ["table-management"],
  },
  growth: {
    key: "growth",
    name: "Growth",
    monthly_price: 2499,
    limits: { outlets: 3, staff: 25, products: 2000, qr_tables: 100, monthly_orders: 10000 },
    core_modules: CORE_MODULES,
    features: ["table-management", "kot", "qr-studio", "inventory"],
  },
  enterprise: {
    key: "enterprise",
    name: "Enterprise",
    monthly_price: null,
    limits: { outlets: null, staff: null, products: null, qr_tables: null, monthly_orders: null },
    core_modules: CORE_MODULES,
    features: [
      "table-management",
      "kot",
      "qr-studio",
      "inventory",
      "barcode",
      "batch-tracking",
      "outlet-inventory-allocation",
      "outlet-purchase-orders",
      "delivery-route-plan",
    ],
  },
};

// AdminCore plan names -> POS plans. Free keeps Starter features; AdminCore differentiates it with limits.
export const ADMINCORE_PLAN_MAP = Object.freeze({ free: "starter", starter: "starter", pro: "growth", business: "enterprise", enterprise: "enterprise" });

export const DEFAULT_SAAS_PLAN = "starter";
export const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["trialing", "active", "past_due"]);
export const SUBSCRIPTION_STATUSES = new Set(["trialing", "active", "past_due", "suspended", "expired", "cancelled"]);

// What a tenant may do in each lifecycle state. Data is never deleted or hidden from its owner:
//  full      - normal operation (trialing, active, past_due grace)
//  read_only - expired/cancelled: history stays viewable/exportable, new activity is refused
//  blocked   - suspended by Taskoora: no access until reactivated
export const accessModeForStatus = (status) => {
  if (status === "suspended") return "blocked";
  if (status === "expired" || status === "cancelled") return "read_only";
  return "full";
};

export const normalizeSubscriptionStatus = (status) => {
  const value = String(status ?? "").trim().toLowerCase();
  return value === "trial" ? "trialing" : value;
};

export const getPlan = (planKey) => {
  const key = String(planKey || "").trim().toLowerCase();
  return SAAS_PLANS[key] || SAAS_PLANS[ADMINCORE_PLAN_MAP[key]] || SAAS_PLANS[DEFAULT_SAAS_PLAN];
};

