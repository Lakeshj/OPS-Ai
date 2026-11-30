/**
 * Map Apify LinkedIn post scraper dataset items → common lead schema rows.
 * Supports scrapeforge/linkedin-all-in-one output and legacy curious_coder shapes.
 * Never fabricates missing fields.
 *
 * Provider capability (verified from Actor docs — post-search / post-detail):
 *   author: id, name, url, avatar  (NO headline / company / location)
 * profile-detail (separate paid mode, not used here) supplies headline,
 * location, and currentPosition.companyName — deferred to enrichment (M13).
 */

const {
  isCompanyLinkedInUrl,
  extractCompanyFromHeadline,
  normalizeLocationValue,
} = require("../normalize");

const asString = (value) => {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
};

const asNumber = (value) => {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const mapApifyItem = (raw) => {
  if (!raw || typeof raw !== "object") return null;

  // scrapeforge post rows use author{} + engagement{}; ignore reaction/profile rows.
  const source = asString(raw.source);
  if (
    source &&
    source !== "post-search" &&
    source !== "post-detail" &&
    source !== "profile-posts" &&
    source !== "company-posts" &&
    source !== "group-posts"
  ) {
    return null;
  }

  const authorObj =
    raw.author && typeof raw.author === "object" ? raw.author : null;
  const engObj =
    raw.engagement && typeof raw.engagement === "object" ? raw.engagement : null;

  const authorName =
    asString(raw.authorFullName) ||
    asString(raw.authorName) ||
    asString(authorObj?.name) ||
    (authorObj
      ? [authorObj.firstName, authorObj.lastName].filter(Boolean).join(" ")
      : null) ||
    null;

  const profileUrl = asString(raw.authorProfileUrl || authorObj?.url);
  const headline = asString(
    raw.authorHeadline ||
      raw.authorTitle ||
      authorObj?.occupation ||
      authorObj?.position ||
      authorObj?.headline ||
      authorObj?.title
  );

  let companyName = asString(
    raw.authorCompany ||
      authorObj?.company ||
      authorObj?.companyName ||
      extractCompanyFromHeadline(headline)
  );
  // Genuine company-page authors: organisation name is the author name.
  if (!companyName && isCompanyLinkedInUrl(profileUrl) && authorName) {
    companyName = authorName;
  }

  const author =
    authorName || profileUrl || authorObj
      ? {
          name: authorName,
          headline,
          profileUrl,
          company: companyName,
          location: normalizeLocationValue(
            authorObj?.location ||
              authorObj?.geoLocation ||
              raw.authorLocation ||
              raw.location
          ),
        }
      : null;

  const companyObj =
    raw.company && typeof raw.company === "object" ? raw.company : null;
  const companyWebsite = asString(
    companyObj?.website || raw.companyWebsite || raw.website
  );
  let companyLinkedInUrl = asString(
    companyObj?.linkedinUrl ||
      companyObj?.url ||
      raw.companyLinkedInUrl ||
      raw.companyUrl ||
      raw.authorCompanyUrl
  );
  // When the post author is a company page, that URL is the company LinkedIn URL.
  if (!companyLinkedInUrl && isCompanyLinkedInUrl(profileUrl)) {
    companyLinkedInUrl = profileUrl;
  }
  // Never map personal /in/ URLs into company.linkedinUrl.
  if (companyLinkedInUrl && /linkedin\.com\/in\//i.test(companyLinkedInUrl)) {
    companyLinkedInUrl = null;
  }

  const company =
    companyWebsite ||
    companyLinkedInUrl ||
    companyObj?.industry ||
    raw.companyIndustry ||
    raw.industry ||
    companyObj?.employeeSize ||
    companyObj?.staffCount ||
    raw.companySize ||
    companyObj?.foundedYear ||
    raw.foundedYear ||
    companyObj?.annualTurnover ||
    companyObj?.description ||
    raw.companyDescription
      ? {
          website: companyWebsite,
          linkedinUrl: companyLinkedInUrl,
          industry: asString(
            companyObj?.industry || raw.companyIndustry || raw.industry
          ),
          employeeSize: asString(
            companyObj?.employeeSize ||
              companyObj?.staffCount ||
              companyObj?.companySize ||
              raw.companySize ||
              raw.employeeSize
          ),
          foundedYear: asString(
            companyObj?.foundedYear || companyObj?.founded || raw.foundedYear
          ),
          annualTurnover: asString(
            companyObj?.annualTurnover || companyObj?.revenue || raw.revenue
          ),
          description: asString(
            companyObj?.description || raw.companyDescription
          ),
        }
      : null;

  const contact = (() => {
    const workEmail = asString(
      raw.contact?.workEmail ||
        raw.workEmail ||
        raw.businessEmail ||
        raw.companyEmail
    );
    const phone = asString(
      raw.contact?.phone ||
        raw.workPhone ||
        raw.businessPhone ||
        raw.companyPhone
    );
    if (!workEmail && !phone) return null;
    return { workEmail, phone };
  })();

  const likes = asNumber(
    engObj?.likes ??
      raw.likeCount ??
      raw.numLikes ??
      raw.likes ??
      raw.socialDetail?.totalSocialActivityCounts?.numLikes
  );
  const comments = asNumber(
    engObj?.comments ??
      raw.commentCount ??
      raw.numComments ??
      raw.comments ??
      raw.socialDetail?.totalSocialActivityCounts?.numComments
  );
  const reposts = asNumber(
    engObj?.shares ??
      engObj?.reposts ??
      raw.repostCount ??
      raw.shareCount ??
      raw.numShares ??
      raw.reposts ??
      raw.socialDetail?.totalSocialActivityCounts?.numShares
  );
  const hasEngagement = [likes, comments, reposts].some((v) => v != null);

  const content = asString(raw.content || raw.text || raw.commentary);
  const publishedAt =
    asString(raw.postedAt) ||
    asString(raw.postedAtISO) ||
    (raw.postedTimestamp
      ? new Date(Number(raw.postedTimestamp)).toISOString()
      : raw.postedAtTimestamp
        ? new Date(Number(raw.postedAtTimestamp)).toISOString()
        : null);

  const sourcePostId = asString(
    raw.postId || raw.urn || raw.id || raw.activityId
  );
  const sourcePostUrl = asString(
    raw.url || raw.postUrl || raw.linkedinUrl
  );

  // Skip empty non-post payloads.
  if (!sourcePostId && !sourcePostUrl && !content) return null;

  return {
    sourcePostId,
    sourcePostUrl,
    content,
    contentKind: content ? "full" : "missing",
    publishedAt,
    publishedAtVerified: Boolean(publishedAt),
    author,
    company,
    contact,
    engagement: hasEngagement ? { likes, comments, reposts } : null,
    _sourceAdapter: "apify_linkedin_all_in_one",
    _fixture: false,
  };
};

const mapApifyItems = (rows) =>
  (Array.isArray(rows) ? rows : []).map(mapApifyItem).filter(Boolean);

module.exports = {
  mapApifyItem,
  mapApifyItems,
};
