/**
 * M13.2.14 — Geographic targeting helpers for LinkedIn Lead Discovery.
 * Does not send unsupported Actor country-filter params.
 * Market exclusions apply only with reliable business/project evidence.
 */

const COUNTRY_ALIASES = Object.freeze({
  IN: ["india", "indian", "bharat", "hindustan", "mumbai", "delhi", "bengaluru", "bangalore", "hyderabad", "chennai", "kolkata", "pune", "ahmedabad", "gurgaon", "gurugram", "noida"],
  NP: ["nepal", "nepalese", "kathmandu"],
  BD: ["bangladesh", "bangladeshi", "dhaka"],
  LK: ["sri lanka", "srilanka", "colombo"],
  BT: ["bhutan", "thimphu"],
  MV: ["maldives", "maldivian", "male"],
  MM: ["myanmar", "burma", "yangon"],
  AE: ["uae", "united arab emirates", "dubai", "abu dhabi", "sharjah"],
  SG: ["singapore"],
  GB: ["united kingdom", "uk", "britain", "england", "london", "scotland", "wales"],
  US: ["united states", "usa", "u.s.", "america", "new york", "california", "texas"],
  AU: ["australia", "sydney", "melbourne", "brisbane"],
  PK: ["pakistan", "pakistani", "karachi", "lahore", "islamabad"],
});

const normalizeGeoMode = (value) => {
  const raw = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (
    raw === "india_first_global" ||
    raw === "india_first" ||
    raw === "indiafirst"
  ) {
    return "india_first_global";
  }
  if (
    raw === "priority_countries_global" ||
    raw === "priority_plus_global"
  ) {
    return "priority_countries_global";
  }
  if (raw === "selected_only" || raw === "selected_countries_only") {
    return "selected_countries_only";
  }
  return "global";
};

