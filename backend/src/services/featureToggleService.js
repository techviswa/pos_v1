import env from "../config/env.js";
import prisma from "../database/prisma/client.js";
import { ensureBusiness, findBusinessById } from "../database/prisma/helpers.js";
import { FEATURE_KEYS_SET, FEATURE_REGISTRY } from "../shared/constants/feature.constants.js";
import { defaultFeatureToggles } from "../shared/data/feature-toggles.js";

class FeatureToggleService {
  normalizeFeatureName(featureName) {
    return String(featureName || "").trim();
  }

  normalizeBusinessId(businessId) {
    return String(businessId || env.defaultBusinessId).trim();
  }

  getEnabledFeatures(businessId) {
    const normalizedBusinessId = this.normalizeBusinessId(businessId);
    return this.getEnabledFeaturesAsync(normalizedBusinessId);
  }

  isKnownFeature(featureName) {
    return FEATURE_KEYS_SET.has(this.normalizeFeatureName(featureName));
  }

  getFeatureRegistry() {
    return FEATURE_REGISTRY;
  }

  getDefaultFeatureKeys() {
    return this.getFeatureRegistry().map((feature) => feature.key);
  }

  async getBusinessFeatureState(businessId) {
    const enabledFeatureSet = new Set(await this.getEnabledFeaturesAsync(businessId));

    return this.getFeatureRegistry().map((feature) => ({
      ...feature,
      enabled: enabledFeatureSet.has(feature.key),
    }));
  }

  async getEnabledFeaturesAsync(businessId, client = prisma) {
    return (await this.getFeatureSource(businessId, client)).enabled;
  }

  /**
   * The business's switches and where they come from: "saved" once switches were stored, otherwise "plan_default".
   * A key with no stored switch (a feature added after the switches were saved) follows the plan.
   */
  async getFeatureSource(businessId, client = prisma) {
    const normalizedBusinessId = this.normalizeBusinessId(businessId);
    const business = await findBusinessById(normalizedBusinessId);
    const targetBusinessId = business?.id || normalizedBusinessId;
    const toggles = await client.featureToggle.findMany({
      where: { businessId: targetBusinessId },
    });
    const planFeatures = async () => {
      const { saasService } = await import("../core/saas/saas.service.js");
      return [...await saasService.getPlanFeatures(business.id)].filter((key) => this.isKnownFeature(key));
    };

    if (toggles.length) {
      const stored = new Set(toggles.map((toggle) => toggle.featureKey));
      const missing = this.getDefaultFeatureKeys().filter((key) => !stored.has(key));
      const fromPlan = missing.length && business ? (await planFeatures()).filter((key) => missing.includes(key)) : [];
      return { source: "saved", enabled: [...toggles.filter((toggle) => toggle.enabled).map((toggle) => toggle.featureKey), ...fromPlan] };
    }

    if (defaultFeatureToggles.has(targetBusinessId)) return { source: "plan_default", enabled: defaultFeatureToggles.get(targetBusinessId) };
    // A business without saved switches gets what its plan includes, never every feature.
    if (business) return { source: "plan_default", enabled: await planFeatures() };
    return { source: "plan_default", enabled: defaultFeatureToggles.get(env.defaultBusinessId) || this.getDefaultFeatureKeys() };
  }

  /** Stores the full set of switches. Pass `client` (a transaction) to write inside the caller's transaction. */
  async setFeaturesForBusiness(businessId, featureNames, { client = null } = {}) {
    const normalizedBusinessId = this.normalizeBusinessId(businessId);
    const normalizedFeatures = [
      ...new Set(
        (featureNames || [])
          .map((featureName) => this.normalizeFeatureName(featureName))
          .filter((featureName) => featureName && this.isKnownFeature(featureName))
      ),
    ];

    const business = await findBusinessById(normalizedBusinessId);
    if (!business) throw new Error("Business must be provisioned before assigning features");

    const write = async (tx) => {
      await tx.featureToggle.deleteMany({
        where: { businessId: normalizedBusinessId },
      });
      await tx.featureToggle.createMany({
        data: this.getDefaultFeatureKeys().map((featureKey) => ({
          businessId: normalizedBusinessId,
          featureKey,
          enabled: normalizedFeatures.includes(featureKey),
        })),
      });
    };
    if (client) await write(client);
    else await prisma.$transaction(write);

    return normalizedFeatures;
  }

  /**
   * After the plan entitlement changes: switch off what is no longer allowed, switch on what is newly allowed and
   * leave every other switch as the owner or operator set it.
   */
  async reconcileEntitlement(businessId, previousAllowed, nextAllowed) {
    const known = (keys) => new Set([...(keys || [])].filter((key) => this.isKnownFeature(key)));
    const before = known(previousAllowed), after = known(nextAllowed);
    const current = new Set(await this.getEnabledFeaturesAsync(businessId));
    const next = new Set([...current].filter((key) => after.has(key)));
    for (const key of after) if (!before.has(key)) next.add(key);
    const changed = next.size !== current.size || [...next].some((key) => !current.has(key));
    const hasSaved = await prisma.featureToggle.count({ where: { businessId } });
    if (changed || !hasSaved) await this.setFeaturesForBusiness(businessId, [...next]);
    return [...next];
  }

  async enableFeatureForBusiness(businessId, featureName) {
    const normalizedFeatureName = this.normalizeFeatureName(featureName);
    const currentFeatures = await this.getEnabledFeaturesAsync(businessId);
    return this.setFeaturesForBusiness(businessId, [...currentFeatures, normalizedFeatureName]);
  }

  async disableFeatureForBusiness(businessId, featureName) {
    const normalizedFeatureName = this.normalizeFeatureName(featureName);
    const currentFeatures = await this.getEnabledFeaturesAsync(businessId);
    return this.setFeaturesForBusiness(
      businessId,
      currentFeatures.filter((currentFeature) => currentFeature !== normalizedFeatureName)
    );
  }

  /** Outlet switches only narrow: a missing outlet switch follows the business; a stored "off" turns it off there. */
  async isOutletFeatureDisabled(featureName, businessId, outletId, client = prisma) {
    if (!outletId) return false;
    const toggle = await client.outletFeatureToggle.findFirst({
      where: { outletId: String(outletId), featureKey: this.normalizeFeatureName(featureName), outlet: { businessId: this.normalizeBusinessId(businessId) } },
      select: { enabled: true },
    });
    return toggle?.enabled === false;
  }

  async isFeatureEnabled(featureName, businessId, outletId = null) {
    const normalizedFeatureName = this.normalizeFeatureName(featureName);
    if (!this.isKnownFeature(normalizedFeatureName)) {
      return false;
    }
    const enabledFeatures = await this.getEnabledFeaturesAsync(businessId);
    if (!enabledFeatures.includes(normalizedFeatureName)) return false;
    return !await this.isOutletFeatureDisabled(normalizedFeatureName, businessId, outletId);
  }
}

export const featureToggleService = new FeatureToggleService();
