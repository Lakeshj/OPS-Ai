/**
 * Apify enrichment adapter (M13.2).
 * Profile: scrapeforge/linkedin-all-in-one mode=profile-detail (verified build 1.0.33).
 * Company: andrew_babo/linkedin-company (no cookies). scrapeforge company-posts ≠ enrichment.
 */

const AppError = require("../../../utils/AppError");
const { PROFILE_ACTOR, COMPANY_ACTOR } = require("../apifyActors");
const { runEnrichmentActor } = require("../apifyRunner");
const {
  getCachedDurable,
  setCachedDurable,
} = require("../durableCache");
const {
  pickCompanyRow,
  companyIdentitiesMatch,
  COMPANY_FIELDS_KEY,
  normCompanyKey,
} = require("../apifyBatch");
const {
  personLookupAllowed,
  isPersonLinkedIn,
  isCompanyLinkedIn,
  asString,
} = require("../identity");
const {
  fetchUsageStatus,
  assertBillingModeAllowed,
} = require("../../linkedinLeadDiscovery/apify/usage");
const { createApifyClient, extractToken } = require("../apifyRunner");

const normalizeLocation = (loc) => {
  if (loc == null) return null;
  if (typeof loc === "string") return asString(loc);
  if (typeof loc === "object") {
    return asString(
      loc.linkedinText ||
        loc.text ||
        loc.name ||
        [loc.city, loc.country].filter(Boolean).join(", ")
    );
  }
  return null;
};

/**
 * Prefer current employment over previous experience entries.
 */
const companyUrlFromEntry = (entry) => {
  if (!entry || typeof entry !== "object") return null;
  const nested =
    entry.company && typeof entry.company === "object" ? entry.company : null;
  return asString(
    entry.companyUrl ||
      entry.companyLinkedInUrl ||
      entry.companyLinkedinUrl ||
      entry.companyURN ||
      entry.companyUrn ||
      entry.url ||
      nested?.linkedinUrl ||
      nested?.url ||
      nested?.companyUrl
  );
};

const companyNameFromEntry = (entry) => {
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.company === "string") return asString(entry.company);
  const nested =
    entry.company && typeof entry.company === "object" ? entry.company : null;
  return asString(
    entry.companyName ||
      entry.organizationName ||
      entry.orgName ||
      nested?.name ||
      entry.name
  );
};

const pickCurrentCompany = (profile) => {
  const positions = Array.isArray(profile?.currentPosition)
    ? profile.currentPosition
    : Array.isArray(profile?.currentPositions)
      ? profile.currentPositions
      : Array.isArray(profile?.positions)
        ? profile.positions.filter((p) => p && (p.current || p.isCurrent))
        : [];
  if (positions.length) {
    const cur = positions[0];
    return {
      companyName: companyNameFromEntry(cur),
      companyUrl: companyUrlFromEntry(cur),
      title: asString(cur.title || cur.position || cur.role),
    };
  }
  const experience = Array.isArray(profile?.experience)
    ? profile.experience
    : Array.isArray(profile?.experiences)
      ? profile.experiences
      : [];
  const current = experience.find(
    (e) => e && (e.current === true || e.isCurrent === true || !e.endDate)
  );
  if (current) {
    return {
      companyName: companyNameFromEntry(current),
      companyUrl: companyUrlFromEntry(current),
      title: asString(current.title || current.position || current.role),
    };
  }
  // Top-level company fields (some Actor shapes flatten current employer).
  const topUrl = asString(
    profile?.companyLinkedInUrl ||
      profile?.companyUrl ||
      profile?.company?.linkedinUrl ||
      profile?.company?.url
  );
  const topName = asString(
    profile?.companyName ||
      (typeof profile?.company === "string" ? profile.company : null) ||
      profile?.company?.name
  );
  if (topName || topUrl) {
    return {
      companyName: topName,
      companyUrl: topUrl,
      title: asString(profile?.title || profile?.occupation),
    };
  }
  return { companyName: null, companyUrl: null, title: null };
};

