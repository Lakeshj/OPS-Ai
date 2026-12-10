/**
 * M13.2.14A.1 — Generic sales-output eligibility helpers (not Sheets-specific).
 * Confirmed excluded business markets set salesOutputEligible=false.
 * Unknown / unset remains eligible for review (not false).
 */

const isSalesOutputEligible = (item) => {
  const row =
    item && typeof item === "object" && item.json && typeof item.json === "object"
      ? item.json
      : item;
  if (!row || typeof row !== "object") return true;
  if (row.salesOutputEligible === false) return false;
  if (row.marketExclusion?.exclude === true) return false;
  return true;
};

/** Filter items for approved sales destinations (Sheets / CRM). */
const filterSalesOutputEligible = (items = []) => {
  const list = Array.isArray(items) ? items : [];
  const kept = [];
  const excluded = [];
  for (const item of list) {
    if (isSalesOutputEligible(item)) kept.push(item);
    else excluded.push(item);
  }
  return { kept, excluded, keptCount: kept.length, excludedCount: excluded.length };
};

module.exports = {
  isSalesOutputEligible,
  filterSalesOutputEligible,
};
