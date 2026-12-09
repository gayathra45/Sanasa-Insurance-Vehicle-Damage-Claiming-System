import express from "express";
import SmsLog from "../models/sms_log.model.js";
import SmsSetting from "../models/sms_setting.model.js";
import { sendSms, checkSmsBatchStatus, normalizeSriLankanPhone } from "../services/smsService.js";
import {
  verifyTextBeeWebhookSignature,
  checkSenderRateLimit,
  parseSanasaCommand,
  verifyVehicleInsurance,
  formatVerificationReply
} from "../services/smsVerificationService.js";

const router = express.Router();

/**
 * GET /api/sms/health
 * Checks device credentials and provider connectivity.
 */
router.get("/health", async (req, res) => {
  try {
    const apiKey = process.env.TEXTBEE_API_KEY;
    const deviceId = process.env.TEXTBEE_DEVICE_ID;

    if (!apiKey || !deviceId) {
      return res.status(200).json({
        configured: false,
        message: "TEXTBEE_API_KEY or TEXTBEE_DEVICE_ID missing in backend/.env"
      });
    }

    // Call stats endpoint to test credentials
    try {
      const response = await fetch("https://api.textbee.dev/api/v1/gateway/stats", {
        headers: { "x-api-key": apiKey }
      });
      const data = await response.json();

      return res.json({
        configured: true,
        deviceId,
        statusCode: response.status,
        providerValid: response.ok,
        details: data
      });
    } catch (netErr) {
      return res.json({
        configured: true,
        deviceId,
        providerValid: false,
        error: netErr.message
      });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/sms/test
 * Send a verified test SMS to a specified Sri Lankan phone number.
 */
router.post("/test", async (req, res) => {
  try {
    const { phone, message } = req.body;

    if (!phone) {
      return res.status(400).json({ error: "Phone number is required." });
    }

    const testMessage =
      message ||
      "[SANASA GENERAL INSURANCE]\nSystem Diagnostics: This is an official verified test SMS from your Sanasa Gateway. System is operational.\nHotline: 0725 575 575 | www.sanasainsurance.lk";

    const result = await sendSms({
      phone,
      message: testMessage,
      claimNumber: "TEST-000",
      eventType: "test_sms",
      categoryKey: "reminders",
      recipientType: "General",
      recipientName: "Test Recipient",
      idempotencyKey: `test_${Date.now()}`
    });

    if (!result.success && !result.duplicate) {
      return res.status(400).json({
        success: false,
        error: result.error,
        code: result.code
      });
    }

    return res.json({
      success: true,
      message: "Test SMS queued with TextBee Android Gateway.",
      data: result
    });
  } catch (err) {
    console.error("POST /api/sms/test error:", err);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sms/logs
 * Retrieve paginated SMS audit logs with search/filter options.
 */
router.get("/logs", async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      claimNumber,
      recipientPhone,
      status,
      eventType
    } = req.query;

    const query = {};
    if (claimNumber) query.claimNumber = new RegExp(claimNumber.trim(), "i");
    if (recipientPhone) query.recipientPhone = new RegExp(recipientPhone.trim(), "i");
    if (status) query.status = status;
    if (eventType) query.eventType = eventType;

    const skip = (Number(page) - 1) * Number(limit);

    const [logs, total] = await Promise.all([
      SmsLog.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(Number(limit))
        .lean(),
      SmsLog.countDocuments(query)
    ]);

    return res.json({
      success: true,
      logs,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit))
    });
  } catch (err) {
    console.error("GET /api/sms/logs error:", err);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sms/settings
 * Retrieve SMS notification category toggles and master switch.
 */
router.get("/settings", async (req, res) => {
  try {
    let settings = await SmsSetting.findOne().lean();
    if (!settings) {
      settings = await SmsSetting.create({
        masterSwitch: true,
        categories: {
          claimSubmission: true,
          agentAssignment: true,
          statusUpdates: true,
          documentRequests: true,
          inspection: true,
          decision: true,
          settlement: true,
          reminders: true
        },
        defaultDeviceId: process.env.TEXTBEE_DEVICE_ID || ""
      });
    }

    return res.json({
      success: true,
      settings,
      configuredDeviceId: process.env.TEXTBEE_DEVICE_ID || ""
    });
  } catch (err) {
    console.error("GET /api/sms/settings error:", err);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/sms/settings
 * Update notification category toggles or master kill switch.
 */
router.put("/settings", async (req, res) => {
  try {
    const { masterSwitch, categories, updatedBy } = req.body;

    let settings = await SmsSetting.findOne();
    if (!settings) {
      settings = new SmsSetting();
    }

    if (masterSwitch !== undefined) {
      settings.masterSwitch = Boolean(masterSwitch);
    }

    if (categories && typeof categories === "object") {
      settings.categories = {
        ...settings.categories,
        ...categories
      };
    }

    settings.lastUpdatedBy = updatedBy || "Admin";
    await settings.save();

    return res.json({
      success: true,
      message: "SMS notification settings updated successfully.",
      settings
    });
  } catch (err) {
    console.error("PUT /api/sms/settings error:", err);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sms/status/:smsBatchId
 * Check delivery status of a specific batch ID and synchronize log.
 */
router.get("/status/:smsBatchId", async (req, res) => {
  try {
    const { smsBatchId } = req.params;
    const result = await checkSmsBatchStatus(smsBatchId);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/sms/incoming
 * TextBee incoming SMS webhook receiver for automated SANASA vehicle insurance verification.
 *
 * Security & Privacy guarantees:
 * 1. Verifies TextBee HMAC-SHA256 signature (X-Textbee-Signature: t=<ts>,v1=<sig>)
 * 2. Early-ignores all personal/unrelated SMS not starting with "SANASA" (no DB query, no log, no reply)
 * 3. Validates sender phone number and applies per-sender rate limiting
 * 4. Deduplicates retried webhooks via TextBee idempotencyKey / smsId in SmsLog
 * 5. Never exposes sensitive policyholder data (NIC, address, name, documents) in replies
 */
router.post("/incoming", async (req, res) => {
  try {
    // 1. Verify TextBee webhook HMAC-SHA256 signature
    const webhookSecret = process.env.TEXTBEE_WEBHOOK_SECRET;
    const signatureHeader = req.headers["x-textbee-signature"];
    const rawBody = typeof req.rawBody === "string" ? req.rawBody : JSON.stringify(req.body || {});

    const sigCheck = verifyTextBeeWebhookSignature(rawBody, signatureHeader, webhookSecret);
    if (!sigCheck.valid) {
      return res.status(401).json({
        received: false,
        error: "Unauthorized webhook request."
      });
    }

    const payload = req.body || {};

    // 2. Handle TextBee delivery status callbacks (MESSAGE_DELIVERED / MESSAGE_FAILED / MESSAGE_SENT)
    const webhookEvent = String(payload.webhookEvent || "").toUpperCase();
    if (
      webhookEvent === "MESSAGE_DELIVERED" ||
      webhookEvent === "SMS_DELIVERED" ||
      webhookEvent === "MESSAGE_FAILED" ||
      webhookEvent === "SMS_FAILED" ||
      webhookEvent === "MESSAGE_SENT" ||
      webhookEvent === "SMS_SENT"
    ) {
      const batchId = String(payload.smsBatchId || payload.batchId || "").trim();
      const rawRecipient = String(payload.recipient || payload.to || "").trim();
      const normRec = rawRecipient ? normalizeSriLankanPhone(rawRecipient) : { isValid: false };

      const filter = batchId
        ? { smsBatchId: batchId }
        : normRec.isValid
        ? { recipientPhone: normRec.normalized, status: { $in: ["pending", "sent"] } }
        : null;

      if (filter) {
        const isDelivered = webhookEvent.includes("DELIVERED");
        const isFailed = webhookEvent.includes("FAILED");
        const updateFields = isDelivered
          ? { status: "delivered", deliveredAt: new Date() }
          : isFailed
          ? { status: "failed", errorMessage: String(payload.error || payload.reason || "Device/Carrier delivery failed") }
          : { status: "sent" };

        await SmsLog.findOneAndUpdate(filter, { $set: updateFields }, { sort: { createdAt: -1 } });
      }
      return res.status(200).json({ received: true, event: webhookEvent, synced: true });
    }

    // 2b. For incoming verification commands, only process MESSAGE_RECEIVED
    if (webhookEvent && webhookEvent !== "MESSAGE_RECEIVED") {
      return res.status(200).json({ received: true, ignored: true });
    }

    // 3. Optional device ID verification when configured
    const configuredDeviceId = (process.env.TEXTBEE_DEVICE_ID || "").trim();
    const incomingDeviceId = typeof payload.deviceId === "string" ? payload.deviceId.trim() : "";
    if (configuredDeviceId && incomingDeviceId && incomingDeviceId !== configuredDeviceId) {
      return res.status(200).json({ received: true, ignored: true });
    }

    // 4. Extract TextBee payload fields
    const rawSender = typeof payload.sender === "string" ? payload.sender.trim() : "";
    const rawMessage = typeof payload.message === "string" ? payload.message : "";
    const smsId = typeof payload.smsId === "string" ? payload.smsId.trim() : "";
    const incomingIdempotencyKey =
      typeof payload.idempotencyKey === "string" ? payload.idempotencyKey.trim() : "";

    // 5. EARLY PRIVACY FILTER: Ignore all personal / non-SANASA SMS immediately
    //    Do NOT search MongoDB, do NOT reply, do NOT store or log message content.
    const parsed = parseSanasaCommand(rawMessage);
    if (!parsed.isSanasaCommand) {
      return res.status(200).json({ received: true, ignored: true });
    }

    // 6. Validate sender phone number
    const phoneCheck = normalizeSriLankanPhone(rawSender);
    if (!phoneCheck.isValid) {
      return res.status(200).json({ received: true, ignored: true, reason: "invalid_sender" });
    }
    const normalizedSender = phoneCheck.normalized;

    // 7. Duplicate webhook protection using TextBee idempotencyKey or smsId
    const dedupKey = incomingIdempotencyKey
      ? `sms_verify_${incomingIdempotencyKey}`
      : smsId
      ? `sms_verify_sms_${smsId}`
      : null;

    if (dedupKey) {
      const existing = await SmsLog.findOne({ idempotencyKey: dedupKey }).lean();
      if (existing && (existing.status === "sent" || existing.status === "delivered")) {
        return res.status(200).json({ received: true, duplicate: true });
      }
    }

    // 8. Per-sender rate limiting (prevents repeated abuse without triggering TextBee retry storm)
    const rateCheck = checkSenderRateLimit(normalizedSender);
    if (!rateCheck.allowed) {
      return res.status(200).json({
        received: true,
        rateLimited: true,
        retryAfterSeconds: rateCheck.retryAfterSeconds
      });
    }

    // 9. Perform MongoDB verification (or return format instructions for invalid SANASA command)
    let verificationResult;
    if (!parsed.isValidFormat) {
      verificationResult = { status: "INVALID_FORMAT" };
    } else {
      verificationResult = await verifyVehicleInsurance(parsed);
    }

    const replyMessage = formatVerificationReply(verificationResult);

    // 10. Send automated SMS reply via existing TextBee integration
    const sendResult = await sendSms({
      phone: normalizedSender,
      message: replyMessage,
      claimNumber: verificationResult.vehicleNumber || "SMS-VERIFY",
      eventType: "sms_insurance_verification",
      categoryKey: "verification",
      recipientType: "General",
      recipientName: "Public SMS Inquiry",
      idempotencyKey: dedupKey || `sms_verify_${normalizedSender}_${Date.now()}`
    });

    if (!sendResult.success && !sendResult.duplicate) {
      // Return 500 only on transient provider failure so TextBee can safely retry using the same idempotencyKey
      return res.status(500).json({
        received: true,
        processed: false,
        error: "Failed to dispatch verification SMS reply."
      });
    }

    return res.status(200).json({
      received: true,
      processed: true,
      status: verificationResult.status,
      duplicate: Boolean(sendResult.duplicate)
    });
  } catch (err) {
    console.error("POST /api/sms/incoming error:", err.message);
    return res.status(500).json({ received: false, error: "Internal processing error." });
  }
});

/**
 * POST /api/sms/webhook
 * Webhook receiver for TextBee message delivery reports.
 */
router.post("/webhook", async (req, res) => {
  try {
    const payload = req.body || {};
    console.log("📨 TextBee Webhook received:", JSON.stringify(payload));

    const batchId = payload.smsBatchId || payload.batchId || payload.data?.smsBatchId;
    const event = (payload.event || payload.status || "").toLowerCase();

    if (batchId) {
      let newStatus = "sent";
      if (event.includes("deliver")) {
        newStatus = "delivered";
      } else if (event.includes("fail") || event.includes("error")) {
        newStatus = "failed";
      }

      await SmsLog.updateMany(
        { smsBatchId: batchId },
        {
          $set: {
            status: newStatus,
            providerResponse: payload,
            ...(newStatus === "delivered" ? { deliveredAt: new Date() } : {})
          }
        }
      );
    }

    // Always respond 200 to acknowledge webhook
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error("TextBee Webhook error:", err);
    return res.status(200).json({ received: false, error: err.message });
  }
});

export default router;
