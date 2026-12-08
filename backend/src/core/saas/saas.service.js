import env from "../../config/env.js";
import prisma from "../../database/prisma/client.js";
import {
  ensureBusiness,
  ensureRole,
  serializeBill,
  serializeBusiness,
  serializeInventoryItem,
  serializeOrder,
  serializeOutlet,
  serializeProduct,
  serializeUser,
  syncUserOutlets,
} from "../../database/prisma/helpers.js";
import { createHttpError, createNotFoundError } from "../../shared/utils/http-error.js";
import { featureToggleService } from "../../services/featureToggleService.js";
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  accessModeForStatus,
  DEFAULT_SAAS_PLAN,
  getPlan,
  normalizeSubscriptionStatus,
  SAAS_PLANS,
  SUBSCRIPTION_STATUSES,
} from "./saas-plans.js";
import { saasStore } from "./saas-store.js";
import { publishChange } from "../../services/realtime/realtime.service.js";
import { validateFulfillmentPolicy } from "../billing/fulfillment-policy.js";
import { hashPassword, isPasswordHash } from "../auth/passwords.js";

const normalizeId = (value, fallback) => String(value || fallback).trim();

const ACCESS_CACHE_TTL_MS = 15_000;
const accessCache = new Map();

const requireValidStatus = (value) => {
  if (value === undefined || value === null || value === "") return undefined;
  const status = normalizeSubscriptionStatus(value);
  if (!SUBSCRIPTION_STATUSES.has(status)) {
    throw createHttpError({
      statusCode: 400,
      code: "INVALID_SUBSCRIPTION_STATUS",
      message: `subscription_status must be one of: ${[...SUBSCRIPTION_STATUSES].join(", ")}`,
    });
  }
  return status;
};

const limitStatus = (used, limit) => ({
  used,
  limit,
  remaining: limit === null ? null : Math.max(Number(limit || 0) - Number(used || 0), 0),
  exceeded: limit !== null && Number(used || 0) > Number(limit || 0),
});

