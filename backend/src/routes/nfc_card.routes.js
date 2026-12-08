import express from "express";
import crypto from "crypto";
import Stripe from "stripe";
import NfcCard from "../models/nfc_card.model.js";
import NfcCardOrder from "../models/nfc_card_order.model.js";
import NfcWriterPairing from "../models/nfc_writer_pairing.model.js";
import NfcTransferJob from "../models/nfc_transfer_job.model.js";
import OtpVerification from "../models/otp_verification.model.js";
import User from "../models/user.model.js";
import Claim from "../models/claim.model.js";
import OfficeStaff from "../models/office_staff.model.js";
import ThirdPartyRegistration from "../models/third_party_registration.model.js";
import { sendSms, normalizeSriLankanPhone } from "../services/smsService.js";
import { sendEmail, getBaseTemplate, formatSriLankaDateTime } from "../utils/email.js";
import { uploadToCloudinary } from "../utils/upload.js";
import {
  emitNfcOrderUpdated,
  emitNfcCardUpdated,
  emitNfcPairingUpdated,
  emitNfcTransferJob,
  emitNfcTransferStatus,
  emitThirdPartyRequestUpdated
} from "../utils/socket.js";
import { sendExpoPushMessages } from "../services/pushNotificationService.js";

const router = express.Router();

const getStripe = () => {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is missing from environment variables.");
  }
  return new Stripe(secretKey);
};

/**
 * Helper: Resolve Branch Display Name, MongoDB ID, and Contact Phone Dynamically
 * ---------------------------------------------------------------------------
 * Queries the `OfficeStaff` collection so SMS notifications (such as
 * "Card Ready for Collection") ALWAYS use the real branch name and phone number
 * stored in MongoDB instead of hardcoded values.
 */
async function resolveBranchContact(branchName) {
  const cleanName = String(branchName || "").trim();
  const baseName = cleanName.replace(/\s+Branch$/i, "").trim();
  let staffDoc = null;
  if (baseName) {
    staffDoc = await OfficeStaff.findOne({
      branch: new RegExp(`^${baseName}(\\s+Branch)?$`, "i")
    }).lean();
  }
  const resolvedBranchName = staffDoc?.name || (baseName ? `${baseName} Branch` : "SANASA Insurance Branch");
  const resolvedBranchPhone = (staffDoc?.hotline || staffDoc?.mobile || staffDoc?.managerMobile || "").trim() || "Contact your local SANASA branch";
  return {
    branchId: staffDoc?._id ? String(staffDoc._id) : "",
    branchName: resolvedBranchName,
    branchPhone: resolvedBranchPhone
  };
}

// Helper to mask email addresses safely for UI display
function maskEmail(email) {
  if (!email || !email.includes("@")) return "";
  const [local, domain] = email.split("@");
  if (local.length <= 2) return `${local[0] || "*"}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

/**
 * Helper: Dispatch 6-Digit Activation OTP to Policy Holder (BOTH SMS & Email)
 * ---------------------------------------------------------------------------
 * SECURITY RULES ENFORCED HERE:
 *   1. Contact info is fetched strictly from the Policy Holder's `User` record in MongoDB
 *      (NEVER from driver-entered phone numbers or emails).
 *   2. Enforces a 45-second resend cooldown to prevent SMS/email spam.
 *   3. Invalidates all prior unused OTPs for the same card/registration while keeping
 *      them in MongoDB as an audit trail (`isInvalidated: true`).
 *   4. Generates a cryptographically random 6-digit OTP, stores ONLY its SHA-256 hash,
 *      and NEVER logs or returns the plaintext OTP.
 *   5. Attempts delivery on BOTH SMS and Email and returns per-channel status so the
 *      UI can warn the user and offer a retry if either channel fails.
 */
async function dispatchPolicyHolderActivationOtp({
  policyHolderNic,
  purpose,
  driverType = "Optional",
  cardId = "",
  registrationId = "",
  targetLabel = ""
}) {
  const cleanNic = String(policyHolderNic || "").trim().toUpperCase();
  const user = await User.findOne({ nic: cleanNic });
  if (!user) {
    const err = new Error("Policyholder account not found.");
    err.statusCode = 404;
    throw err;
  }

  const userPhone = (user.mobile || user.phone || "").trim();
  const userEmail = (user.email || "").trim();

  if (!userPhone && !userEmail) {
    const err = new Error("Policyholder has no registered mobile number or email address for OTP delivery.");
    err.statusCode = 400;
    throw err;
  }

  let normalizedPhone = "";
  let phoneWarning = "";
  if (userPhone) {
    const norm = normalizeSriLankanPhone(userPhone);
    if (norm.isValid) {
      normalizedPhone = norm.normalized;
    } else {
      phoneWarning = norm.error || "Invalid registered mobile number format.";
    }
  } else {
    phoneWarning = "No registered mobile number found on Policy Holder profile.";
  }

  // Enforce 45-second resend cooldown
  const cooldownFilter = {
    policyHolderNic: cleanNic,
    purpose,
    createdAt: { $gte: new Date(Date.now() - 45 * 1000) }
  };
  if (cardId) cooldownFilter.cardId = cardId;
  if (registrationId) cooldownFilter.registrationId = registrationId;

  const recentOtp = await OtpVerification.findOne(cooldownFilter);
  if (recentOtp) {
    const err = new Error("An OTP was recently sent. Please wait 45 seconds before requesting a new code.");
    err.statusCode = 429;
    throw err;
  }

  // Invalidate all prior unused OTPs for this target (preserving audit history)
  const invalidateFilter = {
    policyHolderNic: cleanNic,
    purpose,
    isUsed: false,
    isInvalidated: false
  };
  if (cardId) invalidateFilter.cardId = cardId;
  if (registrationId) invalidateFilter.registrationId = registrationId;

  const now = new Date();
  await OtpVerification.updateMany(invalidateFilter, {
    $set: { isInvalidated: true, invalidatedAt: now }
  });

  // Generate cryptographically secure 6-digit OTP (NEVER log or return plaintext OTP)
  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpHash = crypto.createHash("sha256").update(otp).digest("hex");
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000); // 10 minutes validity

  const otpDoc = await OtpVerification.create({
    policyHolderNic: cleanNic,
    phoneNumber: normalizedPhone,
    email: userEmail,
    purpose,
    driverType,
    cardId: cardId || "",
    registrationId: registrationId || "",
    otpHash,
    attempts: 0,
    maxAttempts: 5,
    expiresAt,
    isVerified: false,
    isUsed: false,
    isInvalidated: false,
    channels: {
      smsDelivered: false,
      emailDelivered: false,
      smsError: "",
      emailError: ""
    }
  });

  const userDisplayName =
    user.fullName || `${user.firstName || ""} ${user.lastName || ""}`.trim() || "Policy Holder";
  const labelText = targetLabel || cardId || registrationId || "NFC Driver Card";

  // 1. Send SMS to Policy Holder's registered phone ONLY
  let smsDelivered = false;
  let smsError = phoneWarning;
  if (normalizedPhone) {
    try {
      const smsMessage = `[SANASA NFC SECURITY]\nDear ${userDisplayName},\nYour verification OTP to activate ${driverType} Driver NFC access (${labelText}) is: ${otp}\nValid for 10 minutes. Do NOT share this code with anyone.`;
      const smsRes = await sendSms({
        phone: normalizedPhone,
        message: smsMessage,
        recipientType: "PolicyHolder",
        recipientName: userDisplayName,
        eventType: "nfc_activation_otp",
        idempotencyKey: `nfc_act_otp_${cleanNic}_${cardId || registrationId}_${otpDoc._id}`
      });
      smsDelivered = Boolean(smsRes?.success);
      if (!smsDelivered) {
        smsError = smsRes?.error || "SMS gateway did not confirm delivery.";
      }
    } catch (e) {
      smsError = e.message || "SMS delivery failed.";
    }
  }

  // 2. Send Email to Policy Holder's registered email ONLY
  let emailDelivered = false;
  let emailError = "";
  if (userEmail) {
    try {
      const subject = `SANASA Insurance — NFC Card Activation OTP (${labelText})`;
      const expiryFormatted = formatSriLankaDateTime(expiresAt);
      const htmlBody = getBaseTemplate(
        "NFC Card Activation Verification",
        `
          <h2>NFC Card Activation Security Code</h2>
          <p>Dear <strong>${userDisplayName}</strong>,</p>
          <p>You initiated activation for <strong>${driverType} Driver NFC Access (${labelText})</strong>. Enter the following One-Time Password (OTP) to confirm activation:</p>
          <div style="text-align:center;">
            <div class="otp-code">${otp}</div>
          </div>
          <table class="data-table">
            <tr><td class="label">Target Card / Pass</td><td class="value highlight-value">${labelText}</td></tr>
            <tr><td class="label">Driver Type</td><td class="value">${driverType} Driver</td></tr>
            <tr><td class="label">Valid Until</td><td class="value">${expiryFormatted} (10 minutes)</td></tr>
          </table>
          <p style="color:#b91c1c;font-weight:600;">Security Notice: Never share this OTP with any driver or third party. SANASA staff will never ask for this code.</p>
        `
      );
      const textBody = `Dear ${userDisplayName}, your SANASA Insurance OTP to activate ${driverType} Driver NFC access (${labelText}) is ${otp}. Valid for 10 minutes. Do not share this code.`;
      const emailRes = await sendEmail(userEmail, subject, htmlBody, textBody);
      emailDelivered = Boolean(emailRes?.sent);
      if (!emailDelivered) {
        emailError = emailRes?.error || "Email service not configured.";
      }
    } catch (e) {
      emailError = e.message || "Email delivery failed.";
    }
  } else {
    emailError = "No registered email address found on Policy Holder profile.";
  }

  otpDoc.channels = {
    smsDelivered,
    emailDelivered,
    smsError: smsError || "",
    emailError: emailError || ""
  };
  await otpDoc.save();

  const phoneMasked = userPhone ? userPhone.replace(/(\d{3})\d+(\d{3})/, "$1****$2") : "";
  const emailMasked = maskEmail(userEmail);

  return {
    otpId: otpDoc._id,
    expiresAt,
    phoneMasked,
    emailMasked,
    smsDelivered,
    emailDelivered,
    smsError: smsError || null,
    emailError: emailError || null
  };
}

/**
 * Helper: Verify Policy Holder 6-Digit OTP Securely
 * ---------------------------------------------------------------------------
 * Checks in order:
 *   1. Valid 6-digit numeric format.
 *   2. Active, uninvalidated, unused OTP exists for this Policy Holder & card/driver.
 *   3. Current time is before `expiresAt` (10-minute validity window).
 *   4. Attempt counter is below `maxAttempts` (max 5 wrong guesses).
 *   5. SHA-256 hash matches. On success, marks `isVerified = true` and `isUsed = true`
 *      so the same OTP can NEVER be reused while preserving audit history.
 */
async function verifyPolicyHolderActivationOtp({ policyHolderNic, purpose, cardId = "", registrationId = "", otp }) {
  const cleanNic = String(policyHolderNic || "").trim().toUpperCase();
  const cleanOtp = String(otp || "").trim();
  if (!cleanOtp || !/^\d{6}$/.test(cleanOtp)) {
    const err = new Error("Please enter a valid 6-digit OTP code.");
    err.statusCode = 400;
    throw err;
  }

  const query = {
    policyHolderNic: cleanNic,
    purpose,
    isInvalidated: false,
    isUsed: false
  };
  if (cardId) query.cardId = cardId;
  if (registrationId) query.registrationId = registrationId;

  const otpRecord = await OtpVerification.findOne(query).sort({ createdAt: -1 });
  if (!otpRecord) {
    const err = new Error("No active OTP request found. Please request a new verification code.");
    err.statusCode = 400;
    throw err;
  }

  const now = new Date();
  if (otpRecord.expiresAt && now > new Date(otpRecord.expiresAt)) {
    otpRecord.isInvalidated = true;
    otpRecord.invalidatedAt = now;
    await otpRecord.save();
    const err = new Error("This OTP has expired. Please request a new verification code.");
    err.statusCode = 400;
    throw err;
  }

  if (otpRecord.attempts >= otpRecord.maxAttempts) {
    otpRecord.isInvalidated = true;
    otpRecord.invalidatedAt = now;
    await otpRecord.save();
    const err = new Error("Maximum OTP attempts exceeded. Please request a new verification code.");
    err.statusCode = 400;
    throw err;
  }

  const otpHash = crypto.createHash("sha256").update(cleanOtp).digest("hex");
  if (otpRecord.otpHash !== otpHash) {
    otpRecord.attempts += 1;
    await otpRecord.save();
    const remaining = Math.max(0, otpRecord.maxAttempts - otpRecord.attempts);
    const err = new Error(`Invalid OTP code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`);
    err.statusCode = 400;
    throw err;
  }

  otpRecord.isVerified = true;
  otpRecord.verifiedAt = now;
  otpRecord.isUsed = true;
  otpRecord.usedAt = now;
  await otpRecord.save();
  return otpRecord;
}

/**
 * Helper: Authoritatively Calculate Optional Driver Access Dates on the Backend
 * ---------------------------------------------------------------------------
 * Never trusts frontend-calculated expiry dates for preset durations:
 *   - "1 Week"  -> starts now, expires in exactly 7 days
 *   - "2 Weeks" -> starts now, expires in exactly 14 days
 *   - "3 Weeks" -> starts now, expires in exactly 21 days
 *   - "4 Weeks" -> starts now, expires in exactly 28 days
 *   - "Custom"  -> validates user-selected From Date & To Date (rejects To < From or past dates)
 * Access duration ALWAYS begins only after OTP verification succeeds.
 */
function resolveOptionalAccessDates({ durationType, startDate, endDate }) {
  const now = new Date();
  const presetDaysMap = {
    "1 Week": 7,
    "7 Days": 7,
    "2 Weeks": 14,
    "14 Days": 14,
    "3 Weeks": 21,
    "21 Days": 21,
    "4 Weeks": 28,
    "28 Days": 28,
    "1 Day": 1,
    "2 Days": 2,
    "10 Days": 10
  };

  if (durationType && presetDaysMap[durationType]) {
    const days = presetDaysMap[durationType];
    const start = new Date(now.getTime());
    const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    return { start, end, normalizedDurationType: durationType };
  }

  // Custom Duration: strictly validate From Date & To Date
  if (!startDate || !endDate) {
    const err = new Error("Custom duration requires both From Date and To Date.");
    err.statusCode = 400;
    throw err;
  }
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    const err = new Error("Invalid start or end date format.");
    err.statusCode = 400;
    throw err;
  }
  // If user selected same calendar day with YYYY-MM-DD (00:00:00), extend end to 23:59:59.999
  if (typeof endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim())) {
    end.setHours(23, 59, 59, 999);
  }
  if (end < start) {
    const err = new Error("End date cannot be earlier than start date.");
    err.statusCode = 400;
    throw err;
  }
  if (end <= now) {
    const err = new Error("End date must be in the future.");
    err.statusCode = 400;
    throw err;
  }
  return { start, end, normalizedDurationType: "Custom" };
}

// Helper to auto-expire any card whose assignment endDate has passed (PRESERVING physical card NFC token!)
async function autoExpireCardIfNeeded(card) {
  if (!card || !card.currentAssignment || !card.currentAssignment.endDate) return card;
  const now = new Date();
  const endDate = new Date(card.currentAssignment.endDate);

  if (now > endDate && (card.status === "Active" || card.status === "Scheduled" || card.status === "Temporarily Blocked")) {
    const expiredAsg = {
      assignmentId: card.currentAssignment.assignmentId,
      driverName: card.currentAssignment.driverName,
      driverPhone: card.currentAssignment.driverPhone,
      driverNic: card.currentAssignment.driverNic,
      driverAddress: card.currentAssignment.driverAddress,
      driverPhoto: card.currentAssignment.driverPhoto,
      vehiclePlate: card.currentAssignment.vehiclePlate,
      vehicleType: card.currentAssignment.vehicleType,
      vehicleModel: card.currentAssignment.vehicleModel,
      startDate: card.currentAssignment.startDate,
      endDate: card.currentAssignment.endDate,
      durationType: card.currentAssignment.durationType,
      reason: card.currentAssignment.reason,
      status: "Expired",
      assignedAt: card.currentAssignment.assignedAt,
      endedAt: now,
      endReason: "Auto-expired at duration end",
      assignedBy: card.currentAssignment.assignedBy,
      events: [
        {
          eventType: "Expired",
          timestamp: now,
          performedBy: "System",
          note: "Auto-expired based on assignment end date"
        }
      ]
    };

    card.assignmentHistory = card.assignmentHistory || [];
    card.assignmentHistory.push(expiredAsg);
    card.status = "Expired";
    card.activationStatus = "EXPIRED";
    card.currentAssignment.status = "Expired";
    card.currentAssignment.isBlocked = false;
    card.activationHistory = card.activationHistory || [];
    card.activationHistory.push({
      action: "EXPIRED",
      assignmentId: expiredAsg.assignmentId,
      driverName: expiredAsg.driverName,
      vehiclePlate: expiredAsg.vehiclePlate,
      performedBy: "System",
      timestamp: now,
      note: "Auto-expired at configured end date"
    });
    await card.save();
  }
  return card;
}

// ==========================================
// 1. CARD ORDERS & PURCHASE WORKFLOW
// ==========================================

/**
 * POST /api/nfc-card/order
 * Create purchase request for a quantity of Optional NFC cards (e.g. 5 cards)
 */
router.post("/order", async (req, res) => {
  try {
    const { policyHolderNic, quantity, reason, notes } = req.body;
    if (!policyHolderNic || !quantity || Number(quantity) < 1) {
      return res.status(400).json({ error: "policyHolderNic and valid quantity (at least 1) are required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policyholder not found." });
    }

    const qty = Math.min(Math.max(Number(quantity), 1), 50);
    const unitPrice = 500; // LKR 500 per physical NFC card
    const totalAmount = qty * unitPrice;

    const orderNumber = `ORD-NFC-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    const order = new NfcCardOrder({
      orderNumber,
      policyHolderNic: cleanNic,
      policyHolderName: user.fullName || "Policy Holder",
      policyHolderEmail: user.email || "",
      policyHolderPhone: user.phone || "",
      branch: user.branch || "Galle",
      quantity: qty,
      unitPrice,
      totalAmount,
      currency: "LKR",
      reason: reason || "Temporary driver access",
      status: "Pending Payment",
      payment: {
        status: "Pending Payment",
        amountPaid: 0,
        currency: "LKR"
      },
      notes: notes || ""
    });

    await order.save();
    emitNfcOrderUpdated(order);

    return res.status(201).json({
      success: true,
      message: `Card purchase order for ${qty} NFC cards created successfully.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/order error:", err);
    return res.status(500).json({ error: err.message || "Failed to create card purchase order." });
  }
});

/**
 * POST /api/nfc-card/checkout-session
 * Create Stripe Checkout session for NFC Card Order
 */
router.post("/checkout-session", async (req, res) => {
  try {
    const { orderId, policyHolderNic, quantity, reason, notes } = req.body;
    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    let order = null;

    if (orderId) {
      order = await NfcCardOrder.findById(orderId);
      if (!order) {
        return res.status(404).json({ error: "Card order not found." });
      }
      if (order.policyHolderNic !== cleanNic) {
        return res.status(403).json({ error: "Unauthorized access to this order." });
      }
    } else {
      // Auto-create order from quantity
      const user = await User.findOne({ nic: cleanNic }).lean();
      if (!user) {
        return res.status(404).json({ error: "Policyholder account not found." });
      }

      const qty = Math.min(Math.max(Number(quantity || 1), 1), 50);
      const unitPrice = 500;
      const totalAmount = qty * unitPrice;
      const orderNumber = `ORD-NFC-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

      order = new NfcCardOrder({
        orderNumber,
        policyHolderNic: cleanNic,
        policyHolderName: `${user.firstName || ""} ${user.lastName || ""}`.trim() || "Policy Holder",
        policyHolderEmail: user.email || "",
        policyHolderPhone: user.mobile || user.phone || "",
        branch: user.branch || "Galle",
        quantity: qty,
        unitPrice,
        totalAmount,
        currency: "LKR",
        reason: reason || "Temporary driver access",
        status: "Pending Payment",
        payment: {
          status: "Pending Payment",
          amountPaid: 0,
          currency: "LKR"
        },
        notes: notes || ""
      });

      await order.save();
    }

    if (order.payment?.status === "Paid") {
      return res.status(400).json({ error: "Order fee is already paid." });
    }

    const stripe = getStripe();
    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");

    const unitAmountSubunits = Math.round(order.totalAmount * 100);

    const session = await stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: "lkr",
            product_data: {
              name: `SANASA Optional NFC Cards (${order.quantity} Cards)`,
              description: `Order ${order.orderNumber} • ${order.reason || "Temporary driver access"}`
            },
            unit_amount: unitAmountSubunits
          },
          quantity: 1
        }
      ],
      mode: "payment",
      success_url: `${frontendUrl}/Policy_Holder/ThirdParty?nfc_payment_success=true&session_id={CHECKOUT_SESSION_ID}&order_id=${encodeURIComponent(
        order._id.toString()
      )}&order=${encodeURIComponent(order.orderNumber)}`,
      cancel_url: `${frontendUrl}/Policy_Holder/ThirdParty?nfc_payment_cancelled=true&order_id=${encodeURIComponent(
        order._id.toString()
      )}`,
      metadata: {
        type: "nfc_card_purchase",
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        policyHolderNic: order.policyHolderNic,
        quantity: String(order.quantity)
      }
    });

    order.payment.stripeSessionId = session.id;
    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: true,
      sessionId: session.id,
      sessionUrl: session.url,
      checkoutUrl: session.url,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/checkout-session error:", err);
    return res.status(500).json({ error: err.message || "Failed to create Stripe checkout session." });
  }
});

