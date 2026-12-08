import { featureToggleService } from "../../services/featureToggleService.js";
import { createHttpError } from "../utils/http-error.js";

const requestOutletId = (req) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const value = req.query?.outlet_id || req.query?.outletId || body.outlet_id || body.outletId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

export const featureMiddleware = (featureName) => {
  return async (req, res, next) => {
    const businessId = req.context?.businessId || req.headers.business_id;

    if (!featureToggleService.isKnownFeature(featureName)) {
      return next(
        createHttpError({
          statusCode: 500,
          code: "FEATURE_NOT_REGISTERED",
          message: `Feature '${featureName}' is not registered in the feature toggle system`,
        }),
      );
    }

    const enabled = await featureToggleService.isFeatureEnabled(featureName, businessId);
    // The outlet a request names (query or body) may have the feature switched off on its own.
    const outletId = requestOutletId(req);
    if (enabled && outletId && await featureToggleService.isOutletFeatureDisabled(featureName, businessId, outletId)) {
      return next(
        createHttpError({
          statusCode: 403,
          code: "FEATURE_DISABLED",
          message: `Feature '${featureName}' is switched off for this outlet`,
          details: { business_id: businessId, outlet_id: outletId, feature: featureName },
        }),
      );
    }

    if (!enabled) {
      return next(
        createHttpError({
          statusCode: 403,
          code: "FEATURE_DISABLED",
          message: `Feature '${featureName}' is disabled for business '${businessId}'`,
          details: {
            business_id: businessId,
            feature: featureName,
          },
        }),
      );
    }

    return next();
  };
};