const buildDefaultConfig = (business) => {
  const plan = getPlan(DEFAULT_SAAS_PLAN);
  return {
    admincore_client_id: null,
    business_id: business.id,
    tenant_id: business.tenantId,
    plan: plan.key,
    subscription_status: "trialing",
    billing_status: "trialing",
    billing_customer_id: null,
    current_period_end: null,
    custom_domain: null,
    public_qr_domain: null,
    limits: plan.limits,
    enabled_features: plan.features,
    onboarded_at: business.createdAt ? business.createdAt.toISOString() : new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
};

class SaasService {
  async getBusinessOrThrow(businessId) {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      include: {
        users: {
          include: {
            business: true,
            role: true,
            permissions: { include: { permission: true } },
            outletAssignments: true,
          },
        },
        outlets: { include: { business: true } },
      },
    });
    if (!business) throw createNotFoundError("Business", { businessId });
    return business;
  }

  /**
   * Lifecycle gate used by the auth guards and public QR ordering.
   * Short-lived cache: a suspension reaches every request within ACCESS_CACHE_TTL_MS.
   */
  async getAccessMode(businessId) {
    if (!businessId) return { status: null, mode: "full" };
    const cached = accessCache.get(businessId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const config = await saasStore.getBusinessConfig(businessId);
    const status = normalizeSubscriptionStatus(config?.subscription_status) || "trialing";
    const value = { status, mode: accessModeForStatus(status) };
    accessCache.set(businessId, { value, expiresAt: Date.now() + ACCESS_CACHE_TTL_MS });
    return value;
  }

  /** Features the business's plan (or an AdminCore override) entitles it to. */
  async getPlanFeatures(businessId) {
    const config = await saasStore.getBusinessConfig(businessId);
    const plan = getPlan(config?.plan);
    return new Set(config?.enabled_features || plan.features);
  }

  invalidateAccess(businessId) {
    accessCache.delete(businessId);
  }

  async getConfigForBusiness(business) {
    return {
      ...buildDefaultConfig(business),
      ...((await saasStore.getBusinessConfig(business.id)) || {}),
      business_id: business.id,
      tenant_id: business.tenantId,
    };
  }

  async listPlans() {
    return Object.values(SAAS_PLANS);
  }

  async getTenantOverview({ businessId }) {
    const business = await this.getBusinessOrThrow(normalizeId(businessId, env.defaultBusinessId));
    const [config, usage] = await Promise.all([this.getConfigForBusiness(business), this.getUsage({ businessId: business.id })]);
    const plan = getPlan(config.plan);

    return {
      business: serializeBusiness(business),
      admincore_role: "super_admin_source_of_truth",
      pos_role: "tenant_business_app",
      plan: { ...plan, limits: config.limits || plan.limits },
      subscription: {
        status: config.subscription_status,
        billing_status: config.billing_status,
        billing_customer_id: config.billing_customer_id,
        current_period_end: config.current_period_end,
        active: ACTIVE_SUBSCRIPTION_STATUSES.has(config.subscription_status),
        access_mode: accessModeForStatus(config.subscription_status),
      },
      domains: {
        custom_domain: config.custom_domain,
        public_qr_domain: config.public_qr_domain,
      },
      usage,
      enabled_features: config.enabled_features || plan.features,
      fulfillment_modes: config.fulfillment_modes,
      limits_enforced: true,
      onboarding: {
        admincore_client_id: config.admincore_client_id,
        onboarded_at: config.onboarded_at,
        updated_at: config.updated_at,
      },
    };
  }

  async upsertTenantFromAdminCore(payload = {}) {
    const businessId = normalizeId(payload.business_id || payload.businessId, "");
    const tenantId = normalizeId(payload.tenant_id || payload.tenantId, "");
    if (!businessId || !tenantId) {
      throw createHttpError({ statusCode: 400, code: "PROVISIONING_CONTEXT_REQUIRED", message: "business_id and tenant_id are required" });
    }
    if (payload.owner_password && !isPasswordHash(payload.owner_password) && String(payload.owner_password).length < 8) {
      throw createHttpError({ statusCode: 400, message: "Owner password must be at least 8 characters" });
    }
    const plan = getPlan(payload.plan);
    const requestedStatus = requireValidStatus(payload.subscription_status);
    const business = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`provision:${tenantId}`}))`;
      const existing = await tx.business.findFirst({ where: { OR: [{ id: businessId }, { tenantId }] } });
      if (existing && (existing.id !== businessId || existing.tenantId !== tenantId)) {
        throw createHttpError({ statusCode: 409, code: "BUSINESS_TENANT_CONFLICT", message: "Business ID and tenant ID map to different businesses" });
      }
      return existing || tx.business.create({ data: { id: businessId, tenantId, name: payload.name || payload.business_name || "POS Business" } });
    });
    const updatedBusiness = await prisma.business.update({
      where: { id: business.id },
      data: { name: payload.name || payload.business_name || business.name },
    });
    const storedConfig = await saasStore.getBusinessConfig(updatedBusiness.id);
    const current = await this.getConfigForBusiness(updatedBusiness);
    const nextConfig = await saasStore.saveBusinessConfig(updatedBusiness.id, {
      ...current,
      admincore_client_id: payload.admincore_client_id || payload.client_id || current.admincore_client_id,
      plan: plan.key,
      subscription_status: requestedStatus || current.subscription_status || "trialing",
      billing_status: requireValidStatus(payload.billing_status) || requestedStatus || current.billing_status || "trialing",
      billing_customer_id: payload.billing_customer_id || current.billing_customer_id,
      current_period_end: payload.current_period_end || current.current_period_end,
      custom_domain: payload.custom_domain ?? current.custom_domain,
      public_qr_domain: payload.public_qr_domain ?? current.public_qr_domain,
      limits: { ...plan.limits, ...(payload.limits || {}) },
      enabled_features: payload.enabled_features || payload.features || plan.features,
      ...(payload.fulfillment_modes !== undefined ? { fulfillment_modes: validateFulfillmentPolicy(payload.fulfillment_modes) } : {}),
      onboarded_at: current.onboarded_at || new Date().toISOString(),
    });
    this.invalidateAccess(updatedBusiness.id);
    // A new business starts with its plan; re-provisioning keeps the switches the owner or operator set.
    if (storedConfig) await featureToggleService.reconcileEntitlement(updatedBusiness.id, storedConfig.enabled_features || getPlan(storedConfig.plan).features, nextConfig.enabled_features);
    else await featureToggleService.setFeaturesForBusiness(updatedBusiness.id, nextConfig.enabled_features);
    if (payload.owner_email && payload.owner_password) {
      await this.ensureOwnerUser({
        businessId: updatedBusiness.id,
        name: payload.owner_name || "Business Owner",
        email: payload.owner_email,
        password: payload.owner_password,
      });
    }
    return this.getTenantOverview({ businessId: updatedBusiness.id });
  }

  async ensureOwnerUser({ businessId, name, email, password }) {
    const role = await ensureRole("Owner");
    if (!isPasswordHash(password) && String(password || "").length < 8) {
      throw createHttpError({ statusCode: 400, message: "Owner password must be at least 8 characters" });
    }
    const passwordHash = isPasswordHash(password) ? password : hashPassword(password);
    const user = await prisma.user.upsert({
      where: { businessId_email: { businessId, email } },
      update: {},
      create: { businessId, roleId: role.id, name, email, passwordHash, active: true, profileRequired: false },
    });
    const outlet = await prisma.outlet.findFirst({ where: { businessId } });
    if (outlet) await syncUserOutlets(user.id, [outlet.id]);
    return user;
  }

  async updateSubscription({ businessId, payload = {} }) {
    const business = await this.getBusinessOrThrow(normalizeId(businessId, env.defaultBusinessId));
    const current = await this.getConfigForBusiness(business);
    const plan = getPlan(payload.plan || current.plan);
    const requestedStatus = requireValidStatus(payload.subscription_status);
    // Moving to another plan (e.g. after it was paid for) brings that plan's features unless others are given.
    const planChanged = Boolean(payload.plan) && plan.key !== current.plan;
    const enabledFeatures = payload.enabled_features || payload.features || (planChanged ? plan.features : current.enabled_features) || plan.features;
    await saasStore.saveBusinessConfig(business.id, {
      ...current,
      plan: plan.key,
      subscription_status: requestedStatus || current.subscription_status,
      billing_status: requireValidStatus(payload.billing_status) || requestedStatus || current.billing_status,
      billing_customer_id: payload.billing_customer_id ?? current.billing_customer_id,
      current_period_end: payload.current_period_end ?? current.current_period_end,
      limits: payload.limits ? { ...plan.limits, ...payload.limits } : plan.limits,
      enabled_features: enabledFeatures,
      ...(payload.fulfillment_modes !== undefined ? { fulfillment_modes: validateFulfillmentPolicy(payload.fulfillment_modes) } : {}),
    });
    this.invalidateAccess(business.id);
    // Only the change in entitlement moves switches: removed keys go off, newly allowed keys come on, the rest stay.
    await featureToggleService.reconcileEntitlement(business.id, current.enabled_features || getPlan(current.plan).features, enabledFeatures);
    if (payload.fulfillment_modes !== undefined) await publishChange({ businessId: business.id, resource: "billing_modes" });
    return this.getTenantOverview({ businessId: business.id });
  }

  async updateDomains({ businessId, payload = {} }) {
    const business = await this.getBusinessOrThrow(normalizeId(businessId, env.defaultBusinessId));
    const current = await this.getConfigForBusiness(business);
    await saasStore.saveBusinessConfig(business.id, {
      ...current,
      custom_domain: payload.custom_domain ?? current.custom_domain,
      public_qr_domain: payload.public_qr_domain ?? current.public_qr_domain,
    });
    return this.getTenantOverview({ businessId: business.id });
  }

  async getUsage({ businessId }) {
    const targetBusinessId = normalizeId(businessId, env.defaultBusinessId);
    const startOfMonth = new Date();
    startOfMonth.setUTCDate(1);
    startOfMonth.setUTCHours(0, 0, 0, 0);
    const [business, outlets, staff, products, qrTables, monthlyOrders, bills, inventoryItems] = await Promise.all([
      prisma.business.findUnique({ where: { id: targetBusinessId } }),
      // Only open outlets use a plan slot; a closed outlet keeps its history but frees the slot.
      prisma.outlet.count({ where: { businessId: targetBusinessId, status: "active" } }),
      prisma.user.count({ where: { businessId: targetBusinessId, active: true } }),
      prisma.product.count({ where: { businessId: targetBusinessId, active: true } }),
      prisma.tableQrCode.count({ where: { businessId: targetBusinessId, active: true } }),
      prisma.order.count({ where: { businessId: targetBusinessId, createdAt: { gte: startOfMonth } } }),
      prisma.bill.count({ where: { businessId: targetBusinessId } }),
      prisma.inventoryItem.count({ where: { businessId: targetBusinessId } }),
    ]);
    if (!business) throw createNotFoundError("Business", { businessId: targetBusinessId });
    const config = await this.getConfigForBusiness(business);
    const limits = config.limits || getPlan(config.plan).limits;
    return {
      business_id: targetBusinessId,
      period: { month_start: startOfMonth.toISOString() },
      limits: {
        outlets: limitStatus(outlets, limits.outlets),
        staff: limitStatus(staff, limits.staff),
        products: limitStatus(products, limits.products),
        qr_tables: limitStatus(qrTables, limits.qr_tables),
        monthly_orders: limitStatus(monthlyOrders, limits.monthly_orders),
      },
      raw_counts: { outlets, staff, products, qr_tables: qrTables, monthly_orders: monthlyOrders, bills, inventory_items: inventoryItems },
    };
  }

  async assertWithinLimit({ businessId, resource, increment = 1 }) {
    const usage = await this.getUsage({ businessId });
    const limit = usage.limits[resource];
    if (limit?.limit !== null && limit?.used + increment > limit.limit) {
      throw createHttpError({
        statusCode: 402,
        code: "PLAN_LIMIT_EXCEEDED",
        message: `Plan limit exceeded for ${resource}`,
        details: { business_id: businessId, resource, used: limit.used, limit: limit.limit },
      });
    }
  }

  /**
   * Writes the business's data as one JSON object (same shape as before) to write(chunk). Orders and bills are read
   * 1,000 at a time, so the export works for any history length without holding it all in memory.
   */
  async streamTenantExport({ businessId, write }) {
    const targetBusinessId = normalizeId(businessId, env.defaultBusinessId);
    const business = await this.getBusinessOrThrow(targetBusinessId);
    const [config, products, inventoryItems, tables] = await Promise.all([
      this.getConfigForBusiness(business),
      prisma.product.findMany({ where: { businessId: targetBusinessId }, include: { business: true, variations: true, addons: true } }),
      prisma.inventoryItem.findMany({ where: { businessId: targetBusinessId }, include: { business: true } }),
      prisma.diningTable.findMany({ where: { businessId: targetBusinessId } }),
    ]);
    const field = (name, value, first = false) => write(`${first ? "" : ","}${JSON.stringify(name)}:${JSON.stringify(value)}`);
    await write("{");
    await field("exported_at", new Date().toISOString(), true);
    await field("business", serializeBusiness(business));
    await field("saas", config);
    await field("users", business.users.map(serializeUser));
    await field("outlets", business.outlets.map(serializeOutlet));
    await field("products", products.map(serializeProduct));
    for (const [name, delegate, serialize] of [["orders", prisma.order, serializeOrder], ["bills", prisma.bill, serializeBill]]) {
      await write(`,${JSON.stringify(name)}:[`);
      let cursor = null, first = true;
      for (;;) {
        const rows = await delegate.findMany({ where: { businessId: targetBusinessId }, include: { business: true, items: true }, orderBy: { id: "asc" }, take: 1000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
        for (const row of rows) { await write(`${first ? "" : ","}${JSON.stringify(serialize(row))}`); first = false; }
        if (rows.length < 1000) break;
        cursor = rows.at(-1).id;
      }
      await write("]");
    }
    await field("inventory", inventoryItems.map(serializeInventoryItem));
    await field("tables", tables);
    await write("}");
  }

  /** The whole export as an object (tests and small businesses). */
  async exportTenant({ businessId }) {
    let text = "";
    await this.streamTenantExport({ businessId, write: (chunk) => { text += chunk; } });
    return JSON.parse(text);
  }
}

export const saasService = new SaasService();