/**
 * POST /api/nfc-card/verify-payment
 * Verify Stripe session payment and immediately issue individual physical NFC cards
 */
router.post("/verify-payment", async (req, res) => {
  try {
    const { sessionId, orderId } = req.body;
    if (!sessionId && !orderId) {
      return res.status(400).json({ error: "sessionId or orderId is required." });
    }

    let order = null;
    if (orderId) {
      order = await NfcCardOrder.findById(orderId);
    } else {
      order = await NfcCardOrder.findOne({ "payment.stripeSessionId": sessionId });
    }

    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }

    if (order.payment?.status === "Paid" && order.issuedCards?.length > 0) {
      return res.json({
        success: true,
        message: "Payment already verified and cards issued.",
        order,
        issuedCards: order.issuedCards
      });
    }

    // Verify session with Stripe if sessionId present
    if (sessionId) {
      const stripe = getStripe();
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.payment_status !== "paid") {
        return res.status(400).json({
          error: "Payment not completed on Stripe.",
          paymentStatus: session.payment_status
        });
      }
      order.payment.stripePaymentIntentId = String(session.payment_intent || "");
    }

    order.payment.status = "Paid";
    order.payment.paidAt = new Date();
    order.payment.amountPaid = order.totalAmount;
    
    // Maintain workflow status: do not bypass branch review!
    if (order.status === "Pending Payment" || !order.status) {
      order.status = "Request Submitted";
    }

    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      status: order.status,
      timestamp: new Date(),
      updatedBy: "Payment Gateway",
      note: `Payment of LKR ${order.totalAmount} confirmed via Stripe. Awaiting Branch review and issuance.`
    });

    await order.save();
    emitNfcOrderUpdated(order);

    // Send SMS notification to Policyholder about received payment and submission to Branch
    if (order.policyHolderPhone) {
      sendSms({
        phone: order.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${order.policyHolderName},\nYour payment of LKR ${order.totalAmount} for ${order.quantity} Optional NFC Cards was successful.\nYour request (${order.orderNumber}) has been submitted to the ${order.branch} branch for review and card preparation.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: order.policyHolderName,
        eventType: "nfc_payment_received"
      }).catch((e) => console.warn("Card payment SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: `Payment verified. Request ${order.orderNumber} submitted to ${order.branch} branch for review.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/verify-payment error:", err);
    return res.status(500).json({ error: err.message || "Failed to verify card order payment." });
  }
});

/**
 * GET /api/nfc-card/orders
 * List card purchase orders for authenticated policyholder
 */
router.get("/orders", async (req, res) => {
  try {
    const nic = req.query.nic || req.query.policyHolderNic || req.headers["x-policy-holder-nic"];
    if (!nic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(nic).trim().toUpperCase();
    const orders = await NfcCardOrder.find({ policyHolderNic: cleanNic }).sort({ createdAt: -1 });

    return res.json({ success: true, orders });
  } catch (err) {
    console.error("GET /api/nfc-card/orders error:", err);
    return res.status(500).json({ error: "Failed to fetch card orders." });
  }
});

// ==========================================
// 1.5 BRANCH & ADMIN NFC CARD ORDER WORKFLOW
// ==========================================

/**
 * GET /api/nfc-card/branch/orders
 * List card requests strictly isolated to staff member's branch
 */
router.get("/branch/orders", async (req, res) => {
  try {
    const branch = req.query.branch || req.headers["x-staff-branch"];
    if (!branch) {
      return res.status(400).json({ error: "Branch is required to access branch card requests." });
    }

    const cleanBranch = String(branch).trim();
    const filter = { branch: new RegExp(`^${cleanBranch}$`, "i") };

    if (req.query.status && req.query.status !== "all") {
      filter.status = req.query.status;
    }

    if (req.query.paymentStatus && req.query.paymentStatus !== "all") {
      filter["payment.status"] = req.query.paymentStatus;
    }

    const orders = await NfcCardOrder.find(filter).sort({ createdAt: -1 });
    return res.json({ success: true, orders });
  } catch (err) {
    console.error("GET /api/nfc-card/branch/orders error:", err);
    return res.status(500).json({ error: "Failed to fetch branch card orders." });
  }
});

/**
 * POST /api/nfc-card/branch/approve/:orderId
 * Branch approves request and generates exactly N distinct card records with unique URLs
 */
router.post("/branch/approve/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, notes, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    if (order.status === "Approved" || order.status === "Processing" || order.status === "Ready for Collection" || order.status === "Collected") {
      return res.status(400).json({ error: `Order is already ${order.status}.` });
    }

    if (order.status === "Rejected") {
      return res.status(400).json({ error: "Rejected orders cannot be approved directly." });
    }

    // Require payment to be paid before approval
    if (order.payment?.status !== "Paid") {
      return res.status(400).json({
        error: "Cannot approve request: Payment status is not Paid."
      });
    }

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
    const now = new Date();
    const issuedList = [];

    // Idempotent: generate cards only if not already generated
    const existingCards = await NfcCard.find({ orderId: order._id });
    if (existingCards.length >= order.quantity) {
      for (const c of existingCards) {
        issuedList.push({
          cardId: c.cardId,
          cardUrl: c.currentAssignment?.accessUrl || `${frontendUrl}/driver-access/${c.currentAssignment?.rawToken || ""}`,
          rawToken: c.currentAssignment?.rawToken || "",
          tokenHash: c.currentAssignment?.tokenHash || "",
          isPrepared: false,
          status: "Pending Preparation",
          issuedAt: c.createdAt || now
        });
      }
    } else {
      // Generate exactly N distinct card records and distinct secure tokens
      for (let i = 0; i < order.quantity; i++) {
        const randomSuffix = crypto.randomBytes(3).toString("hex").toUpperCase();
        const cardId = `SANASA-NFC-${Date.now().toString().slice(-4)}${randomSuffix}`;

        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
        const cardUrl = `${frontendUrl}/driver-access/${rawToken}`;

        const card = new NfcCard({
          cardId,
          policyHolderNic: order.policyHolderNic,
          policyHolderName: order.policyHolderName,
          policyHolderPhone: order.policyHolderPhone,
          branch: order.branch,
          orderId: order._id,
          status: "Pending Preparation",
          activationStatus: "INACTIVE",
          driverType: "Optional",
          currentAssignment: {
            assignmentId: "",
            driverName: "",
            driverPhone: "",
            driverNic: "",
            driverAddress: "",
            driverPhoto: "",
            vehiclePlate: "",
            vehicleType: "",
            vehicleModel: "",
            startDate: null,
            endDate: null,
            durationType: "",
            reason: "",
            status: "None",
            isBlocked: false,
            blockedAt: null,
            blockedReason: "",
            tokenHash,
            rawToken,
            accessUrl: cardUrl,
            assignedAt: null,
            assignedBy: ""
          },
          assignmentHistory: []
        });

        await card.save();
        issuedList.push({
          cardId,
          cardUrl,
          rawToken,
          tokenHash,
          isPrepared: false,
          status: "Pending Preparation",
          issuedAt: now
        });
      }
    }

    const prevStatus = order.status || "Request Submitted";
    const branchContact = await resolveBranchContact(order.branch);
    order.status = "Approved";
    order.stageCode = "ORDER_RECEIVED_BY_BRANCH";
    if (branchContact.branchId) order.branchId = branchContact.branchId;
    order.issuedCards = issuedList;
    order.branchReview = {
      reviewedByStaffId: staffId || "",
      reviewedByStaffName: staffName || "Branch Staff",
      reviewedAt: now,
      notes: notes || "Approved by branch"
    };

    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      previousStatus: prevStatus,
      status: "Approved",
      stageCode: "ORDER_RECEIVED_BY_BRANCH",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      branchId: branchContact.branchId || order.branch,
      note: notes || `Order received & approved by ${branchContact.branchName}. ${issuedList.length} inactive NFC card records generated.`
    });

    await order.save();
    emitNfcOrderUpdated(order);

    // SMS to policyholder
    if (order.policyHolderPhone) {
      sendSms({
        phone: order.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${order.policyHolderName},\nYour request for ${order.quantity} Optional NFC Cards (${order.orderNumber}) has been APPROVED by the ${order.branch} branch and is moving to physical preparation.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: order.policyHolderName,
        eventType: "nfc_order_approved"
      }).catch((e) => console.warn("Order approved SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: `Request ${order.orderNumber} approved. ${issuedList.length} card records generated successfully.`,
      order,
      issuedCards: issuedList
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/approve error:", err);
    return res.status(500).json({ error: err.message || "Failed to approve card order." });
  }
});

