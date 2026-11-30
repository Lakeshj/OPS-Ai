/**
 * Apify enrichment adapter — capability-gated (M13.1).
 * scrapeforge profile-detail can supply headline/location/company but uses
 * separate pay-per-event pricing from post-search. Not enabled for live runs yet.
 */

const AppError = require("../../../utils/AppError");
const { PROVIDERS } = require("../constants");

const enrichApify = async () => {
  throw new AppError(
    PROVIDERS.apify.note,
    400,
    "DATA_ENRICHMENT_APIFY_NOT_ENABLED"
  );
};

module.exports = {
  enrichApify,
  capability: {
    implemented: false,
    ...PROVIDERS.apify,
  },
};