const normalizeCountryCode = (value) => {
  const raw = String(value || "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(raw)) return raw;
  const lower = String(value || "").trim().toLowerCase();
  for (const [code, aliases] of Object.entries(COUNTRY_ALIASES)) {
    if (aliases.some((a) => a === lower || lower.includes(a))) return code;
  }
  return null;
};

const parseCountryList = (value) => {
  const list = Array.isArray(value)
    ? value
    : String(value || "")
        .split(/[\n,|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const code = normalizeCountryCode(item) || (/^[A-Za-z]{2}$/.test(item) ? item.toUpperCase() : null);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
};

const detectCountryMentions = (text) => {
  const hay = String(text || "").toLowerCase();
  const hits = [];
  for (const [code, aliases] of Object.entries(COUNTRY_ALIASES)) {
    if (aliases.some((a) => hay.includes(a))) hits.push(code);
  }
  return [...new Set(hits)];
};

/**
 * Annotate geography evidence. Never invents nationality from names.
 */
const annotateGeography = (row) => {
  const content = String(row?.content || row?.text || "");
  const authorLoc = String(row?.author?.location || "");
  const companyLoc = String(
    row?.company?.location || row?.company?.headquarters || ""
  );
  const website = String(row?.company?.website || "");
  const contentCountries = detectCountryMentions(content);
  const authorCountries = detectCountryMentions(authorLoc);
  const companyCountries = detectCountryMentions(companyLoc);
  let websiteCountry = null;
  try {
    const host = new URL(
      /^https?:\/\//i.test(website) ? website : `https://${website}`
    ).hostname.toLowerCase();
    if (/\.in$/i.test(host) || host.endsWith(".co.in")) websiteCountry = "IN";
    else if (/\.pk$/i.test(host)) websiteCountry = "PK";
    else if (/\.ae$/i.test(host)) websiteCountry = "AE";
    else if (/\.uk$/i.test(host) || host.endsWith(".co.uk")) websiteCountry = "GB";
    else if (/\.sg$/i.test(host)) websiteCountry = "SG";
    else if (/\.au$/i.test(host)) websiteCountry = "AU";
  } catch {
    /* ignore */
  }

  const projectCountry =
    contentCountries[0] || companyCountries[0] || websiteCountry || null;
  const businessCountry =
    companyCountries[0] || websiteCountry || contentCountries[0] || null;
  const authorCountry = authorCountries[0] || null;

  let confidence = "unknown";
  if (companyCountries[0] || websiteCountry) confidence = "medium";
  if (contentCountries.length && (companyCountries[0] || websiteCountry))
    confidence = "high";
  if (!projectCountry && !businessCountry && !authorCountry)
    confidence = "unknown";

  return {
    geography: {
      businessCountry,
      projectCountry,
      authorCountry,
      marketStatus:
        confidence === "unknown" ? "unknown" : "inferred_from_evidence",
      locationEvidence: {
        contentCountries,
        authorCountries,
        companyCountries,
        websiteCountry,
      },
      locationConfidence: confidence,
    },
  };
};

/**
 * Decide if a row should be excluded by configured excluded business markets.
 * Only excludes when business OR project country confidently matches.
 * Author-only location never auto-excludes.
 */
const shouldExcludeByBusinessMarket = (row, excludedMarkets = []) => {
  const excluded = parseCountryList(excludedMarkets);
  if (!excluded.length) {
    return { exclude: false, reason: null };
  }
  const geo = {
    ...(row.geography || annotateGeography(row).geography),
  };
  const authorInExcluded =
    geo.authorCountry && excluded.includes(geo.authorCountry);
  const businessInExcluded =
    geo.businessCountry && excluded.includes(geo.businessCountry);
  const projectInExcluded =
    geo.projectCountry && excluded.includes(geo.projectCountry);

  geo.authorInExcludedMarket = Boolean(authorInExcluded);
  geo.configuredExcludedMarkets = excluded;

  // Author location alone never hard-excludes (may be remote author for IN/global buyer).
  if (authorInExcluded && !businessInExcluded && !projectInExcluded) {
    return {
      exclude: false,
      reason: "author_excluded_market_review_only",
      reviewRequired: true,
      geography: {
        ...geo,
        marketStatus: "author_in_excluded_market_review",
      },
    };
  }

  const conf = geo.locationConfidence;
  if (conf === "unknown" && !businessInExcluded && !projectInExcluded) {
    return { exclude: false, reason: "unknown_location_retained", geography: geo };
  }

  const market = geo.businessCountry || geo.projectCountry;
  if (
    market &&
    excluded.includes(market) &&
    (businessInExcluded || projectInExcluded) &&
    conf !== "unknown"
  ) {
    return {
      exclude: true,
      reason: `excluded_business_market:${market}`,
      geography: {
        ...geo,
        marketStatus: "excluded_business_or_project_market",
      },
    };
  }
  return { exclude: false, reason: null, geography: geo };
};

/**
 * Re-evaluate market eligibility after enrichment may have added company/author location.
 * Pure — caller decides whether to drop from sales output.
 */
const reevaluateMarketEligibility = (row, excludedMarkets = []) => {
  const annotated = {
    ...row,
    ...annotateGeography(row),
  };
  // Prefer enriched company location over sparse discovery evidence.
  if (row?.company?.location || row?.author?.location) {
    annotated.geography = annotateGeography({
      ...row,
      content: row.content,
      author: row.author,
      company: row.company,
    }).geography;
  }
  const decision = shouldExcludeByBusinessMarket(
    annotated,
    excludedMarkets
  );
  return {
    ...annotated,
    geography: decision.geography || annotated.geography,
    marketExclusion: {
      exclude: decision.exclude === true,
      reason: decision.reason || null,
      reviewRequired: decision.reviewRequired === true,
      stage: "post_enrichment",
    },
    reviewRequired:
      annotated.reviewRequired === true || decision.reviewRequired === true,
  };
};

/**
 * Separates phrase from location so Actor search can quote the phrase only:
 * `"Looking for a digital marketing agency" India`
 * Never embed location inside the quoted phrase (empty-result regression).
 */
const GEO_LOC_SEP = "\u001e";

const splitGeoLocationSuffix = (query) => {
  const s = String(query || "");
  const i = s.indexOf(GEO_LOC_SEP);
  if (i < 0) return { phrase: s.trim(), location: null };
  return {
    phrase: s.slice(0, i).trim(),
    location: s.slice(i + GEO_LOC_SEP.length).trim() || null,
  };
};

const stripGeoLocationSuffix = (query) => splitGeoLocationSuffix(query).phrase;

const withGeoLocationSuffix = (phrase, location) => {
  const p = String(phrase || "").trim();
  const loc = String(location || "").trim();
  if (!p) return "";
  if (!loc) return p;
  return `${p}${GEO_LOC_SEP}${loc}`;
};

/**
 * Add location-oriented search suffixes for India-first / priority modes.
 * Additive query variants only — never unsupported Actor filters.
 * Location is attached via GEO_LOC_SEP (outside phrase quotes at Actor mapping).
 */
const applyGeographicSearchAllocation = (
  queries,
  {
    geoMode = "global",
    priorityCountries = ["IN"],
    indiaSharePercent = 70,
  } = {}
) => {
  const mode = normalizeGeoMode(geoMode);
  const list = Array.isArray(queries) ? queries.map(String) : [];
  if (mode === "global" || !list.length) {
    return {
      queries: list,
      allocation: { mode, indiaFocused: 0, global: list.length },
      locationSuffixesApplied: [],
    };
  }
  const priorities = parseCountryList(
    priorityCountries.length ? priorityCountries : ["IN"]
  );
  const primary = priorities[0] || "IN";
  const suffix =
    primary === "IN"
      ? "India"
      : COUNTRY_ALIASES[primary]?.[0] || primary;
  const share = Math.min(Math.max(Number(indiaSharePercent) || 70, 0), 100);
  const focusCount = Math.max(1, Math.round((list.length * share) / 100));
  // Build India-focused and global pools, then interleave so small Actor caps
  // (e.g. Max Actor Requests 4–5) still execute both geographies.
  const indiaPool = [];
  const globalPool = [];
  for (let i = 0; i < list.length; i += 1) {
    if (i < focusCount) indiaPool.push(withGeoLocationSuffix(list[i], suffix));
    else globalPool.push(list[i]);
  }
  const out = [];
  const suffixesApplied = [];
  let iIndia = 0;
  let iGlobal = 0;
  // ~7 India : 3 global cadence matches default 70% share without starving global.
  while (iIndia < indiaPool.length || iGlobal < globalPool.length) {
    for (let k = 0; k < 7 && iIndia < indiaPool.length; k += 1) {
      out.push(indiaPool[iIndia]);
      suffixesApplied.push(suffix);
      iIndia += 1;
    }
    for (let k = 0; k < 3 && iGlobal < globalPool.length; k += 1) {
      out.push(globalPool[iGlobal]);
      suffixesApplied.push(null);
      iGlobal += 1;
    }
  }
  return {
    queries: out,
    allocation: {
      mode,
      focusCountry: primary,
      focusSharePercent: share,
      indiaFocused: focusCount,
      global: Math.max(0, list.length - focusCount),
      interleaved: true,
    },
    locationSuffixesApplied: suffixesApplied,
  };
};

module.exports = {
  COUNTRY_ALIASES,
  GEO_LOC_SEP,
  splitGeoLocationSuffix,
  stripGeoLocationSuffix,
  withGeoLocationSuffix,
  normalizeGeoMode,
  normalizeCountryCode,
  parseCountryList,
  annotateGeography,
  shouldExcludeByBusinessMarket,
  reevaluateMarketEligibility,
  applyGeographicSearchAllocation,
  detectCountryMentions,
};