/**
 * POST /api/nfc-card/branch/reject/:orderId
 * Branch rejects request with recorded reason
 */
router.post("/branch/reject/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, reason, branch } = req.body;

    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ error: "Rejection reason is required." });
    }

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    const now = new Date();
    order.status = "Rejected";
    order.rejectionReason = String(reason).trim();
    order.branchReview = {
      reviewedByStaffId: staffId || "",
      reviewedByStaffName: staffName || "Branch Staff",
      reviewedAt: now,
      notes: String(reason).trim()
    };

    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      status: "Rejected",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      note: `Rejected by branch: ${reason}`
    });

    await order.save();
    emitNfcOrderUpdated(order);

    // SMS to policyholder
    if (order.policyHolderPhone) {
      sendSms({
        phone: order.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${order.policyHolderName},\nYour request for Optional NFC Cards (${order.orderNumber}) was not approved by ${order.branch} branch.\nReason: ${reason}\nPlease contact your branch for assistance: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: order.policyHolderName,
        eventType: "nfc_order_rejected"
      }).catch((e) => console.warn("Order rejected SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: `Request ${order.orderNumber} has been rejected.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/reject error:", err);
    return res.status(500).json({ error: err.message || "Failed to reject card order." });
  }
});

/**
 * POST /api/nfc-card/branch/processing/:orderId
 * Branch begins physical NFC card preparation, printing, writing, and testing
 */
router.post("/branch/processing/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, notes, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    const now = new Date();
    const prevStatus = order.status || "Approved";
    const branchContact = await resolveBranchContact(order.branch);
    order.status = "Processing";
    order.stageCode = "PROCESSING";
    if (branchContact.branchId) order.branchId = branchContact.branchId;
    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      previousStatus: prevStatus,
      status: "Processing",
      stageCode: "PROCESSING",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      branchId: branchContact.branchId || order.branch,
      note: notes || "Order is being processed by branch staff."
    });

    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: true,
      message: `Order ${order.orderNumber} status updated to Processing.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/processing error:", err);
    return res.status(500).json({ error: err.message || "Failed to update order to processing." });
  }
});

/**
 * POST /api/nfc-card/branch/preparation/:orderId
 * Stage 4: Physical NFC Card Preparation (encoding & testing physical NFC cards; cards remain INACTIVE)
 */
router.post("/branch/preparation/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, notes, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    const now = new Date();
    const prevStatus = order.status || "Processing";
    const branchContact = await resolveBranchContact(order.branch);
    order.status = "NFC Card Preparation";
    order.stageCode = "NFC_CARD_PREPARATION";
    if (branchContact.branchId) order.branchId = branchContact.branchId;
    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      previousStatus: prevStatus,
      status: "NFC Card Preparation",
      stageCode: "NFC_CARD_PREPARATION",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      branchId: branchContact.branchId || order.branch,
      note: notes || "Physical NFC cards are being encoded and tested by branch staff. Cards remain INACTIVE until Policy Holder OTP activation."
    });

    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: true,
      message: `Order ${order.orderNumber} status updated to NFC Card Preparation.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/preparation error:", err);
    return res.status(500).json({ error: err.message || "Failed to update order to NFC Card Preparation." });
  }
});

/**
 * POST /api/nfc-card/branch/ready/:orderId
 * Stage 5: Branch confirms physical preparation & testing is complete (COMPLETED – READY FOR COLLECTION).
 * CRITICAL SECURITY: Cards remain INACTIVE (activationStatus = "INACTIVE") until Policy Holder OTP activation!
 * Automatically sends dynamic Branch SMS to Policy Holder with strict duplicate prevention.
 */
router.post("/branch/ready/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, notes, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    const now = new Date();
    const prevStatus = order.status || "NFC Card Preparation";
    const branchContact = await resolveBranchContact(order.branch);
    order.status = "Ready for Collection";
    order.stageCode = "COMPLETED_READY_FOR_COLLECTION";
    if (branchContact.branchId) order.branchId = branchContact.branchId;

    // Make cards visible in Policy Holder inventory as Available to activate, while strictly INACTIVE!
    await NfcCard.updateMany(
      { orderId: order._id, status: { $in: ["Pending Preparation", "Inactive"] } },
      { $set: { status: "Available", activationStatus: "INACTIVE" } }
    );

    // Update issuedCards subdocuments
    if (order.issuedCards && order.issuedCards.length > 0) {
      order.issuedCards.forEach((c) => {
        c.isPrepared = true;
        c.preparedAt = now;
        c.status = "Ready for Collection";
      });
    }

    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      previousStatus: prevStatus,
      status: "Ready for Collection",
      stageCode: "COMPLETED_READY_FOR_COLLECTION",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      branchId: branchContact.branchId || order.branch,
      note: notes || `Physical NFC cards prepared and verified at ${branchContact.branchName}. Ready for collection (cards remain INACTIVE until OTP activation).`
    });

    // Dynamic Ready-for-Collection SMS to Policy Holder ONLY (with strict duplicate prevention)
    let smsStatusInfo = { skippedDuplicate: false, sent: false, error: null };
    const alreadySentSuccess =
      order.readySmsNotification?.status === "sent" || order.readySmsNotification?.status === "delivered";

    if (alreadySentSuccess) {
      smsStatusInfo.skippedDuplicate = true;
      smsStatusInfo.sent = true;
    } else {
      // Look up Policy Holder's latest registered mobile from User DB (fallback to order.policyHolderPhone)
      const ownerUser = await User.findOne({ nic: order.policyHolderNic }).lean();
      const targetPhone = (ownerUser?.mobile || ownerUser?.phone || order.policyHolderPhone || "").trim();
      const holderName = ownerUser?.fullName || order.policyHolderName || "Policy Holder";

      if (targetPhone) {
        const smsText = `Dear ${holderName}, your SANASA Insurance NFC Card has been successfully prepared and is ready for collection. Please visit ${branchContact.branchName} to collect your card. Branch Contact: ${branchContact.branchPhone}. Thank you – SANASA Insurance.`;
        const idempotencyKey = `nfc_order_ready_${order._id}`;
        try {
          const smsRes = await sendSms({
            phone: targetPhone,
            message: smsText,
            recipientType: "PolicyHolder",
            recipientName: holderName,
            eventType: "nfc_cards_ready",
            idempotencyKey
          });
          const succeeded = Boolean(smsRes?.success);
          order.readySmsNotification = {
            status: succeeded ? "sent" : "failed",
            sentAt: succeeded ? now : null,
            lastAttemptAt: now,
            attempts: (order.readySmsNotification?.attempts || 0) + 1,
            recipientPhone: targetPhone,
            branchName: branchContact.branchName,
            branchPhone: branchContact.branchPhone,
            message: smsText,
            errorMessage: succeeded ? "" : (smsRes?.error || "SMS delivery failed"),
            smsLogId: smsRes?.logId ? String(smsRes.logId) : "",
            idempotencyKey
          };
          order.smsNotifications = order.smsNotifications || [];
          order.smsNotifications.push({
            eventType: "nfc_cards_ready",
            recipientPhone: targetPhone,
            message: smsText,
            status: succeeded ? "sent" : "failed",
            sentAt: now,
            triggeredBy: staffName || "Branch Staff",
            errorMessage: succeeded ? "" : (smsRes?.error || "SMS delivery failed"),
            idempotencyKey
          });
          smsStatusInfo.sent = succeeded;
          if (!succeeded) smsStatusInfo.error = smsRes?.error || "SMS gateway returned failure.";
        } catch (smsErr) {
          order.readySmsNotification = {
            status: "failed",
            sentAt: null,
            lastAttemptAt: now,
            attempts: (order.readySmsNotification?.attempts || 0) + 1,
            recipientPhone: targetPhone,
            branchName: branchContact.branchName,
            branchPhone: branchContact.branchPhone,
            message: smsText,
            errorMessage: smsErr.message || "SMS dispatch error",
            smsLogId: "",
            idempotencyKey
          };
          order.smsNotifications = order.smsNotifications || [];
          order.smsNotifications.push({
            eventType: "nfc_cards_ready",
            recipientPhone: targetPhone,
            message: smsText,
            status: "failed",
            sentAt: now,
            triggeredBy: staffName || "Branch Staff",
            errorMessage: smsErr.message || "SMS dispatch error",
            idempotencyKey
          });
          smsStatusInfo.error = smsErr.message;
        }
      } else {
        smsStatusInfo.error = "Policy Holder has no registered mobile number.";
      }
    }

    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: true,
      message: `Order ${order.orderNumber} marked Ready for Collection. Cards remain INACTIVE until Policy Holder OTP activation.`,
      order,
      smsNotification: smsStatusInfo
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/ready error:", err);
    return res.status(500).json({ error: err.message || "Failed to mark order ready for collection." });
  }
});

/**
 * POST /api/nfc-card/branch/retry-ready-sms/:orderId
 * Authorized Branch staff safely retries a failed Ready-for-Collection SMS without duplicating successful deliveries
 */
router.post("/branch/retry-ready-sms/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffName, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Order belongs to another branch." });
    }

    if (
      order.readySmsNotification?.status === "sent" ||
      order.readySmsNotification?.status === "delivered"
    ) {
      return res.status(400).json({
        error: "Ready-for-Collection SMS was already successfully sent. Duplicate notifications are prevented."
      });
    }

    const now = new Date();
    const branchContact = await resolveBranchContact(order.branch);
    const ownerUser = await User.findOne({ nic: order.policyHolderNic }).lean();
    const targetPhone = (ownerUser?.mobile || ownerUser?.phone || order.policyHolderPhone || "").trim();
    const holderName = ownerUser?.fullName || order.policyHolderName || "Policy Holder";

    if (!targetPhone) {
      return res.status(400).json({ error: "Policy Holder has no registered mobile number." });
    }

    const nextAttempt = (order.readySmsNotification?.attempts || 0) + 1;
    const smsText = `Dear ${holderName}, your SANASA Insurance NFC Card has been successfully prepared and is ready for collection. Please visit ${branchContact.branchName} to collect your card. Branch Contact: ${branchContact.branchPhone}. Thank you – SANASA Insurance.`;
    const idempotencyKey = `nfc_order_ready_${order._id}_retry_${nextAttempt}`;

    const smsRes = await sendSms({
      phone: targetPhone,
      message: smsText,
      recipientType: "PolicyHolder",
      recipientName: holderName,
      eventType: "nfc_cards_ready",
      idempotencyKey
    });

    const succeeded = Boolean(smsRes?.success);
    order.readySmsNotification = {
      status: succeeded ? "sent" : "failed",
      sentAt: succeeded ? now : null,
      lastAttemptAt: now,
      attempts: nextAttempt,
      recipientPhone: targetPhone,
      branchName: branchContact.branchName,
      branchPhone: branchContact.branchPhone,
      message: smsText,
      errorMessage: succeeded ? "" : (smsRes?.error || "SMS retry failed"),
      smsLogId: smsRes?.logId ? String(smsRes.logId) : "",
      idempotencyKey
    };
    order.smsNotifications = order.smsNotifications || [];
    order.smsNotifications.push({
      eventType: "nfc_cards_ready_retry",
      recipientPhone: targetPhone,
      message: smsText,
      status: succeeded ? "sent" : "failed",
      sentAt: now,
      triggeredBy: staffName || "Branch Staff",
      errorMessage: succeeded ? "" : (smsRes?.error || "SMS retry failed"),
      idempotencyKey
    });

    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: succeeded,
      message: succeeded
        ? `Ready-for-Collection SMS resent successfully to Policy Holder.`
        : `SMS retry failed: ${smsRes?.error || "Gateway error"}`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/retry-ready-sms error:", err);
    return res.status(500).json({ error: err.message || "Failed to retry Ready-for-Collection SMS." });
  }
});

