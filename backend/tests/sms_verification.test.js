/**
 * Automated Test Suite for SANASA SMS-Based Vehicle Insurance Verification System
 *
 * Tests all 10 required scenarios + security/HMAC/replay/timezone/deduplication:
 *  - Test 1: Old Sri Lankan Vehicle Number with Province Prefix (e.g. SANASA WP-KT-8899 / SANASA WP KT 8899)
 *  - Test 2: New Vehicle Number Without Province Prefix (e.g. SANASA CBH-3202 / SANASA cbh 3202)
 *  - Test 3: Policy Number (e.g. SANASA SAN45678765 / SANASA SAN 14524965)
 *  - Test 4: Expired Policy (using Asia/Colombo date comparison)
 *  - Test 5: Invalid / Non-Existing Vehicle Number (NOT_FOUND)
 *  - Test 6: Personal SMS ("Hello") -> Ignored, no DB query, no reply
 *  - Test 7: Bank OTP ("OTP 123456") -> Ignored, no DB query, no reply
 *  - Test 8: Invalid SANASA Command ("SANASA") -> Format instructions
 *  - Test 9: Duplicate SMS Webhook (same idempotencyKey) -> Processed once, 1 reply
 *  - Test 10: Signature Security (valid HMAC passes, invalid/missing/expired timestamp returns 401)
 *
 * Safe development-only script: intercepts outgoing TextBee fetch by default so no real SMS is sent.
 */

import dotenv from "dotenv";
dotenv.config();

import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import smsRouter from "../src/routes/sms.routes.js";
import SmsLog from "../src/models/sms_log.model.js";
import {
  verifyTextBeeWebhookSignature,
  parseSanasaCommand,
  normalizeIdentifier,
  verifyVehicleInsurance,
  formatVerificationReply,
  clearRateLimitStore,
} from "../src/services/smsVerificationService.js";

const TEST_SECRET = "test_textbee_webhook_secret_sanasa_2026";
process.env.TEXTBEE_WEBHOOK_SECRET = TEST_SECRET;

