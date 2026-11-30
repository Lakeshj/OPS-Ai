/**
 * Hunter.io adapter — credential type registered; live calls capability-gated (M13.1).
 */

const AppError = require("../../../utils/AppError");
const { PROVIDERS } = require("../constants");

const enrichHunter = async () => {
  throw new AppError(
    PROVIDERS.hunter.note,
    400,
    "DATA_ENRICHMENT_HUNTER_NOT_ENABLED"
  );
};

module.exports = {
  enrichHunter,
  capability: {
    implemented: false,
    ...PROVIDERS.hunter,
  },
};