const mapProfile = (profile, requestedUrl) => {
  if (!profile || typeof profile !== "object") return { patch: {}, fieldMeta: {} };
  if (profile.source && profile.source !== "profile-detail") {
    // Ignore non-profile rows if mixed.
    if (!profile.headline && !profile.publicIdentifier && !profile.profileId) {
      return { patch: {}, fieldMeta: {} };
    }
  }
  const retrievedAt = new Date().toISOString();
  const profileUrl = asString(
    profile.url || profile.linkedinUrl || profile.profileUrl || requestedUrl
  );
  // Identity check: must match requested /in/ URL when provided.
  if (requestedUrl && isPersonLinkedIn(requestedUrl)) {
    const normalize = (u) =>
      String(u || "")
        .trim()
        .toLowerCase()
        .replace(/\/$/, "")
        .replace(/^https?:\/\/(www\.)?/, "https://")
        .replace(/[?#].*$/, "");
    const reqId = normalize(requestedUrl);
    const wantPub = reqId.includes("/in/")
      ? reqId.split("/in/")[1]?.split(/[?#/]/)[0] || ""
      : "";
    const gotId = normalize(profileUrl);
    const pub =
      asString(profile.publicIdentifier || profile.vanityName)?.toLowerCase() ||
      "";
    const urlOk =
      wantPub &&
      (gotId.includes(`/in/${wantPub}`) ||
        gotId.endsWith(`/in/${wantPub}`) ||
        (pub && pub === wantPub) ||
        (pub && reqId.includes(pub)));
    // If the Actor omitted URL/publicIdentifier, keep the requested URL and continue.
    const hasIdentitySignal = Boolean(gotId || pub);
    if (wantPub && hasIdentitySignal && !urlOk) {
      return {
        patch: {},
        fieldMeta: {},
        status: "identity_mismatch",
      };
    }
  }

  const current = pickCurrentCompany(profile);
  const patch = {};
  const fieldMeta = {};
  const mark = (path, value, extra = {}) => {
    if (value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "apify",
      sourceReference: `apify:profile-detail:${profile.profileId || profileUrl || "row"}`,
      retrievedAt,
      matchConfidence: "high",
      verificationStatus: "unverified",
      valueKind: "confirmed",
      actorId: PROFILE_ACTOR.id,
      ...extra,
    };
  };

  const fullName =
    asString(profile.name || profile.fullName) ||
    asString(
      [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim()
    );
  mark("author.name", fullName);
  mark(
    "author.headline",
    asString(
      profile.headline ||
        profile.occupation ||
        profile.title ||
        current.title
    )
  );
  mark("author.profileUrl", profileUrl || asString(requestedUrl));
  mark(
    "author.company",
    current.companyName ||
      asString(profile.companyName || profile.company)
  );
  mark(
    "author.location",
    normalizeLocation(
      profile.location ||
        profile.geoLocation ||
        profile.geo ||
        profile.locationName ||
        profile.address
    )
  );
  const companyLinkedIn =
    current.companyUrl ||
    asString(
      profile.companyLinkedInUrl ||
        profile.companyUrl ||
        profile.company?.linkedinUrl ||
        profile.company?.url
    );
  if (companyLinkedIn && isCompanyLinkedIn(companyLinkedIn)) {
    mark("company.linkedinUrl", companyLinkedIn);
  }

  return { patch, fieldMeta, status: "matched", profile };
};

const mapCompany = (row) => {
  if (!row || typeof row !== "object") return { patch: {}, fieldMeta: {} };
  const retrievedAt = new Date().toISOString();
  const patch = {};
  const fieldMeta = {};
  const mark = (path, value, extra = {}) => {
    if (value == null || value === "") return;
    patch[path] = value;
    fieldMeta[path] = {
      provider: "apify",
      sourceReference: `apify:company:${row.linkedinUrl || row.universalName || row.name || "row"}`,
      retrievedAt,
      matchConfidence: "high",
      verificationStatus: "unverified",
      valueKind: "confirmed",
      actorId: COMPANY_ACTOR.id,
      ...extra,
    };
  };

  mark("author.company", asString(row.name));
  mark("company.website", asString(row.website || row.websiteUrl));
  mark(
    "company.linkedinUrl",
    asString(row.linkedinUrl || row.url)
  );
  const industry = Array.isArray(row.industries)
    ? row.industries.filter(Boolean).join(", ")
    : row.industry;
  mark("company.industry", asString(industry));
  mark(
    "company.employeeSize",
    asString(
      row.employeeCount != null
        ? String(row.employeeCount)
        : row.employeeCountRange || row.staffCount
    )
  );
  const founded =
    row.foundedOn?.year ||
    row.foundedYear ||
    (typeof row.foundedOn === "number" ? row.foundedOn : null);
  mark("company.foundedYear", asString(founded));
  mark(
    "company.description",
    asString(row.description || row.tagline || row.about)
  );
  // Public business phone only when genuinely present (often absent for logged-out pages).
  mark("contact.phone", asString(row.phone || row.companyPhone));
  // Funding / raised capital ≠ annual turnover. Only map genuine revenue/turnover fields.
  const genuineTurnover = asString(
    row.annualTurnover ||
      row.annualRevenue ||
      row.annual_revenue ||
      row.revenue ||
      row.turnover ||
      row.companyTurnover ||
      (typeof row.financials === "object"
        ? row.financials.annualRevenue ||
          row.financials.annualTurnover ||
          row.financials.revenue
        : null)
  );
  if (genuineTurnover) {
    mark("company.annualTurnover", genuineTurnover, {
      valueKind: "confirmed",
      note: "Mapped from provider revenue/turnover field — not funding.",
    });
  }

  return { patch, fieldMeta, status: "matched" };
};

const estimateProfileCharge = (depth, count = 1) => {
  const per =
    depth === "full"
      ? PROFILE_ACTOR.events.profileFullUsd
      : PROFILE_ACTOR.events.profileBasicUsd;
  return PROFILE_ACTOR.events.actorStartUsd + per * Math.max(1, count);
};

const estimateCompanyCharge = (count = 1) =>
  COMPANY_ACTOR.actorStartUsd +
  COMPANY_ACTOR.approxPerCompanyUsd * Math.max(1, count);

/**
 * @returns enrichment patch result
 */
const enrichApify = async ({
  identity,
  missingFields,
  credential,
  workspaceId,
  cacheTtlMs,
  allowLive = false,
  fetchImpl = null,
  fixtureProfile = null,
  fixtureCompany = null,
  profileDepth = "basic",
  billingMode = "free",
  remainingChargeUsd = null,
  signal = null,
  lookupSession = null,
} = {}) => {
  const missing = missingFields || [];
  const depth = String(profileDepth || "basic").toLowerCase() === "full" ? "full" : "basic";
  const needsPerson = missing.some((f) =>
    /^(author\.(name|headline|company|location|profileUrl)|company\.linkedinUrl)$/.test(f)
  );
  const needsCompany = missing.some(
    (f) =>
      f.startsWith("company.") ||
      f === "contact.phone" ||
      f === "author.company"
  );

  let patch = {};
  let fieldMeta = {};
  let lookups = 0;
  let estimatedChargeUsd = 0;
  const statuses = [];
  const statsBefore = lookupSession?.stats?.() || null;

  if (needsPerson) {
    if (!personLookupAllowed(identity) || !identity.personLinkedInUrl) {
      statuses.push({
        kind: "person",
        status: "unresolved",
        reason: "linkedin_profile_url_required",
      });
    } else {
      const keyParts = {
        workspaceId,
        provider: "apify",
        kind: "profile",
        identityKey: identity.personLinkedInUrl,
        fieldsKey: `depth:${depth}`,
      };
      let profile = null;
      if (lookupSession) {
        profile = await lookupSession.getProfile(identity.personLinkedInUrl, {
          fixtureProfile,
        });
      } else {
      const cached = await getCachedDurable(keyParts);
      profile = cached;
      if (!profile && fixtureProfile) {
        profile = fixtureProfile;
        await setCachedDurable(keyParts, profile, cacheTtlMs);
      } else if (!profile && allowLive) {
        const charge = estimateProfileCharge(depth, 1);
        if (
          remainingChargeUsd != null &&
          Number.isFinite(remainingChargeUsd) &&
          remainingChargeUsd < charge
        ) {
          statuses.push({
            kind: "person",
            status: "skipped",
            reason: "apify_budget_exhausted",
          });
        } else {
          lookups += 1;
          estimatedChargeUsd += charge;
          const collected = await runEnrichmentActor({
            credential,
            actorId: PROFILE_ACTOR.id,
            input: {
              mode: PROFILE_ACTOR.modes.profileDetail,
              profileUrls: [identity.personLinkedInUrl],
              profileDepth: depth,
              maxPosts: 1,
            },
            maxItems: 3,
            maxTotalChargeUsd: remainingChargeUsd != null ? remainingChargeUsd : charge * 2,
            memoryMbytes: 1024,
            fetchImpl,
            signal,
            softFailOnActorError: true,
          });
          if (!collected.actorFailed) {
            profile =
              (collected.items || []).find(
                (r) =>
                  r &&
                  (r.source === "profile-detail" ||
                    r.headline != null ||
                    r.publicIdentifier ||
                    r.profileId)
              ) || collected.items?.[0] || null;
            if (profile) await setCachedDurable(keyParts, profile, cacheTtlMs);
          } else {
            statuses.push({
              kind: "person",
              status: "unmatched",
              reason: "profile_actor_failed",
              detail: collected.failureReason || null,
            });
          }
        }
        } else if (!profile && !allowLive) {
          statuses.push({
            kind: "person",
            status: "skipped",
            reason: "live_apify_disabled",
          });
        }
      }

      if (profile) {
        const mapped = mapProfile(profile, identity.personLinkedInUrl);
        if (mapped.status === "identity_mismatch") {
          statuses.push({ kind: "person", status: "unmatched", reason: "identity_mismatch" });
        } else {
          patch = { ...patch, ...mapped.patch };
          fieldMeta = { ...fieldMeta, ...mapped.fieldMeta };
          statuses.push({ kind: "person", status: mapped.status || "matched" });
        }
      } else if (!statuses.some((s) => s.kind === "person")) {
        const reason =
          lookupSession && identity.personLinkedInUrl
            ? "batch_attempted_or_no_provider_result"
            : "no_provider_result";
        statuses.push({ kind: "person", status: "unmatched", reason });
      }
    }
  }

  const stillNeedCompany = missing.filter(
    (f) =>
      (f.startsWith("company.") || f === "contact.phone" || f === "author.company") &&
      patch[f] == null
  );
  if (stillNeedCompany.length && needsCompany) {
    // Prefer company LinkedIn discovered from the profile in this same pass.
    const identityKey =
      identity.companyLinkedInUrl ||
      asString(patch["company.linkedinUrl"]) ||
      identity.domain ||
      identity.companyWebsite ||
      "";
    if (!COMPANY_ACTOR.implemented) {
      statuses.push({
        kind: "company",
        status: "gated",
        reason: "company_actor_not_verified",
      });
    } else if (!identityKey) {
      statuses.push({
        kind: "company",
        status: "unresolved",
        reason: "company_url_or_domain_required",
      });
    } else {
      const keyParts = {
        workspaceId,
        provider: "apify",
        kind: "company",
        identityKey: normCompanyKey(identityKey) || identityKey,
        fieldsKey: COMPANY_FIELDS_KEY,
      };
      let company = null;
      if (lookupSession) {
        company = await lookupSession.getCompany(identityKey, { fixtureCompany });
      } else {
      const cached = await getCachedDurable(keyParts);
      company =
        cached && companyIdentitiesMatch(identityKey, cached) ? cached : null;
      if (!company && fixtureCompany) {
        if (companyIdentitiesMatch(identityKey, fixtureCompany)) {
          company = fixtureCompany;
          await setCachedDurable(keyParts, company, cacheTtlMs);
        }
      } else if (!company && allowLive) {
        const charge = estimateCompanyCharge(1);
        if (
          remainingChargeUsd != null &&
          Number.isFinite(remainingChargeUsd) &&
          remainingChargeUsd - estimatedChargeUsd < charge
        ) {
          statuses.push({
            kind: "company",
            status: "skipped",
            reason: "apify_budget_exhausted",
          });
        } else {
          lookups += 1;
          estimatedChargeUsd += charge;
          const companies = [];
          if (identity.companyLinkedInUrl) companies.push(identity.companyLinkedInUrl);
          else if (identity.domain) companies.push(identity.domain);
          else if (identity.companyWebsite) companies.push(identity.companyWebsite);
          const collected = await runEnrichmentActor({
            credential,
            actorId: COMPANY_ACTOR.id,
            input: {
              companies,
              maxItems: 1,
              speedMode: "turbo",
            },
            maxItems: 3,
            maxTotalChargeUsd:
              remainingChargeUsd != null
                ? Math.max(0, remainingChargeUsd - estimatedChargeUsd + charge)
                : charge * 3,
            memoryMbytes: 1024,
            fetchImpl,
            signal,
            softFailOnActorError: true,
          });
          if (collected.actorFailed) {
            statuses.push({
              kind: "company",
              status: "unmatched",
              reason: "company_actor_failed",
              detail: collected.failureReason || null,
            });
          } else {
            company = pickCompanyRow(collected.items, identityKey);
            if (company) await setCachedDurable(keyParts, company, cacheTtlMs);
          }
        }
        } else if (!company && !allowLive) {
          statuses.push({
            kind: "company",
            status: "skipped",
            reason: "live_apify_disabled",
          });
        }
      }

      if (company && companyIdentitiesMatch(identityKey, company)) {
        const mapped = mapCompany(company);
        for (const [k, v] of Object.entries(mapped.patch)) {
          if (patch[k] == null) patch[k] = v;
        }
        for (const [k, v] of Object.entries(mapped.fieldMeta)) {
          if (fieldMeta[k] == null) fieldMeta[k] = v;
        }
        statuses.push({ kind: "company", status: "matched" });
      } else if (company && !companyIdentitiesMatch(identityKey, company)) {
        statuses.push({
          kind: "company",
          status: "unmatched",
          reason: "identity_mismatch",
        });
      } else if (!statuses.some((s) => s.kind === "company")) {
        const batchHint =
          lookupSession?.stats?.()?.lastCompanyRun ||
          lookupSession?.lastCompanyRun ||
          null;
        const empty =
          batchHint?.emptyDataset === true ||
          (batchHint?.itemCount === 0 && batchHint?.requestedCount > 0);
        statuses.push({
          kind: "company",
          status: "unmatched",
          reason: empty
            ? "company_actor_empty_dataset"
            : lookupSession
              ? "batch_attempted_or_no_provider_result"
              : "no_provider_result",
          detail: empty
            ? "andrew_babo/linkedin-company returned no rows for requested company URLs. Preserve discovery lead; do not retry indefinitely. Residential-proxy suggestions from the Actor are unconfirmed root causes."
            : null,
        });
      }
    }
  }

  if (lookupSession && statsBefore) {
    const after = lookupSession.stats();
    lookups += Math.max(0, (after.actorRuns || 0) - (statsBefore.actorRuns || 0));
    estimatedChargeUsd += Math.max(
      0,
      (after.estimatedChargeUsd || 0) - (statsBefore.estimatedChargeUsd || 0)
    );
  }

  return {
    patch,
    fieldMeta,
    lookups,
    estimatedChargeUsd,
    provider: "apify",
    statuses,
    billingMode,
  };
};

const getApifyEnrichmentUsage = async ({
  credential,
  forceRefresh = false,
  fetchImpl = null,
} = {}) => {
  const token = extractToken(credential);
  if (!token) {
    return {
      available: false,
      connected: false,
      reason: "Select an Apify credential to load usage.",
      free: null,
      paid: null,
      sharedAllowance: true,
      actors: { profile: PROFILE_ACTOR, company: COMPANY_ACTOR },
    };
  }
  const client = createApifyClient({
    token,
    fetchImpl: fetchImpl || fetch,
    actorId: PROFILE_ACTOR.id,
  });
  const usage = await fetchUsageStatus(client, {
    forceRefresh,
    cacheKey: credential?.id || "enrichment-apify",
  });
  return {
    ...usage,
    sharedAllowance: true,
    actors: {
      profile: {
        id: PROFILE_ACTOR.id,
        url: PROFILE_ACTOR.url,
        build: PROFILE_ACTOR.verifiedBuild,
        pricing: PROFILE_ACTOR.events,
        pricingModel: PROFILE_ACTOR.pricingModel,
      },
      company: {
        id: COMPANY_ACTOR.id,
        url: COMPANY_ACTOR.url,
        build: COMPANY_ACTOR.verifiedBuild,
        approxPerCompanyUsd: COMPANY_ACTOR.approxPerCompanyUsd,
        pricingModel: COMPANY_ACTOR.pricingModel,
        note: COMPANY_ACTOR.note,
      },
    },
    note:
      "Shared monthly Apify allowance with LinkedIn, Meta and X Lead Discovery. Profile-basic $0.003, profile-full $0.005, plus actor-start.",
  };
};

const prepareApifyEntitlement = async ({
  credential,
  billingMode = "free",
  fetchImpl = null,
}) => {
  const usage = await getApifyEnrichmentUsage({
    credential,
    forceRefresh: true,
    fetchImpl,
  });
  const gate = assertBillingModeAllowed(usage, billingMode);
  return { usage, gate };
};

module.exports = {
  enrichApify,
  mapProfile,
  mapCompany,
  pickCurrentCompany,
  estimateProfileCharge,
  estimateCompanyCharge,
  getApifyEnrichmentUsage,
  prepareApifyEntitlement,
  extractToken,
  PROFILE_ACTOR,
  COMPANY_ACTOR,
  capability: {
    implemented: true,
    profile: true,
    company: COMPANY_ACTOR.implemented,
    PROFILE_ACTOR,
    COMPANY_ACTOR,
  },
};
