import crypto from "crypto";
import User from "../models/user.model.js";
import PolicyRenewal from "../models/renewal.model.js";

const SRI_LANKA_TZ = "Asia/Colombo";
const WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes replay protection

// Sliding-window in-memory rate limiter per sender (prevents SMS flood/abuse)
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_LIMIT_MAX_REQUESTS = 5;
const senderRequestLog = new Map();

/**
 * Verifies TextBee webhook HMAC-SHA256 signature header.
 * Header format: X-Textbee-Signature: t=<unix_timestamp>,v1=<hex_hmac_sha256>
 * Signed payload: `${t}.${rawBody}`
 *
 * @param {string} rawBody - Exact unparsed request body string
 * @param {string} signatureHeader - Value of X-Textbee-Signature header
 * @param {string} secret - TEXTBEE_WEBHOOK_SECRET from environment
 * @returns {{ valid: boolean, reason?: string }}
 */
export function verifyTextBeeWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret || typeof secret !== "string" || !secret.trim()) {
    return { valid: false, reason: "TEXTBEE_WEBHOOK_SECRET is not configured on the server." };
  }

  if (!signatureHeader || typeof signatureHeader !== "string") {
    return { valid: false, reason: "Missing X-Textbee-Signature header." };
  }

  const parts = {};
  for (const segment of signatureHeader.split(",")) {
    const idx = segment.indexOf("=");
    if (idx > 0) {
      const k = segment.slice(0, idx).trim();
      const v = segment.slice(idx + 1).trim();
      parts[k] = v;
    }
  }

  const timestamp = parseInt(parts.t, 10);
  const providedSig = parts.v1 || "";

  if (!Number.isFinite(timestamp) || !providedSig) {
    return { valid: false, reason: "Malformed X-Textbee-Signature header." };
  }

  // Replay protection: reject timestamps older or newer than 5 minutes
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    return { valid: false, reason: "Webhook signature timestamp expired." };
  }

  const signedPayload = `${timestamp}.${rawBody || ""}`;
  const expectedSig = crypto
    .createHmac("sha256", secret.trim())
    .update(signedPayload)
    .digest("hex");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");

  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "Webhook signature mismatch." };
  }

  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: "Webhook signature mismatch." };
  }

  return { valid: true };
}

/**
 * Checks per-sender sliding-window rate limit.
 * @param {string} normalizedPhone
 * @returns {{ allowed: boolean, retryAfterSeconds?: number }}
 */
export function checkSenderRateLimit(normalizedPhone) {
  const now = Date.now();
  const timestamps = (senderRequestLog.get(normalizedPhone) || []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS
  );

  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = timestamps[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000));
    senderRequestLog.set(normalizedPhone, timestamps);
    return { allowed: false, retryAfterSeconds };
  }

  timestamps.push(now);
  senderRequestLog.set(normalizedPhone, timestamps);
  return { allowed: true };
}

/**
 * Resets rate limit tracking (used in automated tests).
 */
export function clearRateLimitStore() {
  senderRequestLog.clear();
}

/**
 * Safely normalizes a Sri Lankan vehicle registration number or policy number for matching.
 * Preserves all alphanumeric characters (including province prefixes like WP, SP, CP, etc.)
 * while removing case, extra whitespace, and hyphens.
 *
 * Examples:
 *  - "WP CAB-1234"  -> "WPCAB1234"
 *  - "wp cab 1234"  -> "WPCAB1234"
 *  - "CAB-1234"     -> "CAB1234"
 *  - "SAN 14524965" -> "SAN14524965"
 *  - "226-0537"     -> "2260537"
 */
export function normalizeIdentifier(rawValue) {
  if (!rawValue || typeof rawValue !== "string") return "";
  return rawValue
    .trim()
    .toUpperCase()
    .replace(/[\s\-_]+/g, "");
}

/**
 * Early privacy filter and command parser.
 * ONLY processes messages starting with the SANASA keyword.
 * Any unrelated personal SMS is immediately ignored without touching the database.
 *
 * @param {string} rawMessage
 * @returns {{
 *   isSanasaCommand: boolean,
 *   isValidFormat: boolean,
 *   rawQuery?: string,
 *   normalizedQuery?: string,
 *   queryHint?: "policy" | "vehicle"
 * }}
 */
