/**
 * Declared Data Enrichment item fields (M13.1).
 * Preserves the exact 20 Google Sheets-compat paths from LinkedIn Lead Discovery.
 */

import { LINKEDIN_LEAD_ITEM_FIELDS, LINKEDIN_SHEETS_COMPAT_PATHS } from "./linkedinLeadItemFields";

export const DATA_ENRICHMENT_SHEETS_COMPAT_PATHS = [
  ...LINKEDIN_SHEETS_COMPAT_PATHS,
] as const;

export const DATA_ENRICHMENT_ITEM_FIELDS = [
  ...LINKEDIN_LEAD_ITEM_FIELDS,
  {
    path: "requirement.summary",
    label: "Requirement Summary",
    type: "string",
    group: "Requirement",
    optional: true,
    aliases: ["Requirement Details", "requirement.summary"],
    description:
      "Additive extracted summary. Original post content stays in content.",
  },
  {
    path: "requirement.duration",
    label: "Project Duration",
    type: "string",
    group: "Requirement",
    optional: true,
    aliases: ["Project Duration", "requirement.duration"],
  },
  {
    path: "requirement.commercialModel",
    label: "Commercial Model",
    type: "string",
    group: "Requirement",
    optional: true,
    aliases: ["Commercial Model", "requirement.commercialModel"],
  },
  {
    path: "enrichmentStatus",
    label: "Enrichment Status",
    type: "string",
    group: "Enrichment",
    optional: true,
    aliases: ["Enrichment Status"],
  },
];