function signPayload(rawBody, secret = TEST_SECRET, timestampOverride = null) {
  const t = timestampOverride ?? Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL: ${name}`);
      console.error(`        ${err.message}`);
      failed++;
    }
  }

  console.log("\n=== SANASA SMS Verification Test Suite ===\n");

  // Connect to MongoDB
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 20000 });

  // Intercept outgoing TextBee send-sms calls during test run so no real SMS charges occur
  const sentSmsCalls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes("api.textbee.dev/api/v1/gateway/send-sms")) {
      const body = JSON.parse(options.body || "{}");
      sentSmsCalls.push(body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: { smsBatchId: `mock_batch_${Date.now()}` } }),
      };
    }
    return originalFetch(url, options);
  };

  // Spin up an isolated Express test server with rawBody capture identical to index.js
  const app = express();
  app.use(
    express.json({
      verify: (req, res, buf) => {
        if (buf && buf.length > 0) req.rawBody = buf.toString("utf8");
      },
    })
  );
  app.use("/api/sms", smsRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function postIncoming(payloadObj, sigOverride = undefined) {
    const rawBody = JSON.stringify(payloadObj);
    const sig = sigOverride === undefined ? signPayload(rawBody) : sigOverride;
    const headers = { "Content-Type": "application/json" };
    if (sig !== null) headers["X-Textbee-Signature"] = sig;
    const res = await originalFetch(`${baseUrl}/api/sms/incoming`, {
      method: "POST",
      headers,
      body: rawBody,
    });
    const json = await res.json();
    return { status: res.status, body: json };
  }

  const testDedupKeys = [];

  try {
    // Unit tests: Normalization & Signature
    await test("Normalization handles case, spaces, hyphens, and province prefixes safely", async () => {
      assert.equal(normalizeIdentifier("WP CAB-1234"), "WPCAB1234");
      assert.equal(normalizeIdentifier("wp cab 1234"), "WPCAB1234");
      assert.equal(normalizeIdentifier("CAB-1234"), "CAB1234");
      assert.equal(normalizeIdentifier("CAB 1234"), "CAB1234");
      assert.equal(normalizeIdentifier("SAN 14524965"), "SAN14524965");
      assert.notEqual(normalizeIdentifier("WP CAB-1234"), normalizeIdentifier("SP CAB-1234"));
    });

    await test("Test 10 (Security): Missing, invalid, and expired HMAC signatures are rejected with 401", async () => {
      const payload = {
        webhookEvent: "MESSAGE_RECEIVED",
        sender: "+94771234567",
        message: "SANASA CBH-3202",
        smsId: "sec_test_1",
      };
      const noSig = await postIncoming(payload, null);
      assert.equal(noSig.status, 401);

      const badSig = await postIncoming(payload, "t=1700000000,v1=deadbeef");
      assert.equal(badSig.status, 401);

      const oldTs = Math.floor(Date.now() / 1000) - 600;
      const expiredSig = signPayload(JSON.stringify(payload), TEST_SECRET, oldTs);
      const expiredRes = await postIncoming(payload, expiredSig);
      assert.equal(expiredRes.status, 401);

      // Ensure valid signature passes unit verifier
      const validCheck = verifyTextBeeWebhookSignature(
        JSON.stringify(payload),
        signPayload(JSON.stringify(payload)),
        TEST_SECRET
      );
      assert.equal(validCheck.valid, true);
    });

    await test("Test 1: Old Vehicle Number with Province Prefix (SANASA WP KT 8899 -> WP-KT-8899)", async () => {
      const parsed = parseSanasaCommand("SANASA wp kt 8899");
      assert.equal(parsed.isSanasaCommand, true);
      assert.equal(parsed.isValidFormat, true);
      const result = await verifyVehicleInsurance(parsed);
      assert.equal(result.status, "ACTIVE");
      assert.equal(result.vehicleNumber, "WP-KT-8899");
      const reply = formatVerificationReply(result);
      assert.ok(reply.includes("Vehicle No: WP-KT-8899"));
      assert.ok(reply.includes("Policy Status: ACTIVE"));
    });

    await test("Test 2: New Vehicle Number Without Province Prefix (SANASA cbh 3202 -> CBH-3202)", async () => {
      const parsed = parseSanasaCommand("SANASA cbh 3202");
      assert.equal(parsed.isSanasaCommand, true);
      assert.equal(parsed.isValidFormat, true);
      const result = await verifyVehicleInsurance(parsed);
      assert.equal(result.status, "ACTIVE");
      assert.equal(result.vehicleNumber, "CBH-3202");
      assert.equal(result.validUntil, "20-11-2027");
      const reply = formatVerificationReply(result);
      assert.ok(reply.includes("Valid Until: 20-11-2027"));
    });

    await test("Test 3: Policy Number Lookup (SANASA SAN45678765)", async () => {
      const parsed = parseSanasaCommand("SANASA SAN45678765");
      assert.equal(parsed.queryHint, "policy");
      const result = await verifyVehicleInsurance(parsed);
      assert.equal(result.status, "ACTIVE");
      assert.equal(result.vehicleNumber, "CBH-3202");
      assert.equal(result.matchedBy, "policy");
    });

    await test("Test 4: Expired Policy Detection in Asia/Colombo Timezone", async () => {
      const parsed = parseSanasaCommand("SANASA CBH-3202");
      // Simulate a future date after CBH-3202's 2027-11-20 expiry date
      const futureDate = new Date("2028-01-15T10:00:00+05:30");
      const result = await verifyVehicleInsurance(parsed, futureDate);
      assert.equal(result.status, "EXPIRED");
      const reply = formatVerificationReply(result);
      assert.ok(reply.includes("Policy Status: EXPIRED"));
      assert.ok(reply.includes("Please contact your nearest SANASA branch."));
    });

    await test("Test 5: Non-Existing Vehicle Number returns NOT_FOUND", async () => {
      const parsed = parseSanasaCommand("SANASA WP ZZZ-9999");
      const result = await verifyVehicleInsurance(parsed);
      assert.equal(result.status, "NOT_FOUND");
      const reply = formatVerificationReply(result);
      assert.ok(reply.includes("We could not find an insurance policy matching your request."));
    });

    await test("Test 6: Personal SMS ('Hello') is ignored with zero replies", async () => {
      const before = sentSmsCalls.length;
      const res = await postIncoming({
        webhookEvent: "MESSAGE_RECEIVED",
        sender: "+94771234567",
        message: "Hello, how are you?",
        smsId: "personal_sms_1",
        idempotencyKey: "personal_key_1",
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.ignored, true);
      assert.equal(sentSmsCalls.length, before);
    });

    await test("Test 7: Bank OTP ('OTP 123456') is ignored with zero replies", async () => {
      const before = sentSmsCalls.length;
      const res = await postIncoming({
        webhookEvent: "MESSAGE_RECEIVED",
        sender: "+94771234567",
        message: "OTP 123456 is your bank verification code",
        smsId: "bank_otp_1",
        idempotencyKey: "bank_otp_key_1",
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.ignored, true);
      assert.equal(sentSmsCalls.length, before);
    });

    await test("Test 8: Invalid SANASA Command ('SANASA') replies with format instructions", async () => {
      clearRateLimitStore();
      const key = `test_invalid_cmd_${Date.now()}`;
      testDedupKeys.push(`sms_verify_${key}`);
      const before = sentSmsCalls.length;

      const res = await postIncoming({
        webhookEvent: "MESSAGE_RECEIVED",
        sender: "+94771112222",
        message: "SANASA",
        smsId: `sms_${key}`,
        idempotencyKey: key,
      });

      assert.equal(res.status, 200);
      assert.equal(res.body.processed, true);
      assert.equal(res.body.status, "INVALID_FORMAT");
      assert.equal(sentSmsCalls.length, before + 1);
      assert.ok(sentSmsCalls[sentSmsCalls.length - 1].message.includes("Invalid SMS format."));
    });

    await test("Test 9: Duplicate Webhook with same idempotencyKey sends ONLY ONE SMS reply", async () => {
      clearRateLimitStore();
      const key = `test_dup_${Date.now()}`;
      testDedupKeys.push(`sms_verify_${key}`);
      const payload = {
        webhookEvent: "MESSAGE_RECEIVED",
        sender: "+94773334444",
        message: "SANASA CBH-3202",
        smsId: `sms_${key}`,
        idempotencyKey: key,
      };

      const before = sentSmsCalls.length;
      const first = await postIncoming(payload);
      assert.equal(first.status, 200);
      assert.equal(first.body.processed, true);
      assert.equal(first.body.status, "ACTIVE");
      assert.equal(sentSmsCalls.length, before + 1);

      // Re-deliver identical webhook
      const second = await postIncoming(payload);
      assert.equal(second.status, 200);
      assert.equal(second.body.duplicate, true);
      assert.equal(sentSmsCalls.length, before + 1); // Still only 1 SMS sent!
    });
  } finally {
    // Clean up test SmsLog entries so production DB stays spotless
    if (testDedupKeys.length > 0) {
      await SmsLog.deleteMany({ idempotencyKey: { $in: testDedupKeys } });
    }
    global.fetch = originalFetch;
    server.close();
    await mongoose.disconnect();
  }

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});