export function parseSanasaCommand(rawMessage) {
  if (!rawMessage || typeof rawMessage !== "string") {
    return { isSanasaCommand: false, isValidFormat: false };
  }

  const trimmed = rawMessage.trim();

  // Must start strictly with the standalone keyword SANASA (case-insensitive)
  if (!/^SANASA(?:\s|$)/i.test(trimmed)) {
    return { isSanasaCommand: false, isValidFormat: false };
  }

  // Extract everything after "SANASA"
  const remainder = trimmed.replace(/^SANASA\s*/i, "").trim();
  if (!remainder) {
    return { isSanasaCommand: true, isValidFormat: false };
  }

  // Allow only alphanumeric, spaces, and hyphens; reject overly long or suspicious strings
  if (!/^[A-Za-z0-9\s\-]{4,30}$/.test(remainder)) {
    return { isSanasaCommand: true, isValidFormat: false };
  }

  // Limit to at most 3 whitespace-separated tokens (e.g., "WP CAB 1234" or "WP CAB-1234" or "POL123456")
  const tokens = remainder.split(/\s+/).filter(Boolean);
  if (tokens.length > 3) {
    return { isSanasaCommand: true, isValidFormat: false };
  }

  const normalizedQuery = normalizeIdentifier(remainder);
  if (normalizedQuery.length < 4 || !/\d/.test(normalizedQuery)) {
    return { isSanasaCommand: true, isValidFormat: false };
  }

  const queryHint = /^(POL|SAN)\d+/i.test(normalizedQuery) ? "policy" : "vehicle";

  return {
    isSanasaCommand: true,
    isValidFormat: true,
    rawQuery: remainder.replace(/\s+/g, " "),
    normalizedQuery,
    queryHint,
  };
}

/**
 * Formats a Date into YYYY-MM-DD in Asia/Colombo timezone for accurate Sri Lankan date comparison.
 */
