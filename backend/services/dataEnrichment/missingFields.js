/**
 * Missing-field detection for Enrich Missing Fields Only (M13.1).
 */

const { getPath, isEmptyValue } = require("./paths");
const { ALL_FIELD_IDS } = require("./constants");

const listMissingFields = (item, selectedFieldIds) => {
  const selected = Array.isArray(selectedFieldIds) && selectedFieldIds.length
    ? selectedFieldIds.map(String)
    : [...ALL_FIELD_IDS];
  const missing = [];
  for (const fieldId of selected) {
    if (isEmptyValue(getPath(item, fieldId))) missing.push(fieldId);
  }
  return missing;
};

const listPresentFields = (item, selectedFieldIds) => {
  const selected = Array.isArray(selectedFieldIds) && selectedFieldIds.length
    ? selectedFieldIds.map(String)
    : [...ALL_FIELD_IDS];
  return selected.filter((fieldId) => !isEmptyValue(getPath(item, fieldId)));
};

const completenessScore = (item, fieldIds = ALL_FIELD_IDS) => {
  const ids = Array.isArray(fieldIds) && fieldIds.length ? fieldIds : ALL_FIELD_IDS;
  if (!ids.length) return { filled: 0, total: 0, percent: 0 };
  let filled = 0;
  for (const id of ids) {
    if (!isEmptyValue(getPath(item, id))) filled += 1;
  }
  return {
    filled,
    total: ids.length,
    percent: Math.round((filled / ids.length) * 10000) / 100,
  };
};

module.exports = {
  listMissingFields,
  listPresentFields,
  completenessScore,
};
