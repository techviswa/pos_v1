import { createHash } from "node:crypto";
import prisma from "../../database/prisma/client.js";
import { readState, writeState } from "../../database/prisma/state-store.js";
import { featureToggleService } from "../../services/featureToggleService.js";
import { FEATURE_KEYS_SET, FEATURE_REGISTRY } from "../../shared/constants/feature.constants.js";
import { createHttpError } from "../../shared/utils/http-error.js";
import { operationalWrite } from "../../shared/utils/operational-write.js";
import { publishChange } from "../../services/realtime/realtime.service.js";
import { recordAdminCoreSyncLog } from "../sync/admincore-sync-log.repository.js";
import { saasService } from "../saas/saas.service.js";
import { getPlan } from "../saas/saas-plans.js";

// AdminCore feature control (contract §2): read and change a business's feature switches and each outlet's.
// Outlet switches only narrow: a feature runs at an outlet when the business switch is on and the outlet's is not off.

const fail = (statusCode, code, message, details) => { throw createHttpError({ statusCode, code, message, ...(details ? { details } : {}) }); };
const known = (keys) => [...new Set(keys || [])].filter((key) => FEATURE_KEYS_SET.has(key));
const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;

async function loadBusiness(businessId, tenantId) {
  const business = await prisma.business.findUnique({ where: { id: String(businessId || "") }, select: { id: true, tenantId: true } });
  if (!business || !tenantId || business.tenantId !== String(tenantId)) fail(403, "ADMINCORE_TENANT_MISMATCH", "Business tenant mismatch");
  return business;
}

export async function readFeatureState(business, client = prisma) {
  const [config, source, outlets] = await Promise.all([
    saasService.getConfigForBusiness(business),
    featureToggleService.getFeatureSource(business.id, client),
    client.outlet.findMany({ where: { businessId: business.id }, select: { id: true, name: true, status: true, featureToggles: true }, orderBy: { createdAt: "asc" } }),
  ]);
  const planFeatures = known(getPlan(config.plan).features);
  const allowed = known([...await saasService.getPlanFeatures(business.id)]);
  const enabled = new Set(source.enabled);
  const businessRows = FEATURE_REGISTRY.map(({ key }) => ({
    feature_key: key, enabled: enabled.has(key), allowed: allowed.includes(key), in_plan: planFeatures.includes(key), source: source.source,
  }));
  let updatedAt = config.updated_at ? Date.parse(config.updated_at) : 0;
  const outletRows = outlets.map((outlet) => ({
    outlet_id: outlet.id, outlet_name: outlet.name, outlet_status: outlet.status,
    features: FEATURE_REGISTRY.map(({ key }) => {
      const toggle = outlet.featureToggles.find((row) => row.featureKey === key);
      if (toggle?.updatedAt) updatedAt = Math.max(updatedAt, toggle.updatedAt.getTime());
      const on = toggle?.enabled ?? true;
      return { feature_key: key, enabled: on, stored: Boolean(toggle), effective: enabled.has(key) && on };
    }),
  }));
  const version = `sha256-${createHash("sha256").update(JSON.stringify(canonical({
    allowed, business: businessRows.map((row) => [row.feature_key, row.enabled]), source: source.source,
    outlets: outletRows.map((row) => [row.outlet_id, row.features.map((feature) => [feature.feature_key, feature.enabled, feature.stored])]),
  }))).digest("hex")}`;
  return {
    business_id: business.id, tenant_id: business.tenantId, plan: getPlan(config.plan).key,
    plan_features: planFeatures, allowed_features: allowed,
    registry: FEATURE_REGISTRY.map(({ key, label, domain, description }) => ({ key, label, domain, description })),
    business: businessRows, outlets: outletRows, outlet_toggles_enforced: true,
    version, updated_at: updatedAt ? new Date(updatedAt).toISOString() : null,
  };
}

