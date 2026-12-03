/**
 * Assign persistent leadId + serialNo and apply configurable dedupe (M13.2.8).
 */

const {
  computePostIdentityKey,
  computeCompanyIdentityKey,
  computeRequirementFingerprint,
  computeLeadId,
} = require("./identity");
const {
  upsertLeadRecord,
  findByCompanyIdentity,
  getLeadRecord,
} = require("./store");

/**
 * @param {object[]} items normalized lead json rows
 * @param {object} options
 */
const assignLeadIdentities = async (
  items,
  {
    workspaceId,
    workflowId = "",
    sourcePlatform = "linkedin",
    dedupePolicy = "post",
    /** When company policy sees a new requirement fingerprint → flag, keep one active row */
    companyNewOpportunityMode = "flag_review",
  } = {}
) => {
  const policy = String(dedupePolicy || "post").toLowerCase();
  const rows = Array.isArray(items) ? items : [];
  const out = [];
  const diagnostics = {
    policy,
    inputCount: rows.length,
    newLeads: 0,
    existingLeadsUpdated: 0,
    companyDuplicates: 0,
    postDuplicates: 0,
    unresolvedCompanyIdentity: 0,
    newOpportunityFlags: 0,
    uniqueCompanies: new Set(),
  };

  const seenLeadIds = new Set();

  for (const raw of rows) {
    const row = raw && typeof raw === "object" ? { ...raw } : {};
    const postIdentityKey = computePostIdentityKey(row);
    const companyIdentityKey = computeCompanyIdentityKey(row);
    const requirementFingerprint = computeRequirementFingerprint(row);

    if (companyIdentityKey) diagnostics.uniqueCompanies.add(companyIdentityKey);
    else diagnostics.unresolvedCompanyIdentity += 1;

    let leadId;
    let reviewFlag = null;
    let existingCompany = null;

    if (policy === "company") {
      if (companyIdentityKey) {
        existingCompany = await findByCompanyIdentity({
          workspaceId,
          workflowId,
          companyIdentityKey,
        });
        if (existingCompany) {
          leadId = existingCompany.leadId;
          diagnostics.companyDuplicates += 1;
          if (
            existingCompany.requirementFingerprint &&
            requirementFingerprint &&
            existingCompany.requirementFingerprint !== requirementFingerprint
          ) {
            if (companyNewOpportunityMode === "flag_review") {
              reviewFlag = "new_requirement_same_company";
              diagnostics.newOpportunityFlags += 1;
            }
          }
        } else {
          // Promote prior post-level record to company identity when possible.
          const postLeadId = postIdentityKey
            ? computeLeadId({
                workspaceId,
                sourcePlatform,
                dedupePolicy: "post",
                postIdentityKey,
                companyIdentityKey: null,
              })
            : null;
          const priorPost = postLeadId
            ? await getLeadRecord({ workspaceId, leadId: postLeadId })
            : null;
          if (priorPost) {
            // Keep original leadId/serial; company key is attached on upsert.
            leadId = priorPost.leadId;
          } else {
            leadId = computeLeadId({
              workspaceId,
              sourcePlatform,
              dedupePolicy: "company",
              postIdentityKey,
              companyIdentityKey,
            });
          }
        }
      } else {
        // No verified company → fall back to post identity (do not merge strangers).
        leadId = computeLeadId({
          workspaceId,
          sourcePlatform,
          dedupePolicy: "post",
          postIdentityKey,
          companyIdentityKey: null,
        });
        reviewFlag = "unresolved_company_identity";
      }
    } else {
      leadId = computeLeadId({
        workspaceId,
        sourcePlatform,
        dedupePolicy: "post",
        postIdentityKey,
        companyIdentityKey,
      });
    }

    // Batch-local post dedupe
    if (seenLeadIds.has(leadId)) {
      diagnostics.postDuplicates += 1;
      continue;
    }
    seenLeadIds.add(leadId);

    const prior = await getLeadRecord({ workspaceId, leadId });
    const record = await upsertLeadRecord({
      workspaceId,
      workflowId,
      leadId,
      sourcePlatform,
      dedupePolicy: policy === "company" ? "company" : "post",
      postIdentityKey,
      companyIdentityKey,
      requirementFingerprint,
      sourcePostUrl: row.sourcePostUrl || null,
      sourcePostUrls: [row.sourcePostUrl].filter(Boolean),
      status: "active",
      reviewFlag,
      payload: {
        authorCompany: row.author?.company || null,
        matchedPhrases: row.matchedPhrases || [],
        sourcePostUrl: row.sourcePostUrl || null,
      },
    });

    if (record.isNew) diagnostics.newLeads += 1;
    else diagnostics.existingLeadsUpdated += 1;

    out.push({
      ...row,
      leadId: record.leadId,
      serialNo: record.serialNo,
      postIdentityKey,
      companyIdentityKey,
      requirementFingerprint,
      reviewFlag: reviewFlag || record.reviewFlag || null,
      sourcePostUrls: record.sourcePostUrls,
      _leadRegistry: {
        isNew: record.isNew,
        firstSeenAt: record.firstSeenAt,
        lastSeenAt: record.lastSeenAt,
        dedupePolicy: record.dedupePolicy,
      },
    });
  }

  return {
    items: out,
    diagnostics: {
      ...diagnostics,
      uniqueCompanies: diagnostics.uniqueCompanies.size,
      outputCount: out.length,
    },
  };
};

module.exports = {
  assignLeadIdentities,
};
