/**
 * Path helpers for enrichment merge / missing-field detection.
 */

const getPath = (obj, pathText) => {
  if (obj == null || pathText == null) return undefined;
  let cur = obj;
  for (const part of String(pathText).split(".")) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
};

const isEmptyValue = (value) => {
  if (value == null) return true;
  if (typeof value === "string") return !value.trim();
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    return Object.values(value).every((v) => v == null || v === "");
  }
  return false;
};

const setPath = (obj, pathText, value) => {
  const parts = String(pathText).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (cur[key] == null || typeof cur[key] !== "object" || Array.isArray(cur[key])) {
      cur[key] = {};
    }
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
};

/**
 * Deep-clone a plain JSON-ish object.
 */
const cloneJson = (value) => {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
};

module.exports = {
  getPath,
  setPath,
  isEmptyValue,
  cloneJson,
};
