/**
 * Provider-specific enrichment field availability (M13.2).
 * Labels drive the inspector; unsupported fields must not imply credits.
 */

const SUPPORT = Object.freeze({
  local: "Local extraction",
  profile: "Profile lookup",
  company: "Company lookup",
  credits: "May consume credits",
  domain: "Requires company domain",
  unsupported: "Not supported by this provider",
  requiresProvider: "Requires additional provider",
  estimated: "Estimated when available",
});

/**
 * @returns {{ supported: boolean, label: string, mayConsumeCredits: boolean }}
 */
const fieldCapability = (providerId, fieldId) => {
  const p = String(providerId || "opsai_native");
  const f = String(fieldId || "");

  if (p === "opsai_native") {
    if (
      f.startsWith("requirement.") ||
      f === "matchedCategories" ||
      f === "author.company" ||
      f === "author.headline" ||
      f === "company.linkedinUrl" ||
      f === "company.website" ||
      f === "contact.workEmail" ||
      f === "contact.phone"
    ) {
      return {
        supported: true,
        label: SUPPORT.local,
        mayConsumeCredits: false,
      };
    }
    return {
      supported: false,
      label: SUPPORT.requiresProvider,
      mayConsumeCredits: false,
    };
  }

  if (p === "apify") {
    if (
      f === "author.headline" ||
      f === "author.company" ||
      f === "author.location" ||
      f === "author.name" ||
      f === "author.profileUrl"
    ) {
      return {
        supported: true,
        label: SUPPORT.profile,
        mayConsumeCredits: true,
      };
    }
    if (f === "company.annualTurnover") {
      return {
        supported: true,
        label: `${SUPPORT.company} · only when genuine revenue/turnover present (not funding)`,
        mayConsumeCredits: true,
      };
    }
    if (
      f.startsWith("company.") ||
      f === "contact.phone"
    ) {
      return {
        supported: true,
        label: `${SUPPORT.company} · ${SUPPORT.credits}`,
        mayConsumeCredits: true,
      };
    }
    if (f === "contact.workEmail") {
      return {
        // Apify does not resolve emails; Stage 1 native still runs via opsai_native capability union.
        supported: false,
        label: "Local post extract (Stage 1) · else Hunter/Apollo",
        mayConsumeCredits: false,
      };
    }
    if (f.startsWith("requirement.") || f === "matchedCategories") {
      return {
        supported: true,
        label: `${SUPPORT.local} (via OpsAi Native)`,
        mayConsumeCredits: false,
      };
    }
    return {
      supported: false,
      label: SUPPORT.unsupported,
      mayConsumeCredits: false,
    };
  }

  if (p === "apollo") {
    if (f.startsWith("requirement.") || f === "matchedCategories") {
      return {
        supported: true,
        label: `${SUPPORT.local} (via OpsAi Native)`,
        mayConsumeCredits: false,
      };
    }
    if (f === "company.annualTurnover") {
      return {
        supported: true,
        label: `${SUPPORT.credits} · ${SUPPORT.estimated}`,
        mayConsumeCredits: true,
      };
    }
    if (
      f.startsWith("author.") ||
      f.startsWith("company.") ||
      f.startsWith("contact.")
    ) {
      return {
        supported: true,
        label: SUPPORT.credits,
        mayConsumeCredits: true,
      };
    }
    return {
      supported: false,
      label: SUPPORT.unsupported,
      mayConsumeCredits: false,
    };
  }

  if (p === "hunter") {
    if (f === "contact.workEmail") {
      return {
        supported: true,
        label: `${SUPPORT.credits} · ${SUPPORT.domain}`,
        mayConsumeCredits: true,
      };
    }
    if (f.startsWith("requirement.") || f === "matchedCategories") {
      return {
        supported: true,
        label: `${SUPPORT.local} (via OpsAi Native)`,
        mayConsumeCredits: false,
      };
    }
    return {
      supported: false,
      label: SUPPORT.unsupported,
      mayConsumeCredits: false,
    };
  }

  return {
    supported: false,
    label: SUPPORT.unsupported,
    mayConsumeCredits: false,
  };
};

const annotateFieldsForProvider = (fieldsByGroup, providerId) => {
  const out = {};
  for (const [group, list] of Object.entries(fieldsByGroup || {})) {
    out[group] = (list || []).map((f) => {
      const cap = fieldCapability(providerId, f.id);
      return {
        ...f,
        mayConsumeCredits: cap.mayConsumeCredits,
        supported: cap.supported,
        availabilityLabel: cap.label,
      };
    });
  }
  return out;
};

module.exports = {
  SUPPORT,
  fieldCapability,
  annotateFieldsForProvider,
};