export const featureControlService = {
  async get({ businessId, tenantId }) {
    return readFeatureState(await loadBusiness(businessId, tenantId));
  },

  async update({ businessId, payload = {}, actorMode }) {
    const business = await loadBusiness(businessId, payload.tenant_id);
    if (actorMode && actorMode !== "platform") fail(400, "ADMINCORE_ACTOR_MODE_UNSUPPORTED", "Feature control is an operator (platform) action");
    if (typeof payload.request_id !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(payload.request_id)) fail(400, "ADMINCORE_INVALID_REQUEST_ID", "request_id must be 8-100 letters, digits, _ or -");
    const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
    if (!payload.actor || typeof payload.actor !== "object" || !payload.actor.id || !reason || reason.length > 500) {
      fail(400, "FEATURE_CONTROL_INVALID", "actor.id and a reason (up to 500 characters) are required");
    }
    const isMap = (value) => value && typeof value === "object" && !Array.isArray(value);
    const businessChanges = payload.business === undefined || payload.business === null ? {} : payload.business;
    const outletChanges = payload.outlets === undefined || payload.outlets === null ? {} : payload.outlets;
    if (!isMap(businessChanges) || !isMap(outletChanges) || Object.values(outletChanges).some((value) => !isMap(value))) fail(400, "FEATURE_CONTROL_INVALID", "business and outlets must be objects of feature switches");
    const allValues = [...Object.values(businessChanges), ...Object.values(outletChanges).flatMap((map) => Object.values(map))];
    if (!allValues.length) fail(400, "FEATURE_CONTROL_INVALID", "Send at least one switch to change");
    if (allValues.some((value) => typeof value !== "boolean")) fail(400, "FEATURE_CONTROL_INVALID", "Every switch value must be true or false");
    const unknown = [...new Set([...Object.keys(businessChanges), ...Object.values(outletChanges).flatMap((map) => Object.keys(map))])].filter((key) => !FEATURE_KEYS_SET.has(key));
    if (unknown.length) fail(400, "FEATURE_UNKNOWN", `Unknown features: ${unknown.join(", ")}`, { features: unknown });
    const outletIds = Object.keys(outletChanges);
    if (outletIds.length) {
      const found = await prisma.outlet.findMany({ where: { businessId: business.id, id: { in: outletIds } }, select: { id: true } });
      const missing = outletIds.filter((id) => !found.some((outlet) => outlet.id === id));
      if (missing.length) fail(404, "OUTLET_NOT_FOUND", "Outlet not found for this business", { outlet_ids: missing });
    }
    const allowOutside = payload.allow_outside_plan === true;

    const result = await operationalWrite({ businessId: business.id, kind: "feature-control", payload }, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`features:${business.id}`}))`;
      const before = await readFeatureState(business, tx);
      if (payload.expected_version && payload.expected_version !== before.version) {
        fail(409, "FEATURE_STATE_CHANGED", "The feature switches changed since they were read; reload and try again", { current_version: before.version });
      }
      const enabled = new Set(before.business.filter((row) => row.enabled).map((row) => row.feature_key));
      const turningOn = Object.entries(businessChanges).filter(([key, on]) => on && !enabled.has(key)).map(([key]) => key);
      const outsidePlan = turningOn.filter((key) => !before.allowed_features.includes(key));
      if (outsidePlan.length && !allowOutside) fail(403, "FEATURE_NOT_IN_PLAN", `Not included in the plan: ${outsidePlan.join(", ")}`, { features: outsidePlan });

      const changed = [];
      for (const [key, on] of Object.entries(businessChanges)) {
        if (enabled.has(key) !== on) changed.push({ scope: "business", outlet_id: null, feature_key: key, from: enabled.has(key), to: on });
        if (on) enabled.add(key); else enabled.delete(key);
      }
      const overrides = allowOutside ? outsidePlan : [];
      if (overrides.length) {
        // The override joins the stored entitlement, so the plan check and later plan syncs keep it until removed.
        const key = `saas:${business.id}`;
        const stored = (await readState(key, null, tx)) || await saasService.getConfigForBusiness(business);
        const entitlement = [...new Set([...(stored.enabled_features || getPlan(stored.plan).features), ...overrides])];
        await writeState(key, { ...stored, enabled_features: entitlement, business_id: business.id, updated_at: new Date().toISOString() }, tx);
      }
      if (changed.length || before.business.some((row) => row.source === "plan_default")) {
        await featureToggleService.setFeaturesForBusiness(business.id, [...enabled], { client: tx });
      }

      for (const [outletId, map] of Object.entries(outletChanges)) {
        const outlet = before.outlets.find((row) => row.outlet_id === outletId);
        for (const [key, on] of Object.entries(map)) {
          const current = outlet.features.find((feature) => feature.feature_key === key);
          if (current.enabled !== on) changed.push({ scope: "outlet", outlet_id: outletId, feature_key: key, from: current.enabled, to: on });
          await tx.outletFeatureToggle.upsert({
            where: { outletId_featureKey: { outletId, featureKey: key } },
            update: { enabled: on }, create: { outletId, featureKey: key, enabled: on },
          });
        }
      }

      await recordAdminCoreSyncLog({
        tenant_id: business.tenantId, business_id: business.id, resource: "feature-toggles", direction: "admincore_to_pos", status: "success",
        synced_count: changed.length, error_count: 0, synced_at: new Date().toISOString(),
        message: changed.length ? `AdminCore changed ${changed.length} feature switch(es)` : "AdminCore feature request changed nothing",
        metadata: { request_id: payload.request_id, actor: { id: String(payload.actor.id), email: payload.actor.email || null, name: payload.actor.name || null }, reason, changed, overrides_applied: overrides },
      }, tx);
      return { changed, overrides_applied: overrides };
    });

    saasService.invalidateAccess(business.id);
    await publishChange({ businessId: business.id, resource: "features" });
    return { ...await readFeatureState(business), ...result };
  },
};