/**
 * POST /api/nfc-card/branch/collect/:orderId
 * Stage 6: Branch records physical collection of the cards by Policyholder.
 * CRITICAL SECURITY: Collection NEVER auto-activates NFC cards!
 */
router.post("/branch/collect/:orderId", async (req, res) => {
  try {
    const { orderId } = req.params;
    const { staffId, staffName, collectedBy, notes, branch } = req.body;

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Card order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Request belongs to another branch." });
    }

    const now = new Date();
    const prevStatus = order.status || "Ready for Collection";
    const branchContact = await resolveBranchContact(order.branch);
    order.status = "Collected";
    order.stageCode = "COLLECTED";
    if (branchContact.branchId) order.branchId = branchContact.branchId;
    order.collectionInfo = {
      collectedAt: now,
      collectedBy: collectedBy || order.policyHolderName || "Policy Holder",
      confirmedByStaffId: staffId || "",
      confirmedByStaffName: staffName || "Branch Staff",
      notes: notes || "Cards handed over at branch (cards remain INACTIVE until Policy Holder OTP activation)"
    };

    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      previousStatus: prevStatus,
      status: "Collected",
      stageCode: "COLLECTED",
      timestamp: now,
      updatedBy: staffName || "Branch Staff",
      branchId: branchContact.branchId || order.branch,
      note: `Cards collected by ${collectedBy || order.policyHolderName}. Handover verified by ${staffName || "Branch Staff"}. Cards remain INACTIVE until OTP activation.`
    });

    await order.save();
    emitNfcOrderUpdated(order);

    return res.json({
      success: true,
      message: `Card collection recorded for order ${order.orderNumber}. Cards remain INACTIVE until Policy Holder OTP activation.`,
      order
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/collect error:", err);
    return res.status(500).json({ error: err.message || "Failed to record card collection." });
  }
});

/**
 * POST /api/nfc-card/branch/revoke-card/:cardId
 * Authorized Branch or Admin staff revokes an individual card or its URL immediately
 */
router.post("/branch/revoke-card/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const { staffId, staffName, reason, branch } = req.body;

    const card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "Card not found." });
    }

    if (branch && card.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Card belongs to another branch." });
    }

    const now = new Date();
    card.status = "Revoked";

    const oldUrl = card.currentAssignment?.accessUrl || "";
    const oldTokenHash = card.currentAssignment?.tokenHash || "";

    // Invalidate access url and tokens
    if (card.currentAssignment) {
      card.currentAssignment.rawToken = "";
      card.currentAssignment.tokenHash = "";
      card.currentAssignment.accessUrl = "";
      card.currentAssignment.status = "Terminated";
      card.currentAssignment.isBlocked = true;
      card.currentAssignment.blockedReason = reason || "Card revoked by branch";
    }

    if (!card.notes) card.notes = "";
    card.notes += ` [Revoked on ${now.toISOString()} by ${staffName || "Staff"}: ${reason || "No reason specified"}]`;

    await card.save();
    emitNfcCardUpdated(card);

    // Also update order issuedCards record if associated
    if (card.orderId) {
      const order = await NfcCardOrder.findById(card.orderId);
      if (order && order.issuedCards) {
        order.issuedCards.forEach((c) => {
          if (c.cardId === card.cardId) {
            c.status = "Revoked";
            c.cardUrl = "";
            c.rawToken = "";
            c.tokenHash = "";
          }
        });
        order.statusHistory = order.statusHistory || [];
        order.statusHistory.push({
          status: "Card Revoked",
          timestamp: now,
          updatedBy: staffName || "Branch Staff",
          note: `Card ${card.cardId} was revoked: ${reason || "Branch security revocation"}`
        });
        await order.save();
        emitNfcOrderUpdated(order);
      }
    }

    return res.json({
      success: true,
      message: `Card ${card.cardId} has been revoked server-side immediately.`,
      card
    });
  } catch (err) {
    console.error("POST /api/nfc-card/branch/revoke-card error:", err);
    return res.status(500).json({ error: err.message || "Failed to revoke card." });
  }
});

/**
 * POST /api/nfc-card/branch/reissue-card-url/:cardId
 * Authorized staff reissues a fresh, cryptographically secure URL for a revoked or replacement card
 */
router.post("/branch/reissue-card-url/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const { staffId, staffName, branch, reason } = req.body;

    const card = await NfcCard.findOne({ cardId: String(cardId).trim() });
    if (!card) {
      return res.status(404).json({ error: "Card not found." });
    }

    if (branch && card.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Card belongs to another branch." });
    }

    const now = new Date();
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
    const newAccessUrl = `${frontendUrl}/driver-access/${rawToken}`;

    // Update Card record
    card.status = "Available";
    if (!card.currentAssignment) {
      card.currentAssignment = {};
    }
    card.currentAssignment.rawToken = rawToken;
    card.currentAssignment.tokenHash = tokenHash;
    card.currentAssignment.accessUrl = newAccessUrl;
    card.currentAssignment.status = "Scheduled";
    card.currentAssignment.isBlocked = false;
    card.currentAssignment.blockedReason = "";
    card.currentAssignment.assignedAt = now;
    card.currentAssignment.assignedBy = staffName || "Branch Staff";

    if (!card.notes) card.notes = "";
    card.notes += ` [Replacement URL reissued on ${now.toISOString()} by ${staffName || "Staff"}]`;

    await card.save();
    emitNfcCardUpdated(card);

    // Update Order record
    let updatedOrder = null;
    if (card.orderId) {
      const order = await NfcCardOrder.findById(card.orderId);
      if (order && order.issuedCards) {
        order.issuedCards.forEach((c) => {
          if (c.cardId === card.cardId) {
            c.cardUrl = newAccessUrl;
            c.rawToken = rawToken;
            c.tokenHash = tokenHash;
            c.status = "Pending Preparation";
            c.isPrepared = false;
          }
        });
        order.statusHistory = order.statusHistory || [];
        order.statusHistory.push({
          status: "Replacement URL Reissued",
          timestamp: now,
          updatedBy: staffName || "Branch Staff",
          note: `New secure access URL generated for card ${card.cardId}. Ready to write.`
        });
        await order.save();
        emitNfcOrderUpdated(order);
        updatedOrder = order;
      }
    }

    return res.json({
      success: true,
      message: `New replacement URL generated for card ${card.cardId}.`,
      cardId: card.cardId,
      newAccessUrl,
      card,
      order: updatedOrder
    });
  } catch (err) {
    console.error("POST /branch/reissue-card-url error:", err);
    return res.status(500).json({ error: err.message || "Failed to reissue replacement URL." });
  }
});

/**
 * GET /api/nfc-card/admin/orders
 * Admin view across all branches with filters
 */
router.get("/admin/orders", async (req, res) => {
  try {
    const filter = {};

    if (req.query.branch && req.query.branch !== "all") {
      filter.branch = new RegExp(`^${req.query.branch.trim()}$`, "i");
    }

    if (req.query.status && req.query.status !== "all") {
      filter.status = req.query.status;
    }

    if (req.query.paymentStatus && req.query.paymentStatus !== "all") {
      filter["payment.status"] = req.query.paymentStatus;
    }

    if (req.query.search) {
      const q = String(req.query.search).trim();
      filter.$or = [
        { orderNumber: new RegExp(q, "i") },
        { policyHolderNic: new RegExp(q, "i") },
        { policyHolderName: new RegExp(q, "i") }
      ];
    }

    const orders = await NfcCardOrder.find(filter).sort({ createdAt: -1 });
    return res.json({ success: true, orders });
  } catch (err) {
    console.error("GET /api/nfc-card/admin/orders error:", err);
    return res.status(500).json({ error: "Failed to fetch admin card orders." });
  }
});

// ==========================================
// 2. INVENTORY & CARD DETAILS
// ==========================================

/**
 * GET /api/nfc-card/inventory
 * List all issued physical cards eligible for assignment by policyholder
 */
router.get("/inventory", async (req, res) => {
  try {
    const nic = req.query.nic || req.query.policyHolderNic || req.headers["x-policy-holder-nic"];
    if (!nic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(nic).trim().toUpperCase();
    // Only return cards that have completed issuance (Available, Scheduled, Active, Temporarily Blocked, Expired)
    // Exclude cards still in "Pending Preparation"
    const cards = await NfcCard.find({
      policyHolderNic: cleanNic,
      status: { $in: ["Available", "Scheduled", "Active", "Temporarily Blocked", "Expired", "Revoked"] }
    }).sort({ createdAt: -1 });

    // Check each card for auto-expiry and update in-memory response
    const updatedCards = await Promise.all(
      cards.map(async (c) => {
        return await autoExpireCardIfNeeded(c);
      })
    );

    return res.json({ success: true, cards: updatedCards });
  } catch (err) {
    console.error("GET /api/nfc-card/inventory error:", err);
    return res.status(500).json({ error: "Failed to fetch card inventory." });
  }
});

/**
 * GET /api/nfc-card/card/:cardId
 * Fetch full card details including assignment history
 */
router.get("/card/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    let card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "NFC Card not found." });
    }

    card = await autoExpireCardIfNeeded(card);
    return res.json({ success: true, card });
  } catch (err) {
    console.error("GET /api/nfc-card/card/:cardId error:", err);
    return res.status(500).json({ error: "Failed to fetch card details." });
  }
});

// ==========================================
// 3. OTP VERIFICATION & ASSIGNMENT WORKFLOW
// ==========================================

/**
 * POST /api/nfc-card/request-assignment-otp
 * Generates secure OTP and sends it to Policy Holder's REGISTERED mobile (SMS) AND email ONLY.
 * Never sends OTP to the driver's phone or email.
 */