function toColomboYMD(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SRI_LANKA_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

/**
 * Formats a Date into DD-MM-YYYY in Asia/Colombo timezone for SMS replies.
 */
export function formatColomboDate(dateInput) {
  const ymd = toColomboYMD(dateInput);
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-");
  return `${d}-${m}-${y}`;
}

/**
 * Determines the actual insurance status for a matched (user, vehicle) pair
 * using existing MongoDB User, Vehicle, and PolicyRenewal business rules in Asia/Colombo time.
 */
async function evaluateInsuranceStatus(user, vehicle, referenceDate = new Date()) {
  const userStatus = String(user.status || "").trim().toLowerCase();
  const vehicleStatus = String(vehicle.status || "").trim().toLowerCase();

  // Fetch latest renewal records for this vehicle/policy if any exist
  const renewals = await PolicyRenewal.find(
    {
      $or: [
        { policyNumber: vehicle.policyNumber },
        { vehiclePlate: vehicle.numberPlate, nic: user.nic },
      ],
    },
    { status: 1, currentExpiryDate: 1, newExpiryDate: 1, createdAt: 1 }
  )
    .sort({ createdAt: -1 })
    .lean();

  const latestPaidRenewal = renewals.find((r) => r.status === "Fully_Paid" && r.newExpiryDate);
  const latestRenewal = renewals[0] || null;

  // Determine effective expiry date (take latest valid date between vehicle.policyExpiryDate and paid renewal)
  let effectiveExpiryDate = vehicle.policyExpiryDate ? new Date(vehicle.policyExpiryDate) : null;
  if (effectiveExpiryDate && Number.isNaN(effectiveExpiryDate.getTime())) {
    effectiveExpiryDate = null;
  }

  if (latestPaidRenewal?.newExpiryDate) {
    const renewalExp = new Date(latestPaidRenewal.newExpiryDate);
    if (!Number.isNaN(renewalExp.getTime())) {
      if (!effectiveExpiryDate || renewalExp > effectiveExpiryDate) {
        effectiveExpiryDate = renewalExp;
      }
    }
  }

  // 1. Cancelled / Suspended / Inactive / Rejected checks
  if (
    userStatus === "cancelled" ||
    vehicleStatus === "cancelled" ||
    (latestRenewal && latestRenewal.status === "Cancelled" && !latestPaidRenewal)
  ) {
    return { status: "CANCELLED", validUntil: formatColomboDate(effectiveExpiryDate) };
  }

  if (userStatus === "suspended" || vehicleStatus === "suspended") {
    return { status: "SUSPENDED", validUntil: formatColomboDate(effectiveExpiryDate) };
  }

  if (
    userStatus === "inactive" ||
    vehicleStatus === "inactive" ||
    userStatus === "rejected" ||
    vehicleStatus === "rejected"
  ) {
    return { status: "INACTIVE", validUntil: formatColomboDate(effectiveExpiryDate) };
  }

  // 2. Pending approval check
  if (userStatus === "pending" || vehicleStatus === "pending") {
    return { status: "PENDING", validUntil: formatColomboDate(effectiveExpiryDate) };
  }

  // 3. Expiry date verification using Sri Lanka (Asia/Colombo) date
  if (effectiveExpiryDate) {
    const todayColombo = toColomboYMD(referenceDate);
    const expiryColombo = toColomboYMD(effectiveExpiryDate);
    if (todayColombo && expiryColombo && todayColombo > expiryColombo) {
      return { status: "EXPIRED", validUntil: formatColomboDate(effectiveExpiryDate) };
    }
  }

  // 4. Active check (must be explicitly Approved/Active on user, and vehicle not rejected/pending)
  const isUserActive = userStatus === "approved" || userStatus === "active";
  const isVehicleActive = !vehicleStatus || vehicleStatus === "approved" || vehicleStatus === "active";

  if (isUserActive && isVehicleActive) {
    return { status: "ACTIVE", validUntil: formatColomboDate(effectiveExpiryDate) };
  }

  return { status: "INACTIVE", validUntil: formatColomboDate(effectiveExpiryDate) };
}

/**
 * Searches MongoDB users & vehicles safely using normalized comparison
 * without modifying stored vehicle/policy records.
 *
 * @param {{ normalizedQuery: string, rawQuery: string, queryHint: "policy" | "vehicle" }} parsedCommand
 * @param {Date} [referenceDate]
 */
export async function verifyVehicleInsurance(parsedCommand, referenceDate = new Date()) {
  const { normalizedQuery } = parsedCommand;

  // Fetch only minimal non-sensitive fields required for verification
  const users = await User.find(
    { "vehicles.0": { $exists: true } },
    {
      nic: 1,
      status: 1,
      "vehicles.numberPlate": 1,
      "vehicles.policyNumber": 1,
      "vehicles.status": 1,
      "vehicles.policyExpiryDate": 1,
      "vehicles.renewalCycle": 1,
    }
  ).lean();

  const matches = [];
  const seenKeys = new Set();

  for (const user of users) {
    for (const vehicle of user.vehicles || []) {
      const normPlate = normalizeIdentifier(vehicle.numberPlate);
      const normPolicy = normalizeIdentifier(vehicle.policyNumber);

      if (normPlate === normalizedQuery || normPolicy === normalizedQuery) {
        const dedupVehicleKey = `${user._id}_${normPlate}_${normPolicy}`;
        if (!seenKeys.has(dedupVehicleKey)) {
          seenKeys.add(dedupVehicleKey);
          matches.push({ user, vehicle, matchedBy: normPolicy === normalizedQuery ? "policy" : "vehicle" });
        }
      }
    }
  }

  if (matches.length === 0) {
    return { status: "NOT_FOUND" };
  }

  if (matches.length > 1) {
    return { status: "AMBIGUOUS", matchCount: matches.length };
  }

  const { user, vehicle, matchedBy } = matches[0];
  const evaluation = await evaluateInsuranceStatus(user, vehicle, referenceDate);

  return {
    status: evaluation.status,
    vehicleNumber: vehicle.numberPlate,
    validUntil: evaluation.validUntil || "",
    matchedBy,
  };
}

/**
 * Formats a concise, privacy-safe SMS reply (never exposes NIC, address, name, or documents).
 */
export function formatVerificationReply(result) {
  switch (result.status) {
    case "ACTIVE": {
      const validLine = result.validUntil ? `\nValid Until: ${result.validUntil}` : "";
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: ACTIVE" + validLine,
        "Your vehicle insurance is currently active.",
      ].join("\n");
    }

    case "EXPIRED":
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: EXPIRED",
        "Your insurance policy has expired.",
        "Please contact your nearest SANASA branch.",
      ].join("\n");

    case "INACTIVE":
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: INACTIVE",
        "This insurance policy is currently inactive.",
        "Please contact SANASA for further information.",
      ].join("\n");

    case "CANCELLED":
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: CANCELLED",
        "This insurance policy has been cancelled.",
        "Please contact SANASA for further information.",
      ].join("\n");

    case "SUSPENDED":
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: SUSPENDED",
        "This insurance policy is currently suspended.",
        "Please contact SANASA for further information.",
      ].join("\n");

    case "PENDING":
      return [
        "SANASA INSURANCE",
        `Vehicle No: ${result.vehicleNumber}`,
        "Policy Status: PENDING",
        "Your insurance policy verification is currently pending.",
        "Please contact your nearest SANASA branch.",
      ].join("\n");

    case "AMBIGUOUS":
      return [
        "SANASA INSURANCE",
        "Multiple vehicles matched your request.",
        "Please send the full registration number (e.g. SANASA WP CAB-1234) or policy number.",
      ].join("\n");

    case "INVALID_FORMAT":
      return [
        "SANASA INSURANCE",
        "Invalid SMS format.",
        "Send:",
        "SANASA WP CAB-1234",
        "Or:",
        "SANASA CAB-1234",
        "Or:",
        "SANASA POL123456",
      ].join("\n");

    case "NOT_FOUND":
    default:
      return [
        "SANASA INSURANCE",
        "We could not find an insurance policy matching your request.",
        "Please check your vehicle number or policy number and try again.",
      ].join("\n");
  }
}