router.post("/request-assignment-otp", async (req, res) => {
  try {
    const { cardId, policyHolderNic } = req.body;
    if (!cardId || !policyHolderNic) {
      return res.status(400).json({ error: "cardId and policyHolderNic are required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const card = await NfcCard.findOne({ cardId: cardId.trim(), policyHolderNic: cleanNic });
    if (!card) {
      return res.status(404).json({ error: "Card not found or unauthorized." });
    }

    await autoExpireCardIfNeeded(card);

    if (card.status !== "Available" && card.status !== "Expired" && card.status !== "Inactive") {
      return res.status(400).json({
        error: `Card cannot receive a new activation right now. Current status is ${card.status}.`
      });
    }

    const result = await dispatchPolicyHolderActivationOtp({
      policyHolderNic: cleanNic,
      purpose: "NFC_CARD_ASSIGNMENT",
      driverType: "Optional",
      cardId: card.cardId,
      targetLabel: card.cardId
    });

    card.activationStatus = "PENDING_VERIFICATION";
    await card.save();

    const deliveryParts = [];
    if (result.smsDelivered) deliveryParts.push(`SMS (${result.phoneMasked})`);
    if (result.emailDelivered) deliveryParts.push(`Email (${result.emailMasked})`);

    return res.json({
      success: true,
      message:
        deliveryParts.length > 0
          ? `Security OTP sent to Policy Holder via ${deliveryParts.join(" & ")}.`
          : "OTP generated, but delivery failed on both channels. Please verify your registered phone/email and retry.",
      phoneMasked: result.phoneMasked,
      maskedPhone: result.phoneMasked,
      emailMasked: result.emailMasked,
      smsDelivered: result.smsDelivered,
      emailDelivered: result.emailDelivered,
      smsError: result.smsError,
      emailError: result.emailError,
      expiresAt: result.expiresAt
    });
  } catch (err) {
    console.error("POST /api/nfc-card/request-assignment-otp error:", err.message);
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to generate activation OTP." });
  }
});

/**
 * POST /api/nfc-card/request-activation-otp
 * Unified OTP trigger for BOTH Optional NFC Cards (cardId) and Permanent Drivers (registrationId).
 * Sends OTP to Policy Holder's REGISTERED SMS & Email ONLY.
 */
router.post("/request-activation-otp", async (req, res) => {
  try {
    const { policyHolderNic, driverType, cardId, registrationId } = req.body;
    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }
    const cleanNic = String(policyHolderNic).trim().toUpperCase();

    if (driverType === "Permanent" || registrationId) {
      if (!registrationId) {
        return res.status(400).json({ error: "registrationId is required for Permanent Driver activation." });
      }
      const reg = await ThirdPartyRegistration.findOne({ _id: registrationId, policyHolderNic: cleanNic });
      if (!reg) {
        return res.status(404).json({ error: "Permanent driver registration not found or unauthorized." });
      }
      if (reg.status !== "Approved" && reg.status !== "Scheduled") {
        return res.status(400).json({
          error: `Permanent driver pass must be Branch Approved before activation. Current status: ${reg.status}`
        });
      }
      if (reg.secureAccess?.isRevoked) {
        return res.status(400).json({ error: "Cannot activate a revoked driver pass." });
      }

      const result = await dispatchPolicyHolderActivationOtp({
        policyHolderNic: cleanNic,
        purpose: "PERMANENT_DRIVER_ACTIVATION",
        driverType: "Permanent",
        registrationId: String(reg._id),
        targetLabel: `${reg.requestReference} (${reg.driverDetails?.fullName || "Driver"})`
      });

      reg.activation = {
        ...(reg.activation?.toObject ? reg.activation.toObject() : reg.activation || {}),
        status: "PENDING_VERIFICATION"
      };
      await reg.save();
      emitThirdPartyRequestUpdated(reg);

      const deliveryParts = [];
      if (result.smsDelivered) deliveryParts.push(`SMS (${result.phoneMasked})`);
      if (result.emailDelivered) deliveryParts.push(`Email (${result.emailMasked})`);

      return res.json({
        success: true,
        message:
          deliveryParts.length > 0
            ? `Security OTP sent to Policy Holder via ${deliveryParts.join(" & ")}.`
            : "OTP generated, but delivery failed on both channels. Please verify your registered contact details and retry.",
        phoneMasked: result.phoneMasked,
        emailMasked: result.emailMasked,
        smsDelivered: result.smsDelivered,
        emailDelivered: result.emailDelivered,
        smsError: result.smsError,
        emailError: result.emailError,
        expiresAt: result.expiresAt
      });
    }

    // Optional NFC Card flow
    if (!cardId) {
      return res.status(400).json({ error: "cardId or registrationId is required." });
    }
    const card = await NfcCard.findOne({ cardId: String(cardId).trim(), policyHolderNic: cleanNic });
    if (!card) {
      return res.status(404).json({ error: "NFC card not found or unauthorized." });
    }
    await autoExpireCardIfNeeded(card);

    const result = await dispatchPolicyHolderActivationOtp({
      policyHolderNic: cleanNic,
      purpose: "NFC_CARD_ASSIGNMENT",
      driverType: "Optional",
      cardId: card.cardId,
      targetLabel: card.cardId
    });

    card.activationStatus = "PENDING_VERIFICATION";
    await card.save();

    const deliveryParts = [];
    if (result.smsDelivered) deliveryParts.push(`SMS (${result.phoneMasked})`);
    if (result.emailDelivered) deliveryParts.push(`Email (${result.emailMasked})`);

    return res.json({
      success: true,
      message:
        deliveryParts.length > 0
          ? `Security OTP sent to Policy Holder via ${deliveryParts.join(" & ")}.`
          : "OTP generated, but delivery failed on both channels. Please verify your registered contact details and retry.",
      phoneMasked: result.phoneMasked,
      emailMasked: result.emailMasked,
      smsDelivered: result.smsDelivered,
      emailDelivered: result.emailDelivered,
      smsError: result.smsError,
      emailError: result.emailError,
      expiresAt: result.expiresAt
    });
  } catch (err) {
    console.error("POST /api/nfc-card/request-activation-otp error:", err.message);
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to generate activation OTP." });
  }
});

/**
 * POST /api/nfc-card/activate-permanent-driver
 * Verifies Policy Holder OTP (SMS/Email) and activates a Permanent Driver's NFC card pass
 */
router.post("/activate-permanent-driver", async (req, res) => {
  try {
    const { registrationId, policyHolderNic, otp } = req.body;
    if (!registrationId || !policyHolderNic || !otp) {
      return res.status(400).json({ error: "registrationId, policyHolderNic, and otp are required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const reg = await ThirdPartyRegistration.findOne({ _id: registrationId, policyHolderNic: cleanNic });
    if (!reg) {
      return res.status(404).json({ error: "Permanent driver registration not found or unauthorized." });
    }
    if (reg.secureAccess?.isRevoked || reg.status === "Terminated") {
      return res.status(400).json({ error: "Cannot activate a revoked or terminated driver pass." });
    }

    const otpRecord = await verifyPolicyHolderActivationOtp({
      policyHolderNic: cleanNic,
      purpose: "PERMANENT_DRIVER_ACTIVATION",
      registrationId: String(reg._id),
      otp
    });

    const now = new Date();
    reg.activation = {
      status: "ACTIVE",
      activatedAt: now,
      activatedBy: cleanNic,
      otpVerifiedAt: now,
      otpVerificationId: otpRecord._id,
      deactivatedAt: null,
      deactivatedBy: "",
      deactivationReason: "",
      history: [
        ...((reg.activation && reg.activation.history) || []),
        {
          action: "ACTIVATED",
          timestamp: now,
          performedBy: cleanNic,
          note: "Permanent driver NFC card activated after Policy Holder SMS/Email OTP verification."
        }
      ]
    };

    await reg.save();
    emitThirdPartyRequestUpdated(reg);

    return res.json({
      success: true,
      message: `Permanent Driver NFC pass ${reg.requestReference} is now ACTIVE.`,
      request: reg
    });
  } catch (err) {
    console.error("POST /api/nfc-card/activate-permanent-driver error:", err.message);
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to activate permanent driver pass." });
  }
});

/**
 * POST /api/nfc-card/deactivate-permanent-driver/:registrationId
 * Deactivates a Permanent Driver's NFC card pass immediately (requires fresh OTP to reactivate)
 */
router.post("/deactivate-permanent-driver/:registrationId", async (req, res) => {
  try {
    const { registrationId } = req.params;
    const { policyHolderNic, reason } = req.body;
    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const reg = await ThirdPartyRegistration.findOne({ _id: registrationId, policyHolderNic: cleanNic });
    if (!reg) {
      return res.status(404).json({ error: "Permanent driver registration not found or unauthorized." });
    }

    const now = new Date();
    reg.activation = {
      ...(reg.activation?.toObject ? reg.activation.toObject() : reg.activation || {}),
      status: "DEACTIVATED",
      deactivatedAt: now,
      deactivatedBy: cleanNic,
      deactivationReason: reason || "Deactivated by Policy Holder",
      history: [
        ...((reg.activation && reg.activation.history) || []),
        {
          action: "DEACTIVATED",
          timestamp: now,
          performedBy: cleanNic,
          note: reason || "Permanent driver NFC card deactivated by Policy Holder."
        }
      ]
    };

    await reg.save();
    emitThirdPartyRequestUpdated(reg);

    return res.json({
      success: true,
      message: `Permanent Driver NFC pass ${reg.requestReference} has been deactivated.`,
      request: reg
    });
  } catch (err) {
    console.error("POST /api/nfc-card/deactivate-permanent-driver error:", err.message);
    return res.status(500).json({ error: err.message || "Failed to deactivate permanent driver pass." });
  }
});

/**
 * GET /api/nfc-card/otp-history
 * Returns masked OTP verification audit trail for Policy Holder (never exposes OTP hashes or codes)
 */
router.get("/otp-history", async (req, res) => {
  try {
    const nic = req.query.nic || req.query.policyHolderNic || req.headers["x-policy-holder-nic"];
    if (!nic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }
    const cleanNic = String(nic).trim().toUpperCase();
    const records = await OtpVerification.find({ policyHolderNic: cleanNic })
      .select("-otpHash")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return res.json({ success: true, history: records });
  } catch (err) {
    console.error("GET /api/nfc-card/otp-history error:", err.message);
    return res.status(500).json({ error: "Failed to fetch OTP verification history." });
  }
});

/**
 * POST /api/nfc-card/assign-driver
 * Validates Policy Holder OTP, assigns Optional/Temporary driver to physical card,
 * computes authoritative backend access duration, and activates card.
 */
router.post("/assign-driver", async (req, res) => {
  try {
    const {
      cardId,
      policyHolderNic,
      otp,
      driverName,
      driverPhone,
      driverAddress,
      driverNic,
      driverPhoto,
      vehiclePlate,
      startDate,
      endDate,
      durationType,
      reason
    } = req.body;

    if (!cardId || !policyHolderNic || !otp || !driverName || !driverPhone || !vehiclePlate) {
      return res.status(400).json({
        error: "cardId, policyHolderNic, otp, driverName, driverPhone, and vehiclePlate are required."
      });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const cleanPlate = String(vehiclePlate).trim().toUpperCase();

    // 1. Verify Card Eligibility
    let card = await NfcCard.findOne({ cardId: cardId.trim(), policyHolderNic: cleanNic });
    if (!card) {
      return res.status(404).json({ error: "Card not found or unauthorized." });
    }

    await autoExpireCardIfNeeded(card);
    if (card.status !== "Available" && card.status !== "Expired" && card.status !== "Inactive") {
      return res.status(400).json({
        error: `Card is currently in status "${card.status}". Only Available, Inactive, or Expired cards can be activated for a new driver.`
      });
    }

    // 2. Validate Policy Holder OTP (strict expiry, attempts, single-use, audit trail preserved)
    const otpRecord = await verifyPolicyHolderActivationOtp({
      policyHolderNic: cleanNic,
      purpose: "NFC_CARD_ASSIGNMENT",
      cardId: card.cardId,
      otp
    });

    // 3. Authoritatively compute/validate Optional Driver access duration on the backend
    // Access duration begins ONLY now after OTP verification!
    const { start, end, normalizedDurationType } = resolveOptionalAccessDates({
      durationType: durationType || "1 Week",
      startDate,
      endDate
    });

    // 4. Validate Vehicle Ownership & Approval
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policyholder user record not found." });
    }

    const matchedVehicle = (user.vehicles || []).find(
      (v) => v.numberPlate?.replace(/\s+/g, "").toUpperCase() === cleanPlate.replace(/\s+/g, "").toUpperCase()
    );

    if (!matchedVehicle) {
      return res.status(403).json({
        error: `Vehicle ${cleanPlate} does not belong to your authorized registered vehicles.`
      });
    }

    // 5. Handle optional driver photo upload if base64 provided
    let uploadedPhotoUrl = driverPhoto || "";
    if (driverPhoto && driverPhoto.startsWith("data:image")) {
      try {
        uploadedPhotoUrl = await uploadToCloudinary(driverPhoto, "nfc_drivers");
      } catch (uploadErr) {
        console.warn("Driver photo upload error, retaining original:", uploadErr.message);
      }
    }

    // 6. Preserve the physical NFC card's encoded token so tapping the physical card
    // immediately opens the newly activated driver's portal without re-encoding the card!
    const assignmentId = `ASG-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const rawToken = card.currentAssignment?.rawToken || crypto.randomBytes(32).toString("hex");
    const tokenHash = card.currentAssignment?.tokenHash || crypto.createHash("sha256").update(rawToken).digest("hex");

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
    const accessUrl = `${frontendUrl}/driver-access/${rawToken}`;

    const now = new Date();
    const isAlreadyStarted = now >= start;
    const initialStatus = isAlreadyStarted ? "Active" : "Scheduled";

    // 7. If card had prior assignment, archive it into assignmentHistory (avoid duplicating already-archived Expired record)
    if (card.currentAssignment?.assignmentId && card.currentAssignment.status !== "Expired") {
      card.assignmentHistory = card.assignmentHistory || [];
      card.assignmentHistory.push({
        assignmentId: card.currentAssignment.assignmentId,
        driverName: card.currentAssignment.driverName,
        driverPhone: card.currentAssignment.driverPhone,
        driverNic: card.currentAssignment.driverNic,
        driverAddress: card.currentAssignment.driverAddress,
        driverPhoto: card.currentAssignment.driverPhoto,
        vehiclePlate: card.currentAssignment.vehiclePlate,
        vehicleType: card.currentAssignment.vehicleType,
        vehicleModel: card.currentAssignment.vehicleModel,
        startDate: card.currentAssignment.startDate,
        endDate: card.currentAssignment.endDate,
        durationType: card.currentAssignment.durationType,
        reason: card.currentAssignment.reason,
        status: card.currentAssignment.status || "Expired",
        assignedAt: card.currentAssignment.assignedAt || now,
        endedAt: now,
        endReason: "Reassigned to new driver",
        assignedBy: card.currentAssignment.assignedBy,
        events: []
      });
    }

    // 8. Update Physical Card with OTP-Verified Activation
    card.status = initialStatus;
    card.activationStatus = "ACTIVE";
    card.activatedAt = now;
    card.activatedBy = cleanNic;
    card.currentAssignment = {
      assignmentId,
      driverName: String(driverName).trim(),
      driverPhone: String(driverPhone).trim(),
      driverNic: String(driverNic || "").trim(),
      driverAddress: String(driverAddress || "").trim(),
      driverPhoto: uploadedPhotoUrl,
      vehiclePlate: cleanPlate,
      vehicleType: matchedVehicle.vehicleType || "Car",
      vehicleModel: [matchedVehicle.company, matchedVehicle.model].filter(Boolean).join(" ") || "Vehicle",
      startDate: start,
      endDate: end,
      durationType: normalizedDurationType,
      reason: reason || "Temporary driver authorization",
      status: initialStatus,
      isBlocked: false,
      blockedAt: null,
      blockedReason: "",
      expiryAlertSent: false,
      otpVerifiedAt: now,
      tokenHash,
      rawToken,
      accessUrl,
      assignedAt: now,
      assignedBy: cleanNic
    };

    card.activationHistory = card.activationHistory || [];
    card.activationHistory.push({
      action: "ACTIVATED",
      assignmentId,
      driverName: String(driverName).trim(),
      vehiclePlate: cleanPlate,
      performedBy: cleanNic,
      otpVerificationId: otpRecord._id,
      timestamp: now,
      note: `Activated with duration ${normalizedDurationType} (${start.toISOString()} to ${end.toISOString()})`
    });

    card.lastActivity = now;
    await card.save();
    emitNfcCardUpdated(card);

    // 9. Send Confirmation SMS to Policyholder
    const phPhone = user.mobile || user.phone;
    const phName = user.fullName || `${user.firstName || ""} ${user.lastName || ""}`.trim() || "Policyholder";
    if (phPhone) {
      sendSms({
        phone: phPhone,
        message: `[SANASA NFC GATEWAY]\nDear ${phName},\nTemporary driver ${driverName} was successfully assigned to NFC Card ${card.cardId} for vehicle ${cleanPlate}.\n• Status: ${initialStatus}\n• Duration: Valid until ${end.toLocaleDateString("en-LK")}\n• No branch approval required.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: phName,
        eventType: "nfc_assignment_success"
      }).catch((e) => console.warn("Policyholder assignment SMS error:", e.message));
    }

    // 10. Send SMS to Temporary Driver with Secure Portal Link
    if (driverPhone) {
      sendSms({
        phone: driverPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${driverName},\nYou have been authorized by ${user.fullName} to operate vehicle ${cleanPlate} via Digital NFC Card ${card.cardId}.\n• Valid: ${start.toLocaleDateString("en-LK")} to ${end.toLocaleDateString("en-LK")}\n• Portal Pass: ${accessUrl}\n24/7 Assistance: 0725 575 575`,
        recipientType: "ThirdPartyDriver",
        recipientName: driverName,
        eventType: "nfc_driver_welcome"
      }).catch((e) => console.warn("Driver welcome SMS error:", e.message));
    }

    return res.status(200).json({
      success: true,
      message: `Driver ${driverName} assigned and activated successfully on Card ${card.cardId}.`,
      card,
      assignment: card.currentAssignment
    });
  } catch (err) {
    console.error("POST /api/nfc-card/assign-driver error:", err);
    return res.status(500).json({ error: err.message || "Failed to assign driver to NFC card." });
  }
});

// ==========================================
// 4. ACCESS CONTROLS (BLOCK, UNBLOCK, TERMINATE)
// ==========================================

/**
 * POST /api/nfc-card/block-assignment/:cardId
 * Temporarily blocks driver without altering end date or removing history
 */
router.post("/block-assignment/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const { policyHolderNic, reason } = req.body;

    const card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "NFC card not found." });
    }

    if (policyHolderNic && card.policyHolderNic !== String(policyHolderNic).trim().toUpperCase()) {
      return res.status(403).json({ error: "Unauthorized access to this card." });
    }

    if (!card.currentAssignment?.assignmentId || card.status === "Available") {
      return res.status(400).json({ error: "Card has no active assignment to block." });
    }

    const now = new Date();
    card.status = "Temporarily Blocked";
    card.currentAssignment.isBlocked = true;
    card.currentAssignment.blockedAt = now;
    card.currentAssignment.blockedReason = reason || "Temporarily blocked by policyholder";
    card.currentAssignment.status = "Temporarily Blocked";

    await card.save();
    emitNfcCardUpdated(card);

    return res.json({
      success: true,
      message: `Card ${card.cardId} assignment temporarily blocked. Driver access is suspended.`,
      card
    });
  } catch (err) {
    console.error("POST /block-assignment error:", err);
    return res.status(500).json({ error: "Failed to block card assignment." });
  }
});

/**
 * POST /api/nfc-card/unblock-assignment/:cardId
 * Restores access only if assignment is still valid and within its time window
 */
router.post("/unblock-assignment/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const { policyHolderNic } = req.body;

    let card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "NFC card not found." });
    }

    if (policyHolderNic && card.policyHolderNic !== String(policyHolderNic).trim().toUpperCase()) {
      return res.status(403).json({ error: "Unauthorized access to this card." });
    }

    card = await autoExpireCardIfNeeded(card);
    if (!card.currentAssignment?.assignmentId || card.status === "Available") {
      return res.status(400).json({ error: "Card has no active assignment to unblock." });
    }

    const now = new Date();
    if (new Date(card.currentAssignment.endDate) <= now) {
      return res.status(400).json({
        error: "Cannot unblock: this assignment has already reached its duration expiry date."
      });
    }

    const newStatus = now >= new Date(card.currentAssignment.startDate) ? "Active" : "Scheduled";

    card.status = newStatus;
    card.currentAssignment.isBlocked = false;
    card.currentAssignment.blockedAt = null;
    card.currentAssignment.blockedReason = "";
    card.currentAssignment.status = newStatus;

    await card.save();
    emitNfcCardUpdated(card);

    return res.json({
      success: true,
      message: `Card ${card.cardId} assignment unblocked successfully. Status restored to ${newStatus}.`,
      card
    });
  } catch (err) {
    console.error("POST /unblock-assignment error:", err);
    return res.status(500).json({ error: "Failed to unblock card assignment." });
  }
});

/**
 * POST /api/nfc-card/terminate-assignment/:cardId
 * Permanently terminates current assignment, revoking driver access and freeing card for reuse
 */
router.post("/terminate-assignment/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const { policyHolderNic, reason } = req.body;

    const card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "NFC card not found." });
    }

    if (policyHolderNic && card.policyHolderNic !== String(policyHolderNic).trim().toUpperCase()) {
      return res.status(403).json({ error: "Unauthorized access to this card." });
    }

    if (!card.currentAssignment?.assignmentId) {
      return res.status(400).json({ error: "Card has no active assignment to terminate." });
    }

    const now = new Date();
    const terminatedAsg = {
      assignmentId: card.currentAssignment.assignmentId,
      driverName: card.currentAssignment.driverName,
      driverPhone: card.currentAssignment.driverPhone,
      driverNic: card.currentAssignment.driverNic,
      driverAddress: card.currentAssignment.driverAddress,
      driverPhoto: card.currentAssignment.driverPhoto,
      vehiclePlate: card.currentAssignment.vehiclePlate,
      vehicleType: card.currentAssignment.vehicleType,
      vehicleModel: card.currentAssignment.vehicleModel,
      startDate: card.currentAssignment.startDate,
      endDate: card.currentAssignment.endDate,
      durationType: card.currentAssignment.durationType,
      reason: card.currentAssignment.reason,
      status: "Terminated",
      assignedAt: card.currentAssignment.assignedAt,
      endedAt: now,
      endReason: reason || "Terminated by policyholder",
      assignedBy: card.currentAssignment.assignedBy,
      events: [
        {
          eventType: "Terminated",
          timestamp: now,
          performedBy: String(policyHolderNic || "PolicyHolder"),
          note: reason || "Terminated permanently by policyholder"
        }
      ]
    };

    card.assignmentHistory = card.assignmentHistory || [];
    card.assignmentHistory.push(terminatedAsg);

    // Free physical card record for reassignment, and set strictly INACTIVE until fresh OTP activation!
    card.status = "Available";
    card.activationStatus = "DEACTIVATED";
    card.deactivatedAt = now;
    card.deactivatedBy = String(policyHolderNic || "PolicyHolder");
    card.deactivationReason = reason || "Terminated by policyholder";
    card.activationHistory = card.activationHistory || [];
    card.activationHistory.push({
      action: "DEACTIVATED",
      assignmentId: terminatedAsg.assignmentId,
      driverName: terminatedAsg.driverName,
      vehiclePlate: terminatedAsg.vehiclePlate,
      performedBy: String(policyHolderNic || "PolicyHolder"),
      timestamp: now,
      note: reason || "Assignment terminated by Policy Holder"
    });
    card.currentAssignment = {
      assignmentId: "",
      driverName: "",
      driverPhone: "",
      driverNic: "",
      driverAddress: "",
      driverPhoto: "",
      vehiclePlate: "",
      vehicleType: "",
      vehicleModel: "",
      startDate: null,
      endDate: null,
      durationType: "",
      reason: "",
      status: "None",
      isBlocked: false,
      blockedAt: null,
      blockedReason: "",
      tokenHash: card.currentAssignment?.tokenHash || "",
      rawToken: card.currentAssignment?.rawToken || "",
      accessUrl: card.currentAssignment?.accessUrl || "",
      assignedAt: null,
      assignedBy: ""
    };

    await card.save();
    emitNfcCardUpdated(card);

    return res.json({
      success: true,
      message: `Assignment terminated. Physical card ${card.cardId} is now Available for new driver assignment.`,
      card
    });
  } catch (err) {
    console.error("POST /terminate-assignment error:", err);
    return res.status(500).json({ error: "Failed to terminate card assignment." });
  }
});

/**
 * GET /api/nfc-card/history/:cardId
 * Return complete assignment history for physical card
 */
router.get("/history/:cardId", async (req, res) => {
  try {
    const { cardId } = req.params;
    const card = await NfcCard.findOne({ cardId: cardId.trim() });
    if (!card) {
      return res.status(404).json({ error: "NFC card not found." });
    }

    return res.json({
      success: true,
      cardId: card.cardId,
      currentAssignment: card.currentAssignment,
      assignmentHistory: card.assignmentHistory || []
    });
  } catch (err) {
    console.error("GET /history/:cardId error:", err);
    return res.status(500).json({ error: "Failed to fetch card assignment history." });
  }
});

// ==========================================
// 5. SANASA NFC WRITER INTEGRATION APIS
// ==========================================

/**
 * POST /api/nfc-card/writer/pairing/generate-code
 * Web portal generates a short-lived, single-use 6-character pairing code
 */
router.post("/writer/pairing/generate-code", async (req, res) => {
  try {
    const { staffId, staffName, staffEmail, branch } = req.body;
    if (!staffId || !branch) {
      return res.status(400).json({ error: "staffId and branch are required to generate pairing code." });
    }

    const cleanBranch = String(branch).trim();
    const cleanStaffId = String(staffId).trim();

    // Expire any existing pending pairing sessions for this staff/branch
    await NfcWriterPairing.deleteMany({
      staffId: cleanStaffId,
      branch: cleanBranch,
      status: "Pending"
    });

    // Generate 6-character uppercase alphanumeric code (e.g. 7X3M9A)
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // excludes ambiguous 0, O, 1, I
    let pairingCode = "";
    const randomBytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) {
      pairingCode += chars[randomBytes[i] % chars.length];
    }

    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes TTL

    const pairing = new NfcWriterPairing({
      pairingCode,
      staffId: cleanStaffId,
      staffName: staffName || "Branch Staff",
      staffEmail: staffEmail || "",
      branch: cleanBranch,
      status: "Pending",
      expiresAt
    });

    await pairing.save();
    emitNfcPairingUpdated(pairing);

    return res.json({
      success: true,
      pairingCode,
      expiresAt,
      branch: cleanBranch,
      staffName: pairing.staffName
    });
  } catch (err) {
    console.error("POST /writer/pairing/generate-code error:", err);
    return res.status(500).json({ error: "Failed to generate device pairing code." });
  }
});

/**
 * POST /api/nfc-card/writer/pairing/pair
 * Android NFC Writer app submits pairing code to securely bind with branch session
 */
router.post("/writer/pairing/pair", async (req, res) => {
  try {
    const { pairingCode, deviceId, deviceName, staffId, branch } = req.body;
    if (!pairingCode) {
      return res.status(400).json({ error: "pairingCode is required." });
    }

    const cleanCode = String(pairingCode).trim().toUpperCase();
    const pairing = await NfcWriterPairing.findOne({
      pairingCode: cleanCode,
      status: "Pending"
    });

    if (!pairing) {
      return res.status(404).json({ error: "Invalid or expired pairing code. Please generate a new code on the portal." });
    }

    if (new Date() > pairing.expiresAt) {
      pairing.status = "Expired";
      await pairing.save();
      return res.status(400).json({ error: "Pairing code has expired. Please generate a new code." });
    }

    const now = new Date();
    pairing.status = "Paired";
    pairing.deviceId = String(deviceId || `android-${crypto.randomBytes(4).toString("hex")}`).trim();
    pairing.deviceName = String(deviceName || "Android NFC Device").trim();
    pairing.pairedAt = now;
    pairing.lastSeenAt = now;
    pairing.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // Active for 24-hour shift

    await pairing.save();
    emitNfcPairingUpdated(pairing);

    return res.json({
      success: true,
      message: `Device successfully paired to ${pairing.branch} branch!`,
      pairing: {
        pairingId: pairing._id,
        branch: pairing.branch,
        staffId: pairing.staffId,
        staffName: pairing.staffName,
        deviceId: pairing.deviceId,
        deviceName: pairing.deviceName,
        pairedAt: pairing.pairedAt
      }
    });
  } catch (err) {
    console.error("POST /writer/pairing/pair error:", err);
    return res.status(500).json({ error: "Failed to pair device." });
  }
});

/**
 * GET /api/nfc-card/writer/pairing/status
 * Check current pairing status for branch/staff
 */
router.get("/writer/pairing/status", async (req, res) => {
  try {
    const { branch, staffId, deviceId } = req.query;
    if (!branch && !staffId && !deviceId) {
      return res.status(400).json({ error: "branch, staffId, or deviceId required." });
    }

    const filter = { status: "Paired" };
    if (deviceId) {
      filter.deviceId = String(deviceId).trim();
    } else if (staffId) {
      filter.staffId = String(staffId).trim();
    } else if (branch) {
      filter.branch = new RegExp(`^${String(branch).trim()}$`, "i");
    }

    const pairing = await NfcWriterPairing.findOne(filter).sort({ pairedAt: -1 });
    if (!pairing || (pairing.expiresAt && new Date() > pairing.expiresAt)) {
      return res.json({ paired: false, message: "No active paired device found." });
    }

    return res.json({
      paired: true,
      pairing: {
        pairingId: pairing._id,
        branch: pairing.branch,
        staffId: pairing.staffId,
        staffName: pairing.staffName,
        deviceId: pairing.deviceId,
        deviceName: pairing.deviceName,
        pairedAt: pairing.pairedAt,
        lastSeenAt: pairing.lastSeenAt
      }
    });
  } catch (err) {
    console.error("GET /writer/pairing/status error:", err);
    return res.status(500).json({ error: "Failed to fetch pairing status." });
  }
});

/**
 * POST /api/nfc-card/writer/pairing/unpair
 * Safe unpair action from website or phone
 */
router.post("/writer/pairing/unpair", async (req, res) => {
  try {
    const { staffId, branch, deviceId } = req.body;
    const filter = { status: "Paired" };

    if (deviceId) filter.deviceId = String(deviceId).trim();
    else if (staffId) filter.staffId = String(staffId).trim();
    else if (branch) filter.branch = new RegExp(`^${String(branch).trim()}$`, "i");

    const pairing = await NfcWriterPairing.findOne(filter);
    if (pairing) {
      pairing.status = "Revoked";
      await pairing.save();
      emitNfcPairingUpdated(pairing);
    }

    return res.json({ success: true, message: "Device successfully unpaired." });
  } catch (err) {
    console.error("POST /writer/pairing/unpair error:", err);
    return res.status(500).json({ error: "Failed to unpair device." });
  }
});

/**
 * POST /api/nfc-card/writer/transfer-job
 * Website initiates authenticated transfer of single card to paired NFC Writer phone
 */
router.post("/writer/transfer-job", async (req, res) => {
  try {
    const { orderId, cardId, registrationId, staffId, staffName, branch } = req.body;

    // ── FLOW A: Permanent Third-Party Driver Registration NFC Link Transfer ──
    if (registrationId && !orderId) {
      const reg = await ThirdPartyRegistration.findById(registrationId);
      if (!reg) {
        return res.status(404).json({ error: "Third-party driver registration not found." });
      }
      if (branch && reg.branch && reg.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
        return res.status(403).json({ error: "Unauthorized: Registration belongs to another branch." });
      }
      if (reg.status !== "Approved") {
        return res.status(400).json({ error: "Only approved driver registrations can be sent to the NFC Writer app." });
      }
      if (reg.secureAccess?.isRevoked) {
        return res.status(400).json({ error: "This driver's access token has been revoked." });
      }
      const driverAccessUrl = reg.secureAccess?.accessUrl || "";
      if (!driverAccessUrl) {
        return res.status(400).json({ error: "Driver access URL has not been generated yet." });
      }

      const refCode = reg.requestReference || `TPR-${String(reg._id).slice(-6).toUpperCase()}`;
      const jobId = `JOB-NFC-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 min TTL
      const targetBranch = reg.branch || branch || "Galle";
      const displayName = reg.driverDetails?.fullName || reg.policyHolderName || "Authorized Driver";

      await NfcTransferJob.updateMany(
        { cardId: refCode, status: { $in: ["Pending", "Received", "Writing"] } },
        { $set: { status: "Cancelled" } }
      );

      const job = new NfcTransferJob({
        jobId,
        orderId: null,
        registrationId: reg._id,
        orderNumber: refCode,
        cardId: refCode,
        cardUrl: driverAccessUrl,
        policyHolderName: displayName,
        branch: targetBranch,
        staffId: staffId || "branch-staff",
        staffName: staffName || "Branch Staff",
        status: "Pending",
        expiresAt
      });

      await job.save();

      // Automatically advance Permanent Driver NFC issuance stage to "NFC Encoding"
      if (
        !reg.nfcIssuance?.stage ||
        reg.nfcIssuance.stage === "Not Started" ||
        reg.nfcIssuance.stage === "Branch Approved"
      ) {
        reg.nfcIssuance = {
          ...(reg.nfcIssuance?.toObject ? reg.nfcIssuance.toObject() : reg.nfcIssuance || {}),
          stage: "NFC Encoding",
          encodingStartedAt: new Date()
        };
        await reg.save();
        emitThirdPartyRequestUpdated(reg);
      }

      emitNfcTransferJob(job);
      emitNfcTransferStatus(job);

      try {
        const activePairings = await NfcWriterPairing.find({
          status: "Paired",
          branch: new RegExp(`^${targetBranch}$`, "i"),
          pushToken: { $exists: true, $ne: "" }
        }).lean();

        const messages = activePairings
          .map((p) => ({
            to: p.pushToken,
            title: "New Driver NFC Link Transferred",
            body: `Driver pass ${refCode} (${displayName}) is ready to write on your NFC Writer app.`,
            data: {
              jobId: job.jobId,
              cardId: job.cardId,
              cardUrl: job.cardUrl,
              registrationId: String(reg._id),
              orderNumber: job.orderNumber,
              policyHolderName: job.policyHolderName
            },
            sound: "default",
            priority: "high",
            channelId: "default"
          }))
          .filter((m) => m.to && m.to.length > 0);

        if (messages.length > 0) {
          sendExpoPushMessages(messages).catch((err) =>
            console.warn("NFC Push send error:", err.message)
          );
        }
      } catch (pushErr) {
        console.warn("NFC push notification dispatch warning:", pushErr.message);
      }

      return res.status(201).json({
        success: true,
        message: `Driver link ${refCode} sent to paired NFC Writer phone.`,
        job
      });
    }

    // ── FLOW B: Optional NFC Card Order Transfer (Existing Flow) ──
    if (!orderId || !cardId) {
      return res.status(400).json({ error: "orderId and cardId (or registrationId) are required." });
    }

    const order = await NfcCardOrder.findById(orderId);
    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }

    if (branch && order.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Order belongs to another branch." });
    }

    // Find card URL from order or NfcCard collection
    let cardUrl = "";
    const issuedMatch = (order.issuedCards || []).find((c) => c.cardId === cardId);
    if (issuedMatch && issuedMatch.cardUrl) {
      cardUrl = issuedMatch.cardUrl;
    } else {
      const dbCard = await NfcCard.findOne({ cardId });
      if (dbCard?.currentAssignment?.accessUrl) {
        cardUrl = dbCard.currentAssignment.accessUrl;
      }
    }

    if (!cardUrl) {
      const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
      const rawToken = crypto.randomBytes(32).toString("hex");
      cardUrl = `${frontendUrl}/driver-access/${rawToken}`;
    }

    const jobId = `JOB-NFC-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 min TTL

    // Cancel any prior pending job for this card
    await NfcTransferJob.updateMany(
      { cardId, status: { $in: ["Pending", "Received", "Writing"] } },
      { $set: { status: "Cancelled" } }
    );

    const job = new NfcTransferJob({
      jobId,
      orderId: order._id,
      orderNumber: order.orderNumber,
      cardId,
      cardUrl,
      policyHolderName: order.policyHolderName,
      branch: order.branch,
      staffId: staffId || "",
      staffName: staffName || "Branch Staff",
      status: "Pending",
      expiresAt
    });

    await job.save();

    // Automatically advance order from Approved -> Processing (NFC Encoding) when sent to NFC Writer
    if (order.status === "Approved") {
      order.status = "Processing";
      order.statusHistory = order.statusHistory || [];
      order.statusHistory.push({
        status: "Processing",
        timestamp: new Date(),
        updatedBy: staffName || "Branch Staff",
        note: `Card ${cardId} sent to SANASA NFC Writer app — NFC Encoding started automatically.`
      });
      await order.save();
      emitNfcOrderUpdated(order);
    }

    // Broadcast transfer job via Socket.IO directly to paired staff and branch rooms
    emitNfcTransferJob(job);
    emitNfcTransferStatus(job);

    // Send real Android Push Notification to paired phones if registered
    try {
      const activePairings = await NfcWriterPairing.find({
        status: "Paired",
        branch: new RegExp(`^${order.branch}$`, "i"),
        pushToken: { $exists: true, $ne: "" }
      }).lean();

      const messages = activePairings
        .map((p) => ({
          to: p.pushToken,
          title: "New NFC Card Transferred",
          body: `Card ${cardId} is ready to write for ${job.policyHolderName || "Vehicle Claim"}.`,
          data: {
            jobId: job.jobId,
            cardId: job.cardId,
            cardUrl: job.cardUrl,
            orderId: String(job.orderId),
            orderNumber: job.orderNumber,
            policyHolderName: job.policyHolderName
          },
          sound: "default",
          priority: "high",
          channelId: "default"
        }))
        .filter((m) => m.to && m.to.length > 0);

      if (messages.length > 0) {
        sendExpoPushMessages(messages).catch((err) =>
          console.warn("NFC Push send error:", err.message)
        );
      }
    } catch (pushErr) {
      console.warn("NFC push notification dispatch warning:", pushErr.message);
    }

    return res.status(201).json({
      success: true,
      message: `Card ${cardId} sent to paired NFC Writer phone.`,
      job
    });
  } catch (err) {
    console.error("POST /writer/transfer-job error:", err);
    return res.status(500).json({ error: err.message || "Failed to create transfer job." });
  }
});

/**
 * POST /api/nfc-card/writer/register-push-token
 * Android app registers its Expo push token for paired staff device
 */
router.post("/writer/register-push-token", async (req, res) => {
  try {
    const { pushToken, staffId, branch, deviceName } = req.body;
    if (!pushToken) {
      return res.status(400).json({ error: "pushToken is required." });
    }

    if (staffId) {
      await NfcWriterPairing.updateMany(
        { staffId },
        { $set: { pushToken, deviceName: deviceName || "Android Phone" } }
      );
    }

    if (branch) {
      await NfcWriterPairing.updateMany(
        { branch: new RegExp(`^${branch}$`, "i"), status: "Paired" },
        { $set: { pushToken, deviceName: deviceName || "Android Phone" } }
      );
    }

    return res.json({ success: true, message: "Push token registered successfully." });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to register push token." });
  }
});

/**
 * GET /api/nfc-card/writer/pending-jobs
 * Android NFC Writer app fetches queue of cards awaiting writing
 */
router.get("/writer/pending-jobs", async (req, res) => {
  try {
    const { branch, staffId } = req.query;
    if (!branch && !staffId) {
      return res.status(400).json({ error: "branch or staffId is required." });
    }

    const filter = {
      status: { $in: ["Pending", "Received", "Writing"] },
      expiresAt: { $gt: new Date() }
    };

    if (branch) {
      filter.branch = new RegExp(`^${String(branch).trim()}$`, "i");
    }

    const jobs = await NfcTransferJob.find(filter).sort({ createdAt: -1 });
    return res.json({ success: true, jobs });
  } catch (err) {
    console.error("GET /writer/pending-jobs error:", err);
    return res.status(500).json({ error: "Failed to fetch pending transfer jobs." });
  }
});

/**
 * POST /api/nfc-card/writer/permanent-stage/:registrationId
 * Branch Staff manually updates Permanent Driver NFC issuance stage to "Ready for Pickup" or "Handed Over"
 */
router.post("/writer/permanent-stage/:registrationId", async (req, res) => {
  try {
    const { registrationId } = req.params;
    const { stage, staffName, branch, handedOverTo, notes } = req.body;

    if (!["Ready for Pickup", "Handed Over"].includes(stage)) {
      return res.status(400).json({ error: "stage must be 'Ready for Pickup' or 'Handed Over'." });
    }

    const reg = await ThirdPartyRegistration.findById(registrationId);
    if (!reg) {
      return res.status(404).json({ error: "Permanent driver registration not found." });
    }

    if (branch && reg.branch && reg.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({ error: "Unauthorized: Registration belongs to another branch." });
    }

    if (reg.status !== "Approved") {
      return res.status(400).json({ error: "Only approved permanent driver registrations can update NFC pickup/handover status." });
    }

    const now = new Date();
    const existingIssuance = reg.nfcIssuance?.toObject ? reg.nfcIssuance.toObject() : reg.nfcIssuance || {};

    if (stage === "Ready for Pickup") {
      reg.nfcIssuance = {
        ...existingIssuance,
        stage: "Ready for Pickup",
        readyForPickupAt: now,
        readyUpdatedBy: staffName || "Branch Staff"
      };
      await reg.save();

      // Notify policyholder via SMS if phone is available
      const notifyPhone = reg.policyHolderPhone || reg.driverDetails?.phoneNumber;
      if (notifyPhone) {
        sendSms({
          phone: notifyPhone,
          message: `[SANASA GENERAL INSURANCE]\nDear ${reg.policyHolderName || reg.driverDetails?.fullName || "Customer"},\nYour Permanent Driver NFC Card (${reg.requestReference}) for ${reg.driverDetails?.fullName || "driver"} is now READY FOR PICKUP at ${reg.branch || "your"} Branch.\nHotline: 0725 575 575`,
          recipientType: "PolicyHolder",
          recipientName: reg.policyHolderName || reg.driverDetails?.fullName || "",
          eventType: "permanent_nfc_ready"
        }).catch((e) => console.warn("Permanent NFC ready SMS error:", e.message));
      }
    } else if (stage === "Handed Over") {
      reg.nfcIssuance = {
        ...existingIssuance,
        stage: "Handed Over",
        readyForPickupAt: existingIssuance.readyForPickupAt || now,
        handedOverAt: now,
        handedOverTo: handedOverTo || reg.policyHolderName || reg.driverDetails?.fullName || "Recipient",
        handedOverBy: staffName || "Branch Staff",
        handoverNotes: notes || "Physical NFC card handed over at branch counter."
      };
      await reg.save();
    }

    emitThirdPartyRequestUpdated(reg);

    return res.json({
      success: true,
      message: `Driver pass ${reg.requestReference} updated to ${stage}.`,
      registration: reg
    });
  } catch (err) {
    console.error("POST /writer/permanent-stage error:", err);
    return res.status(500).json({ error: err.message || "Failed to update permanent driver NFC stage." });
  }
});

/**
 * GET /api/nfc-card/writer/job-by-card/:cardId
 * Returns the latest NFC transfer job status for a cardId or permanent driver reference (e.g. TPR-2026-0001)
 */
router.get("/writer/job-by-card/:cardId", async (req, res) => {
  try {
    const cleanCardId = String(req.params.cardId || "").trim();
    if (!cleanCardId) {
      return res.status(400).json({ error: "cardId is required." });
    }

    const latestJob = await NfcTransferJob.findOne({ cardId: cleanCardId })
      .sort({ createdAt: -1 })
      .lean();

    return res.json({
      success: true,
      job: latestJob || null
    });
  } catch (err) {
    console.error("GET /writer/job-by-card error:", err);
    return res.status(500).json({ error: "Failed to fetch transfer job status." });
  }
});

/**
 * POST /api/nfc-card/writer/job-status
 * App updates status: Received -> Writing -> Failed
 */
router.post("/writer/job-status", async (req, res) => {
  try {
    const { jobId, status, errorMessage, deviceId } = req.body;
    if (!jobId || !status) {
      return res.status(400).json({ error: "jobId and status are required." });
    }

    const job = await NfcTransferJob.findOne({ jobId: String(jobId).trim() });
    if (!job) {
      return res.status(404).json({ error: "Transfer job not found." });
    }

    job.status = status;
    if (errorMessage) job.errorMessage = String(errorMessage);
    if (deviceId) job.deviceId = String(deviceId);

    await job.save();
    emitNfcTransferStatus(job);

    return res.json({ success: true, job });
  } catch (err) {
    console.error("POST /writer/job-status error:", err);
    return res.status(500).json({ error: "Failed to update job status." });
  }
});

/**
 * POST /api/nfc-card/writer/complete
 * Phone writes tag, reads back URI, confirms equality, and synchronizes with backend
 */
router.post("/writer/complete", async (req, res) => {
  try {
    const {
      jobId,
      cardId,
      orderId,
      readBackUrl,
      tagUid,
      tagTech,
      staffId,
      staffName,
      branch
    } = req.body;

    if (!cardId || !readBackUrl) {
      return res.status(400).json({ error: "cardId and readBackUrl are required." });
    }

    const cleanCardId = String(cardId).trim();
    const cleanReadBackUrl = String(readBackUrl).trim();

    // 1. Locate Card record (Optional NfcCard OR Permanent ThirdPartyRegistration)
    const card = await NfcCard.findOne({ cardId: cleanCardId });
    if (!card) {
      // Fallback: Check if this is a Permanent Third-Party Driver Registration NFC pass (e.g. TPR-2026-0001)
      let reg = await ThirdPartyRegistration.findOne({ requestReference: cleanCardId });
      let job = jobId ? await NfcTransferJob.findOne({ jobId: String(jobId).trim() }) : null;
      if (!reg && job?.registrationId) {
        reg = await ThirdPartyRegistration.findById(job.registrationId);
      }

      if (!reg) {
        return res.status(404).json({ error: `NFC Card ${cleanCardId} not found.` });
      }

      const expectedUrl = reg.secureAccess?.accessUrl || "";
      if (expectedUrl && expectedUrl !== cleanReadBackUrl) {
        return res.status(400).json({
          error: "Verification failed: Read-back URL from physical tag does not match authorized driver pass URL.",
          expectedUrl,
          readBackUrl: cleanReadBackUrl
        });
      }

      const now = new Date();
      if (!job) {
        job = await NfcTransferJob.findOne({ cardId: cleanCardId }).sort({ createdAt: -1 });
      }
      if (job) {
        job.status = "Completed";
        job.readBackVerified = true;
        job.readBackUrl = cleanReadBackUrl;
        job.tagUid = tagUid || "";
        job.tagTech = tagTech || "NDEF";
        job.completedAt = now;
        await job.save();
        emitNfcTransferStatus(job);
      }

      // Automatically mark Permanent Driver NFC Encoding step as completed (NFC Encoded);
      // Ready for Pickup and Handed Over remain manual branch updates.
      if (reg.nfcIssuance?.stage !== "Ready for Pickup" && reg.nfcIssuance?.stage !== "Handed Over") {
        reg.nfcIssuance = {
          ...(reg.nfcIssuance?.toObject ? reg.nfcIssuance.toObject() : reg.nfcIssuance || {}),
          stage: "NFC Encoded",
          encodedAt: now,
          tagUid: tagUid || reg.nfcIssuance?.tagUid || ""
        };
        await reg.save();
        emitThirdPartyRequestUpdated(reg);
      }

      return res.json({
        success: true,
        message: `Driver NFC pass ${cleanCardId} verified and synchronized successfully!`,
        order: { orderNumber: reg.requestReference },
        registration: {
          _id: reg._id,
          requestReference: reg.requestReference,
          driverName: reg.driverDetails?.fullName || "",
          status: reg.status
        },
        job
      });
    }

    // 2. Validate Read-back URL matches authorized card URL
    const expectedUrl = card.currentAssignment?.accessUrl || "";
    if (expectedUrl && expectedUrl !== cleanReadBackUrl) {
      return res.status(400).json({
        error: "Verification failed: Read-back URL from physical tag does not match authorized URL issued by backend.",
        expectedUrl,
        readBackUrl: cleanReadBackUrl
      });
    }

    const now = new Date();

    // 3. Update Transfer Job
    let job = null;
    if (jobId) {
      job = await NfcTransferJob.findOne({ jobId: String(jobId).trim() });
      if (job) {
        job.status = "Completed";
        job.readBackVerified = true;
        job.readBackUrl = cleanReadBackUrl;
        job.tagUid = tagUid || "";
        job.tagTech = tagTech || "NDEF";
        job.completedAt = now;
        await job.save();
        emitNfcTransferStatus(job);
      }
    }

    // 4. Update Physical Card Record in NfcCard model
    card.cardUid = tagUid || card.cardUid || "";
    card.status = "Available"; // Card is verified and immediately available for assignment
    if (!card.notes) card.notes = "";
    card.notes += ` [Physical NFC verified on ${now.toISOString()} - Tag UID: ${tagUid || "NDEF"}]`;
    await card.save();
    emitNfcCardUpdated(card);

    // 5. Update Order Record if orderId supplied or linked
    let updatedOrder = null;
    const targetOrderId = orderId || card.orderId;
    if (targetOrderId) {
      const order = await NfcCardOrder.findById(targetOrderId);
      if (order) {
        let cardFoundInOrder = false;
        if (order.issuedCards && order.issuedCards.length > 0) {
          order.issuedCards.forEach((c) => {
            if (c.cardId === cleanCardId) {
              c.isPrepared = true;
              c.preparedAt = now;
              c.status = "Ready for Collection";
              cardFoundInOrder = true;
            }
          });
        }

        // Calculate progress: count of prepared cards
        const preparedCount = (order.issuedCards || []).filter((c) => c.isPrepared).length;
        const totalCount = order.quantity || order.issuedCards?.length || 1;

        // Automatically complete NFC Encoding step in Processing; Ready for Pickup & Handed Over are updated manually by branch staff
        if (order.status === "Approved" || order.status === "Request Submitted") {
          order.status = "Processing";
        }

        if (preparedCount >= totalCount) {
          order.statusHistory = order.statusHistory || [];
          const alreadyLoggedEncoded = order.statusHistory.some(
            (h) => h.status === "Processing" && String(h.note || "").includes("All") && String(h.note || "").includes("encoded")
          );
          if (!alreadyLoggedEncoded) {
            order.statusHistory.push({
              status: "Processing",
              timestamp: now,
              updatedBy: staffName || "NFC Writer App",
              note: `All ${totalCount} physical NFC card(s) encoded and verified. Ready for branch officer to manually mark Ready for Pickup.`
            });
          }
        }

        await order.save();
        emitNfcOrderUpdated(order);
        updatedOrder = order;
      }
    }

    return res.json({
      success: true,
      message: `Card ${cleanCardId} verified and synchronized successfully!`,
      card,
      order: updatedOrder,
      job
    });
  } catch (err) {
    console.error("POST /writer/complete error:", err);
    return res.status(500).json({ error: err.message || "Failed to record write completion." });
  }
});

/**
 * POST /api/nfc-card/writer/sync-retry
 * Idempotent retry endpoint if physical write succeeded offline but backend sync initially failed
 */
router.post("/writer/sync-retry", async (req, res) => {
  try {
    const { cardId, orderId, readBackUrl, tagUid, staffId, branch } = req.body;
    if (!cardId || !readBackUrl) {
      return res.status(400).json({ error: "cardId and readBackUrl are required." });
    }

    const cleanCardId = String(cardId).trim();
    const card = await NfcCard.findOne({ cardId: cleanCardId });
    if (!card) {
      const reg = await ThirdPartyRegistration.findOne({ requestReference: cleanCardId });
      if (!reg) {
        return res.status(404).json({ error: "Card not found." });
      }
      const now = new Date();
      const job = await NfcTransferJob.findOne({ cardId: cleanCardId }).sort({ createdAt: -1 });
      if (job) {
        job.status = "Completed";
        job.readBackVerified = true;
        job.readBackUrl = String(readBackUrl).trim();
        job.tagUid = tagUid || job.tagUid || "";
        job.completedAt = now;
        await job.save();
        emitNfcTransferStatus(job);
      }
      return res.json({
        success: true,
        message: `Sync retry successful for driver NFC pass ${cleanCardId}.`,
        job
      });
    }

    const now = new Date();
    card.cardUid = tagUid || card.cardUid;
    card.status = "Available";
    await card.save();
    emitNfcCardUpdated(card);

    if (orderId) {
      const order = await NfcCardOrder.findById(orderId);
      if (order && order.issuedCards) {
        order.issuedCards.forEach((c) => {
          if (c.cardId === cardId) {
            c.isPrepared = true;
            c.preparedAt = now;
            c.status = "Ready for Collection";
          }
        });
        await order.save();
        emitNfcOrderUpdated(order);
      }
    }

    return res.json({
      success: true,
      message: `Sync retry successful for card ${cardId}.`,
      card
    });
  } catch (err) {
    console.error("POST /writer/sync-retry error:", err);
    return res.status(500).json({ error: "Failed to retry sync." });
  }
});

/**
 * POST /api/nfc-card/writer/verify-access
 * Purpose-built Stage B backend verification endpoint
 */
router.post("/writer/verify-access", async (req, res) => {
  try {
    const { cardId, cardUrl, staffId, staffName, branch } = req.body;
    if (!cardId) {
      return res.status(400).json({ error: "cardId is required." });
    }

    const cleanCardId = String(cardId).trim();
    const card = await NfcCard.findOne({ cardId: cleanCardId });

    if (!card) {
      // Fallback: Verify Permanent Third-Party Driver Registration NFC pass (e.g. TPR-2026-0001)
      let reg = await ThirdPartyRegistration.findOne({ requestReference: cleanCardId });
      if (!reg && cardUrl) {
        const match = String(cardUrl).match(/driver-access\/([a-f0-9]+)/i);
        if (match) {
          const urlTokenHash = crypto.createHash("sha256").update(match[1]).digest("hex");
          reg = await ThirdPartyRegistration.findOne({
            $or: [
              { "secureAccess.tokenHash": urlTokenHash },
              { "secureAccess.accessUrl": String(cardUrl).trim() }
            ]
          });
        }
      }

      if (!reg) {
        return res.status(404).json({
          success: false,
          verified: false,
          tokenStatus: "Invalid",
          assignmentStatus: "Unavailable",
          accessRouteStatus: "Failed",
          message: `Card ${cleanCardId} does not exist in backend database.`
        });
      }

      if (branch && reg.branch && reg.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
        return res.status(403).json({
          success: false,
          verified: false,
          tokenStatus: "Unauthorized",
          assignmentStatus: "Invalid",
          accessRouteStatus: "Failed",
          message: "Unauthorized: Driver registration belongs to another branch."
        });
      }

      let tokenStatus = "Active";
      let rawToken = "";
      let tokenHash = "";
      if (cardUrl) {
        const match = String(cardUrl).match(/driver-access\/([a-f0-9]+)/i);
        if (match) {
          rawToken = match[1];
          tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
        }
      }

      if (reg.secureAccess?.isRevoked || reg.status === "Terminated" || reg.accessControl?.isBlocked) {
        tokenStatus = "Revoked";
      } else if (reg.status === "Expired" || reg.accessDuration?.isExpired) {
        tokenStatus = "Expired";
      } else if (reg.status !== "Approved") {
        tokenStatus = "Invalid";
      } else if (tokenHash && reg.secureAccess?.tokenHash && tokenHash !== reg.secureAccess.tokenHash) {
        tokenStatus = "Invalid";
      }

      const assignmentStatus = tokenStatus === "Active" ? "Valid" : "Invalid";
      const accessRouteStatus = tokenStatus === "Active" ? "Available" : "Failed";
      const verified = tokenStatus === "Active" && assignmentStatus === "Valid";
      const now = new Date();
      const primaryPlate = reg.selectedVehicles?.[0]?.numberPlate || "Assigned Vehicle";
      const driverName = reg.driverDetails?.fullName || "Authorized Driver";

      return res.json({
        success: true,
        verified,
        tokenStatus,
        assignmentStatus,
        accessRouteStatus,
        cardId: cleanCardId,
        branch: reg.branch || "Galle",
        vehiclePlate: primaryPlate,
        policyHolderName: reg.policyHolderName || "",
        driverName,
        verifiedAt: now.toISOString(),
        auditLogged: true,
        message: verified
          ? "Backend driver token, vehicle authorization, and limited-access permissions verified successfully."
          : `Backend verification failed: Driver token is ${tokenStatus}.`
      });
    }

    // Branch authorization check
    if (branch && card.branch && card.branch.toLowerCase() !== String(branch).trim().toLowerCase()) {
      return res.status(403).json({
        success: false,
        verified: false,
        tokenStatus: "Unauthorized",
        assignmentStatus: "Invalid",
        accessRouteStatus: "Failed",
        message: "Unauthorized: Card belongs to another branch."
      });
    }

    // Determine Token Status
    let tokenStatus = "Active";
    let tokenHash = "";
    let rawToken = "";

    // Extract raw token from url if present
    if (cardUrl) {
      const match = cardUrl.match(/driver-access\/([a-f0-9]+)/i);
      if (match) {
        rawToken = match[1];
        tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      }
    }

    if (card.status === "Revoked" || card.currentAssignment?.isBlocked) {
      tokenStatus = "Revoked";
    } else if (card.status === "Expired") {
      tokenStatus = "Expired";
    } else if (tokenHash && card.currentAssignment?.tokenHash && tokenHash !== card.currentAssignment.tokenHash) {
      tokenStatus = "Invalid";
    }

    // Check assignment
    let assignmentStatus = "Valid";
    let accessRouteStatus = "Available";
    let vehiclePlate = card.currentAssignment?.vehiclePlate || "";
    let driverName = card.currentAssignment?.driverName || card.policyHolderName || "";

    if (tokenStatus !== "Active") {
      assignmentStatus = "Invalid";
      accessRouteStatus = "Failed";
    }

    const verified = tokenStatus === "Active" && assignmentStatus === "Valid";
    const now = new Date();

    // Log verification check to security audit history
    if (!card.notes) card.notes = "";
    card.notes += ` [Backend verified on ${now.toISOString()} by ${staffName || "Writer App"} - Result: ${verified ? "PASSED" : "FAILED"}]`;
    await card.save();

    return res.json({
      success: true,
      verified,
      tokenStatus,
      assignmentStatus,
      accessRouteStatus,
      cardId: cleanCardId,
      branch: card.branch,
      vehiclePlate: vehiclePlate || "Assigned on Dispatch",
      policyHolderName: card.policyHolderName,
      driverName,
      verifiedAt: now.toISOString(),
      auditLogged: true,
      message: verified
        ? "Backend token, vehicle assignment, and limited-access permissions verified successfully."
        : `Backend verification failed: Token is ${tokenStatus}.`
    });
  } catch (err) {
    console.error("POST /writer/verify-access error:", err);
    return res.status(500).json({
      success: false,
      verified: false,
      tokenStatus: "Unavailable",
      assignmentStatus: "Unavailable",
      accessRouteStatus: "Failed",
      error: err.message || "Failed to verify backend access."
    });
  }
});

export default router;
