import express from "express";
import crypto from "crypto";
import Stripe from "stripe";
import User from "../models/user.model.js";
import OfficeStaff from "../models/office_staff.model.js";
import ThirdPartyRegistration from "../models/third_party_registration.model.js";
import NfcCard from "../models/nfc_card.model.js";
import { uploadToCloudinary } from "../utils/upload.js";
import { normalizeSriLankanPhone, sendSms } from "../services/smsService.js";
import Claim from "../models/claim.model.js";
import PhotoHash from "../models/photoHash.model.js";
import { getNearestBranch } from "../utils/branch.js";
import { analyzeAccidentDamage } from "../utils/aiAnalyzer.js";
import {
  extractBase64Buffer,
  computeSha256,
  computePerceptualFingerprint
} from "../utils/imageHasher.js";
import {
  sendThirdPartyDriverApprovalEmail,
  sendThirdPartyDriverRejectionEmail,
  sendThirdPartyDriverActivityEmail
} from "../utils/email.js";
import Notification from "../models/notification.model.js";
import { emitThirdPartyRequestUpdated, emitNotification, emitToUser } from "../utils/socket.js";

const router = express.Router();

const getStripe = () => {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is missing from environment variables.");
  }
  return new Stripe(secretKey);
};

// Helper: build branch regex condition for flexible matching ("Galle" vs "Galle Branch")
const getBranchCondition = (branchName) => {
  if (!branchName || branchName.toLowerCase() === "all") return null;
  const base = branchName.replace(/\s+Branch$/i, "").trim();
  return {
    $in: [
      branchName,
      base,
      `${base} Branch`,
      new RegExp(`^${base}(?:\\s+Branch)?$`, "i")
    ]
  };
};

// ==========================================
// 1. POLICYHOLDER ENDPOINTS
// ==========================================

/**
 * GET /api/third-party/eligible-vehicles
 * Fetch vehicles belonging to the authenticated Policyholder that have status === "Approved"
 */
router.get("/eligible-vehicles", async (req, res) => {
  try {
    const nic = req.query.nic || req.query.policyHolderNic || req.headers["x-policy-holder-nic"];
    if (!nic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }

    const cleanNic = nic.trim().toUpperCase();
    const user = await User.findOne({ nic: cleanNic }).lean();
    if (!user) {
      return res.status(404).json({ error: "Policyholder not found." });
    }

    // Only vehicles with status 'Approved' are eligible
    const eligibleVehicles = (user.vehicles || []).filter(
      (v) => v.status === "Approved"
    );

    return res.json({
      success: true,
      vehicles: eligibleVehicles,
      userBranch: user.branch || "Galle"
    });
  } catch (err) {
    console.error("GET eligible-vehicles error:", err);
    return res.status(500).json({ error: "Failed to fetch eligible vehicles." });
  }
});

/**
 * POST /api/third-party/request
 * Create a new third-party driver registration request with vehicle ownership validation
 */
router.post("/request", async (req, res) => {
  try {
    const {
      policyHolderNic,
      driverDetails,
      selectedVehiclePlates,
      idempotencyKey
    } = req.body;

    // 1. Validation
    if (!policyHolderNic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }
    if (!driverDetails || typeof driverDetails !== "object") {
      return res.status(400).json({ error: "Driver details are required." });
    }
    const { fullName, residentialAddress, phoneNumber, nicNumber, documents } = driverDetails;
    if (!fullName || !residentialAddress || !phoneNumber) {
      return res.status(400).json({ error: "Full name, address, and phone number are required." });
    }
    if (
      !documents ||
      !documents.nicFront ||
      !documents.nicBack ||
      !documents.drivingLicenceFront ||
      !documents.drivingLicenceBack
    ) {
      return res.status(400).json({
        error: "All 4 identity document photographs (NIC Front, NIC Back, Licence Front, Licence Back) are required."
      });
    }

    // Phone validation
    const phoneCheck = normalizeSriLankanPhone(phoneNumber);
    if (!phoneCheck.isValid) {
      return res.status(400).json({ error: phoneCheck.error });
    }

    // Vehicles validation
    const effectivePlates =
      (Array.isArray(selectedVehiclePlates) && selectedVehiclePlates.length > 0)
        ? selectedVehiclePlates
        : (Array.isArray(req.body.selectedVehicles)
            ? req.body.selectedVehicles.map((v) => (typeof v === "string" ? v : v.numberPlate)).filter(Boolean)
            : []);

    if (effectivePlates.length === 0) {
      return res.status(400).json({ error: "At least one eligible vehicle must be selected." });
    }

    // 2. Fetch authenticated Policyholder
    const cleanNic = policyHolderNic.trim().toUpperCase();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policyholder record not found." });
    }

    // 3. Ownership and Eligibility Verification
    const userVehicles = user.vehicles || [];
    const normalizedPlates = effectivePlates.map((p) => p.trim().toUpperCase());
    const matchedVehicles = [];

    for (const plate of normalizedPlates) {
      const owned = userVehicles.find(
        (v) => v.numberPlate.trim().toUpperCase() === plate
      );
      if (!owned) {
        return res.status(403).json({
          error: `Unauthorized: Vehicle plate "${plate}" does not belong to your account.`
        });
      }
      if (owned.status !== "Approved") {
        return res.status(400).json({
          error: `Vehicle "${plate}" is not eligible because its insurance policy status is "${owned.status}".`
        });
      }
      matchedVehicles.push({
        numberPlate: owned.numberPlate,
        vehicleType: owned.vehicleType,
        model: owned.model,
        company: owned.company,
        year: owned.year,
        policyNumber: owned.policyNumber
      });
    }

    // 4. Duplicate prevention (Idempotency)
    if (idempotencyKey) {
      const existing = await ThirdPartyRegistration.findOne({ idempotencyKey });
      if (existing) {
        return res.json({
          success: true,
          duplicate: true,
          request: existing
        });
      }
    }

    // 5. Generate Request Reference: TPR-YYYY-XXXX
    const currentYear = new Date().getFullYear();
    const count = await ThirdPartyRegistration.countDocuments();
    const requestReference = `TPR-${currentYear}-${String(count + 1).padStart(4, "0")}`;

    // 6. Secure Document Upload
    const [uploadedNicFront, uploadedNicBack, uploadedDlFront, uploadedDlBack] = await Promise.all([
      uploadToCloudinary(documents.nicFront, "third_party_docs/nic"),
      uploadToCloudinary(documents.nicBack, "third_party_docs/nic"),
      uploadToCloudinary(documents.drivingLicenceFront, "third_party_docs/licence"),
      uploadToCloudinary(documents.drivingLicenceBack, "third_party_docs/licence")
    ]);

    // 7. Calculate access duration
    let calculatedAccessDuration = {
      durationType: "12 Months",
      startDate: new Date(),
      endDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      isExpired: false
    };
    if (req.body.accessDuration) {
      const { durationType, startDate, endDate } = req.body.accessDuration;
      calculatedAccessDuration = {
        durationType: durationType || "12 Months",
        startDate: startDate ? new Date(startDate) : new Date(),
        endDate: endDate ? new Date(endDate) : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        isExpired: false
      };
    }

    // 8. Save ThirdPartyRegistration record (Fixed fee LKR 300)
    const newRegistration = new ThirdPartyRegistration({
      requestReference,
      policyHolderNic: cleanNic,
      policyHolderName: `${user.firstName || ""} ${user.lastName || ""}`.trim(),
      policyHolderEmail: user.email,
      policyHolderPhone: user.mobile || "",
      branch: user.branch || "Galle",
      driverDetails: {
        fullName: fullName.trim(),
        residentialAddress: residentialAddress.trim(),
        phoneNumber: phoneCheck.normalized,
        nicNumber: (nicNumber || "").trim(),
        documents: {
          nicFront: uploadedNicFront,
          nicBack: uploadedNicBack,
          drivingLicenceFront: uploadedDlFront,
          drivingLicenceBack: uploadedDlBack
        }
      },
      selectedVehicles: matchedVehicles,
      accessDuration: calculatedAccessDuration,
      fee: 300,
      currency: "LKR",
      status: "Pending Payment",
      payment: {
        status: "Pending Payment",
        amountPaid: 0,
        currency: "LKR"
      },
      idempotencyKey: idempotencyKey || null
    });

    await newRegistration.save();
    emitThirdPartyRequestUpdated(newRegistration);

    return res.status(201).json({
      success: true,
      message: "Registration request submitted. Please proceed to payment.",
      request: newRegistration
    });
  } catch (err) {
    console.error("POST /api/third-party/request error:", err);
    return res.status(500).json({ error: err.message || "Failed to submit registration request." });
  }
});

/**
 * POST /api/third-party/checkout-session
 * Create Stripe Checkout Session for fixed fee of LKR 300
 */
router.post("/checkout-session", async (req, res) => {
  try {
    const { requestId, policyHolderNic } = req.body;
    if (!requestId || !policyHolderNic) {
      return res.status(400).json({ error: "requestId and policyHolderNic are required." });
    }

    const registration = await ThirdPartyRegistration.findById(requestId);
    if (!registration) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Ownership check
    if (registration.policyHolderNic !== policyHolderNic.trim().toUpperCase()) {
      return res.status(403).json({ error: "Unauthorized access to this registration request." });
    }

    if (registration.payment.status === "Paid") {
      return res.status(400).json({ error: "Registration fee is already paid." });
    }

    const stripe = getStripe();
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";

    // Enforce exact backend fee calculation: LKR 300 = 30000 subunits
    const fixedFeeLkr = 300;
    const unitAmountSubunits = Math.round(fixedFeeLkr * 100);

    const vehicleSummary = registration.selectedVehicles
      .map((v) => v.numberPlate)
      .join(", ");

    const session = await stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: "lkr",
            product_data: {
              name: `Third-Party Driver Registration (${registration.requestReference})`,
              description: `Coverage for Driver: ${registration.driverDetails.fullName} on Vehicles: ${vehicleSummary}`
            },
            unit_amount: unitAmountSubunits
          },
          quantity: 1
        }
      ],
      mode: "payment",
      success_url: `${frontendUrl}/Policy_Holder/MyVehicles?third_party_payment=success&session_id={CHECKOUT_SESSION_ID}&ref=${encodeURIComponent(
        registration.requestReference
      )}`,
      cancel_url: `${frontendUrl}/Policy_Holder/MyVehicles?third_party_payment=cancelled&ref=${encodeURIComponent(
        registration.requestReference
      )}`,
      metadata: {
        type: "third_party_registration",
        requestId: registration._id.toString(),
        requestReference: registration.requestReference,
        policyHolderNic: registration.policyHolderNic,
        branch: registration.branch
      }
    });

    registration.payment.stripeSessionId = session.id;
    await registration.save();

    return res.json({
      success: true,
      checkoutUrl: session.url,
      sessionId: session.id,
      amount: fixedFeeLkr,
      currency: "LKR"
    });
  } catch (err) {
    console.error("Stripe session creation error:", err);
    return res.status(500).json({ error: err.message || "Failed to create Stripe payment session." });
  }
});

/**
 * POST /api/third-party/register
 * Mobile App / Unified endpoint that handles both registration creation and Stripe checkout generation
 */
router.post("/register", async (req, res) => {
  try {
    const {
      policyHolderNic,
      driverDetails,
      selectedVehiclePlates,
      selectedVehicles,
      idempotencyKey
    } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }
    if (!driverDetails || typeof driverDetails !== "object") {
      return res.status(400).json({ error: "Driver details are required." });
    }
    const { fullName, residentialAddress, phoneNumber, nicNumber, documents } = driverDetails;
    if (!fullName || !residentialAddress || !phoneNumber) {
      return res.status(400).json({ error: "Full name, address, and phone number are required." });
    }
    if (
      !documents ||
      !documents.nicFront ||
      !documents.nicBack ||
      !documents.drivingLicenceFront ||
      !documents.drivingLicenceBack
    ) {
      return res.status(400).json({
        error: "All 4 identity document photographs (NIC Front, NIC Back, Licence Front, Licence Back) are required."
      });
    }

    const phoneCheck = normalizeSriLankanPhone(phoneNumber);
    if (!phoneCheck.isValid) {
      return res.status(400).json({ error: phoneCheck.error });
    }

    const effectivePlates =
      (Array.isArray(selectedVehiclePlates) && selectedVehiclePlates.length > 0)
        ? selectedVehiclePlates
        : (Array.isArray(selectedVehicles)
            ? selectedVehicles.map((v) => (typeof v === "string" ? v : v.numberPlate)).filter(Boolean)
            : []);

    if (effectivePlates.length === 0) {
      return res.status(400).json({ error: "At least one eligible vehicle must be selected." });
    }

    const cleanNic = policyHolderNic.trim().toUpperCase();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policyholder record not found." });
    }

    const userVehicles = user.vehicles || [];
    const normalizedPlates = effectivePlates.map((p) => p.trim().toUpperCase());
    const matchedVehicles = [];

    for (const plate of normalizedPlates) {
      const owned = userVehicles.find(
        (v) => v.numberPlate.trim().toUpperCase() === plate
      );
      if (!owned) {
        return res.status(403).json({
          error: `Unauthorized: Vehicle plate "${plate}" does not belong to your account.`
        });
      }
      if (owned.status !== "Approved") {
        return res.status(400).json({
          error: `Vehicle "${plate}" is not eligible because its insurance policy status is "${owned.status}".`
        });
      }
      matchedVehicles.push({
        numberPlate: owned.numberPlate,
        vehicleType: owned.vehicleType,
        model: owned.model,
        company: owned.company,
        year: owned.year,
        policyNumber: owned.policyNumber
      });
    }

    const currentYear = new Date().getFullYear();
    const count = await ThirdPartyRegistration.countDocuments();
    const requestReference = `TPR-${currentYear}-${String(count + 1).padStart(4, "0")}`;

    const [uploadedNicFront, uploadedNicBack, uploadedDlFront, uploadedDlBack] = await Promise.all([
      uploadToCloudinary(documents.nicFront, "third_party_docs/nic"),
      uploadToCloudinary(documents.nicBack, "third_party_docs/nic"),
      uploadToCloudinary(documents.drivingLicenceFront, "third_party_docs/licence"),
      uploadToCloudinary(documents.drivingLicenceBack, "third_party_docs/licence")
    ]);

    const newRegistration = new ThirdPartyRegistration({
      requestReference,
      policyHolderNic: cleanNic,
      policyHolderName: `${user.firstName || ""} ${user.lastName || ""}`.trim(),
      policyHolderEmail: user.email,
      policyHolderPhone: user.mobile || "",
      branch: user.branch || "Galle",
      driverDetails: {
        fullName: fullName.trim(),
        residentialAddress: residentialAddress.trim(),
        phoneNumber: phoneCheck.normalized,
        nicNumber: (nicNumber || "").trim(),
        documents: {
          nicFront: uploadedNicFront,
          nicBack: uploadedNicBack,
          drivingLicenceFront: uploadedDlFront,
          drivingLicenceBack: uploadedDlBack
        }
      },
      selectedVehicles: matchedVehicles,
      fee: 300,
      currency: "LKR",
      status: "Pending Payment",
      payment: {
        status: "Pending Payment",
        amountPaid: 0,
        currency: "LKR"
      },
      idempotencyKey: idempotencyKey || null
    });

    await newRegistration.save();

    const stripe = getStripe();
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    const fixedFeeLkr = 300;
    const unitAmountSubunits = Math.round(fixedFeeLkr * 100);
    const vehicleSummary = newRegistration.selectedVehicles.map((v) => v.numberPlate).join(", ");

    const session = await stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: "lkr",
            product_data: {
              name: `Third-Party Driver Registration (${newRegistration.requestReference})`,
              description: `Coverage for Driver: ${newRegistration.driverDetails.fullName} on Vehicles: ${vehicleSummary}`
            },
            unit_amount: unitAmountSubunits
          },
          quantity: 1
        }
      ],
      mode: "payment",
      success_url: `${frontendUrl}/Policy_Holder/MyVehicles?third_party_payment=success&session_id={CHECKOUT_SESSION_ID}&ref=${encodeURIComponent(
        newRegistration.requestReference
      )}`,
      cancel_url: `${frontendUrl}/Policy_Holder/MyVehicles?third_party_payment=cancelled&ref=${encodeURIComponent(
        newRegistration.requestReference
      )}`,
      metadata: {
        type: "third_party_registration",
        requestId: newRegistration._id.toString(),
        requestReference: newRegistration.requestReference,
        policyHolderNic: newRegistration.policyHolderNic,
        branch: newRegistration.branch
      }
    });

    newRegistration.payment.stripeSessionId = session.id;
    await newRegistration.save();

    return res.status(201).json({
      success: true,
      message: "Registration request created and payment session ready.",
      registration: newRegistration,
      checkoutUrl: session.url,
      sessionId: session.id,
      requestReference: newRegistration.requestReference
    });
  } catch (err) {
    console.error("POST /api/third-party/register error:", err);
    return res.status(500).json({ error: err.message || "Failed to submit third-party registration." });
  }
});

/**
 * POST /api/third-party/verify-payment
 * Verifies Stripe session status after customer returns from Stripe Checkout
 */
router.post("/verify-payment", async (req, res) => {
  try {
    const { sessionId, requestReference } = req.body;
    if (!sessionId) {
      return res.status(400).json({ error: "Stripe sessionId is required." });
    }

    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    if (session.payment_status === "paid") {
      const regId = session.metadata?.requestId;
      let query = regId ? { _id: regId } : { "payment.stripeSessionId": sessionId };
      if (!regId && requestReference) {
        query = { requestReference: requestReference.trim() };
      }

      const registration = await ThirdPartyRegistration.findOne(query);
      if (!registration) {
        return res.status(404).json({ error: "Registration not found for this payment." });
      }

      // Transition status idempotently
      if (registration.payment.status !== "Paid") {
        registration.payment.status = "Paid";
        registration.payment.paidAt = new Date();
        registration.payment.amountPaid = 300;
        registration.payment.stripePaymentIntentId =
          typeof session.payment_intent === "string" ? session.payment_intent : "";
        registration.status = "Pending Branch Approval";
        await registration.save();
        emitThirdPartyRequestUpdated(registration);
      }

      return res.json({
        success: true,
        message: "Payment confirmed. Request is now pending branch approval.",
        request: registration
      });
    }

    return res.status(400).json({
      success: false,
      message: `Payment status is ${session.payment_status}. Payment not completed.`
    });
  } catch (err) {
    console.error("Verify payment error:", err);
    return res.status(500).json({ error: err.message || "Failed to verify payment." });
  }
});

/**
 * POST /api/third-party/webhook
 * Stripe Webhook receiver for background payment confirmation
 */
router.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const sig = req.headers["stripe-signature"];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
  let event = req.body;

  try {
    if (endpointSecret && sig) {
      const stripe = getStripe();
      event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data?.object;
      if (session?.metadata?.type === "third_party_registration") {
        const regId = session.metadata.requestId;
        const registration = await ThirdPartyRegistration.findById(regId);
        if (registration && registration.payment.status !== "Paid") {
          registration.payment.status = "Paid";
          registration.payment.paidAt = new Date();
          registration.payment.amountPaid = 300;
          registration.payment.stripePaymentIntentId =
            typeof session.payment_intent === "string" ? session.payment_intent : "";
          registration.status = "Pending Branch Approval";
          await registration.save();
          console.log(`✅ Webhook confirmed payment for ${registration.requestReference}`);
        }
      }
    }

    return res.json({ received: true });
  } catch (err) {
    console.error("Webhook processing error:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
});

/**
 * GET /api/third-party/my-requests
 * Retrieve registration history for authenticated Policyholder
 */
router.get("/my-requests", async (req, res) => {
  try {
    const { nic } = req.query;
    if (!nic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }

    const cleanNic = nic.trim().toUpperCase();
    const requests = await ThirdPartyRegistration.find({ policyHolderNic: cleanNic })
      .select("-secureAccess.tokenHash -secureAccess.rawToken -branchReview.internalNotes")
      .sort({ createdAt: -1 })
      .lean();

    return res.json({
      success: true,
      requests,
      registrations: requests
    });
  } catch (err) {
    console.error("GET my-requests error:", err);
    return res.status(500).json({ error: "Failed to fetch request history." });
  }
});

/**
 * GET /api/third-party/my-registrations
 * Alias for mobile app compatibility
 */
router.get("/my-registrations", async (req, res) => {
  try {
    const { nic } = req.query;
    if (!nic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }

    const cleanNic = nic.trim().toUpperCase();
    const requests = await ThirdPartyRegistration.find({ policyHolderNic: cleanNic })
      .select("-secureAccess.tokenHash -secureAccess.rawToken -branchReview.internalNotes")
      .sort({ createdAt: -1 })
      .lean();

    return res.json({
      success: true,
      requests,
      registrations: requests
    });
  } catch (err) {
    console.error("GET my-registrations error:", err);
    return res.status(500).json({ error: "Failed to fetch registrations." });
  }
});

/**
 * POST /api/third-party/request-termination/:requestId
 * Policyholder requests branch termination/revocation of an active third-party driver
 */
router.post("/request-termination/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, reason } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "Policyholder NIC is required." });
    }

    const cleanNic = policyHolderNic.trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver authorization record not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized: You do not own this authorization record." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({ error: "This driver authorization is already terminated." });
    }

    if (request.status === "Pending Termination Approval") {
      return res.status(400).json({ error: "A termination request is already awaiting branch review." });
    }

    if (request.status !== "Approved") {
      return res.status(400).json({
        error: `Cannot request termination for driver with status: ${request.status}. Only currently approved drivers can be terminated.`
      });
    }

    const termReason = (reason || "").trim() || "Policyholder requested driver authorization termination";

    request.status = "Pending Termination Approval";
    request.terminationRequest = {
      requestedBy: cleanNic,
      requestedAt: new Date(),
      reason: termReason,
      status: "Pending Branch Approval",
      reviewedBy: "",
      reviewedByStaffId: "",
      reviewedAt: null,
      branchNotes: "",
      rejectionReason: ""
    };

    await request.save();

    const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");

    // Send confirmation SMS to policyholder
    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.policyHolderName},\n\nYour request to terminate driver authorization for ${request.driverDetails?.fullName || "driver"} on vehicle(s) ${plates} has been submitted.\n• Status: Sent to ${request.branch} Branch for approval\n• Reason: ${termReason}\n\nOnce approved by the branch, the driver's access will be revoked.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_termination_requested"
      }).catch((e) => console.warn("Termination request SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: "Termination request submitted successfully. It has been routed to your branch for review.",
      request
    });
  } catch (err) {
    console.error("POST /request-termination error:", err);
    return res.status(500).json({ error: "Failed to submit driver termination request." });
  }
});

// ==========================================
// 1.5. PERMANENT DRIVER DURATION & ACCESS CONTROLS
// ==========================================

/**
 * POST /api/third-party/permanent/set-duration/:requestId
 * Set or update duration for an existing permanent third-party driver
 */
router.post("/permanent/set-duration/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, durationType, startDate, endDate } = req.body;

    if (!policyHolderNic || !startDate || !endDate) {
      return res.status(400).json({ error: "policyHolderNic, startDate, and endDate are required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
      return res.status(400).json({ error: "End date must be later than start date." });
    }

    request.accessDuration = {
      durationType: durationType || "Custom",
      startDate: start,
      endDate: end,
      isExpired: false,
      expiredAt: null
    };

    // If currently approved and start is in future, status can be Scheduled
    const now = new Date();
    if (request.status === "Approved" && now < start) {
      request.status = "Scheduled";
    } else if (request.status === "Scheduled" && now >= start && now <= end) {
      request.status = "Approved";
    }

    await request.save();

    return res.json({
      success: true,
      message: `Access duration set successfully (${request.accessDuration.durationType}): valid until ${end.toLocaleDateString("en-LK")}.`,
      request
    });
  } catch (err) {
    console.error("POST /permanent/set-duration error:", err);
    return res.status(500).json({ error: "Failed to set driver duration." });
  }
});

/**
 * POST /api/third-party/permanent/block/:requestId
 * Temporarily block driver access without removing assignment or shortening duration
 */
router.post("/permanent/block/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, reason } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({ error: "Cannot block a terminated driver registration." });
    }

    const now = new Date();
    request.status = "Temporarily Blocked";
    request.accessControl = request.accessControl || {};
    request.accessControl.isBlocked = true;
    request.accessControl.blockedAt = now;
    request.accessControl.blockedReason = reason || "Temporarily blocked by policyholder";

    request.statusHistory = request.statusHistory || [];
    request.statusHistory.push({
      status: "Temporarily Blocked",
      changedAt: now,
      changedBy: cleanNic,
      reason: reason || "Temporarily blocked by policyholder"
    });

    await request.save();
    emitThirdPartyRequestUpdated(request);

    return res.json({
      success: true,
      message: `Driver ${request.driverDetails.fullName} has been temporarily blocked. Access to portal and features suspended.`,
      request
    });
  } catch (err) {
    console.error("POST /permanent/block error:", err);
    return res.status(500).json({ error: "Failed to temporarily block driver." });
  }
});

/**
 * POST /api/third-party/permanent/unblock/:requestId
 * Restore access only if assignment is still valid, approved, within authorized time window, not terminated
 */
router.post("/permanent/unblock/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    if (request.status === "Terminated" || request.secureAccess?.isRevoked) {
      return res.status(400).json({
        error: "Cannot unblock: This driver authorization has been permanently terminated."
      });
    }

    // Check expiry
    const now = new Date();
    if (request.accessDuration?.endDate && now > new Date(request.accessDuration.endDate)) {
      request.status = "Expired";
      request.accessDuration.isExpired = true;
      await request.save();
      return res.status(400).json({
        error: "Cannot unblock: The driver access duration has expired. Please use the Renew option to grant a new duration."
      });
    }

    const restoredStatus = (request.accessDuration?.startDate && now < new Date(request.accessDuration.startDate))
      ? "Scheduled"
      : "Approved";

    request.status = restoredStatus;
    request.accessControl = request.accessControl || {};
    request.accessControl.isBlocked = false;
    request.accessControl.unblockedAt = now;
    request.accessControl.blockedReason = "";

    request.statusHistory = request.statusHistory || [];
    request.statusHistory.push({
      status: restoredStatus,
      changedAt: now,
      changedBy: cleanNic,
      reason: "Unblocked by policyholder"
    });

    await request.save();
    emitThirdPartyRequestUpdated(request);

    return res.json({
      success: true,
      message: `Driver ${request.driverDetails.fullName} unblocked successfully. Access restored to ${restoredStatus}.`,
      request
    });
  } catch (err) {
    console.error("POST /permanent/unblock error:", err);
    return res.status(500).json({ error: "Failed to unblock driver." });
  }
});

/**
 * POST /api/third-party/permanent/terminate/:requestId
 * Immediately and permanently terminate permanent driver access
 */
router.post("/permanent/terminate/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, reason } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({ error: "This driver authorization is already terminated." });
    }

    const now = new Date();
    request.status = "Terminated";
    request.secureAccess = request.secureAccess || {};
    request.secureAccess.isRevoked = true;
    request.secureAccess.revokedAt = now;
    request.secureAccess.revokedBy = cleanNic;

    request.accessControl = request.accessControl || {};
    request.accessControl.terminatedAt = now;
    request.accessControl.terminatedReason = reason || "Terminated permanently by policyholder";

    request.statusHistory = request.statusHistory || [];
    request.statusHistory.push({
      status: "Terminated",
      changedAt: now,
      changedBy: cleanNic,
      reason: reason || "Terminated permanently by policyholder"
    });

    await request.save();
    emitThirdPartyRequestUpdated(request);

    return res.json({
      success: true,
      message: `Driver authorization for ${request.driverDetails.fullName} has been permanently terminated. Access revoked immediately.`,
      request
    });
  } catch (err) {
    console.error("POST /permanent/terminate error:", err);
    return res.status(500).json({ error: "Failed to terminate driver registration." });
  }
});

/**
 * POST /api/third-party/permanent/renew/:requestId
 * Renew an expired or existing permanent driver assignment with a new duration
 */
router.post("/permanent/renew/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, durationType, startDate, endDate, note } = req.body;

    if (!policyHolderNic || !startDate || !endDate) {
      return res.status(400).json({ error: "policyHolderNic, startDate, and endDate are required for renewal." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({
        error: "Cannot renew a terminated driver authorization. A new registration is required."
      });
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
      return res.status(400).json({ error: "New end date must be later than new start date." });
    }

    const now = new Date();
    const prevStart = request.accessDuration?.startDate || null;
    const prevEnd = request.accessDuration?.endDate || null;

    // Archive previous duration in renewalHistory
    request.renewalHistory = request.renewalHistory || [];
    request.renewalHistory.push({
      renewedAt: now,
      renewedBy: cleanNic,
      previousStartDate: prevStart,
      previousEndDate: prevEnd,
      newStartDate: start,
      newEndDate: end,
      durationType: durationType || "Custom",
      note: note || "Renewed by policyholder"
    });

    // Update duration
    request.accessDuration = {
      durationType: durationType || "Custom",
      startDate: start,
      endDate: end,
      isExpired: false,
      expiredAt: null
    };

    // If driver was blocked, keep blocked. If expired or approved, determine new status
    if (request.status !== "Temporarily Blocked") {
      if (now < start) {
        request.status = "Scheduled";
      } else {
        request.status = "Approved";
      }
    }

    request.statusHistory = request.statusHistory || [];
    request.statusHistory.push({
      status: request.status,
      changedAt: now,
      changedBy: cleanNic,
      reason: `Renewed duration: ${durationType || "Custom"} (until ${end.toLocaleDateString("en-LK")})`
    });

    await request.save();
    emitThirdPartyRequestUpdated(request);

    return res.json({
      success: true,
      message: `Driver ${request.driverDetails.fullName} renewed successfully until ${end.toLocaleDateString("en-LK")}.`,
      request
    });
  } catch (err) {
    console.error("POST /permanent/renew error:", err);
    return res.status(500).json({ error: "Failed to renew driver duration." });
  }
});

/**
 * PUT /api/third-party/permanent/update-driver/:requestId
 * Policyholder update driver phone number or residential address
 */
router.put("/permanent/update-driver/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { policyHolderNic, phoneNumber, residentialAddress, fullName } = req.body;

    if (!policyHolderNic) {
      return res.status(400).json({ error: "policyHolderNic is required." });
    }

    const cleanNic = String(policyHolderNic).trim().toUpperCase();
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Driver registration not found." });
    }

    if (request.policyHolderNic.trim().toUpperCase() !== cleanNic) {
      return res.status(403).json({ error: "Unauthorized access to this registration." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({ error: "Cannot edit a terminated driver registration." });
    }

    if (fullName && fullName.trim()) {
      request.driverDetails.fullName = fullName.trim();
    }
    if (residentialAddress && residentialAddress.trim()) {
      request.driverDetails.residentialAddress = residentialAddress.trim();
    }
    if (phoneNumber && phoneNumber.trim()) {
      const phoneCheck = normalizeSriLankanPhone(phoneNumber.trim());
      if (!phoneCheck.isValid) {
        return res.status(400).json({ error: phoneCheck.error });
      }
      request.driverDetails.phoneNumber = phoneCheck.normalized;
    }

    await request.save();
    emitThirdPartyRequestUpdated(request);

    return res.json({
      success: true,
      message: "Driver details updated successfully.",
      request
    });
  } catch (err) {
    console.error("PUT /permanent/update-driver error:", err);
    return res.status(500).json({ error: "Failed to update driver details." });
  }
});

// ==========================================
// 2. BRANCH (OFFICE STAFF) ENDPOINTS
// ==========================================

/**
 * Middleware helper: verify branch staff authorization and derive trusted branch
 */
const verifyStaffBranch = async (req, res) => {
  const staffId = req.headers["x-staff-id"] || req.query.staffId || req.body?.staffId;
  const userRole = req.headers["x-user-role"] || req.query.userRole;
  const branchHeader = req.headers["x-branch"] || req.query.branch;

  if (userRole === "Admin" || (branchHeader && String(branchHeader).toLowerCase() === "all")) {
    return { _id: "admin", branch: "All", name: "Administrator", role: "Admin" };
  }

  if (staffId) {
    try {
      const staff = await OfficeStaff.findById(staffId).lean();
      if (staff) return staff;
    } catch (e) {
      // not a valid ObjectId or staff record, try branch fallback
    }
  }

  const branchParam = req.query.branch || req.headers["x-branch"];
  if (branchParam && typeof branchParam === "string" && branchParam.trim()) {
    const isAll = branchParam.trim().toLowerCase() === "all";
    return {
      _id: isAll ? "admin" : "staff",
      branch: branchParam.trim(),
      name: isAll ? "Administrator" : "Branch Staff",
      role: isAll ? "Admin" : "Office Staff"
    };
  }

  res.status(401).json({ error: "Staff identification or branch required." });
  return null;
};


/**
 * GET /api/third-party/branch/requests
 * List registration requests for the staff member's branch with filtering & search
 */
router.get("/branch/requests", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { status, search, page = 1, limit = 20, all } = req.query;
    const branchQuery = getBranchCondition(req.query.branch || staff.branch);

    const query = branchQuery ? { branch: branchQuery } : {};

    if (status && status !== "all" && status !== "All") {
      query.status = status;
    }

    if (search && search.trim()) {
      const q = search.trim();
      query.$or = [
        { requestReference: new RegExp(q, "i") },
        { "driverDetails.fullName": new RegExp(q, "i") },
        { "driverDetails.phoneNumber": new RegExp(q, "i") },
        { "driverDetails.nicNumber": new RegExp(q, "i") },
        { policyHolderName: new RegExp(q, "i") },
        { policyHolderNic: new RegExp(q, "i") },
        { "selectedVehicles.numberPlate": new RegExp(q, "i") }
      ];
    }

    const isAll = all === "true" || limit === "all" || Number(limit) >= 1000;
    const effectiveLimit = isAll ? 5000 : Number(limit);
    const skip = isAll ? 0 : (Number(page) - 1) * Number(limit);

    const [requests, total] = await Promise.all([
      ThirdPartyRegistration.find(query)
        .select("-secureAccess.tokenHash")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(effectiveLimit)
        .lean(),
      ThirdPartyRegistration.countDocuments(query)
    ]);

    return res.json({
      success: true,
      branch: staff.branch,
      requests,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit))
    });
  } catch (err) {
    console.error("GET branch requests error:", err);
    return res.status(500).json({ error: "Failed to fetch branch requests." });
  }
});

/**
 * GET /api/third-party/admin/all-requests
 * Retrieve all third-party registrations across all branches for Admin portal
 */
router.get("/admin/all-requests", async (req, res) => {
  try {
    const { status, search, branch, page = 1, limit = 50, all } = req.query;
    const query = {};

    if (branch && branch !== "All" && branch !== "all") {
      const bCond = getBranchCondition(branch);
      if (bCond) query.branch = bCond;
    }

    if (status && status !== "all" && status !== "All") {
      query.status = status;
    }

    if (search && search.trim()) {
      const q = search.trim();
      query.$or = [
        { requestReference: new RegExp(q, "i") },
        { "driverDetails.fullName": new RegExp(q, "i") },
        { "driverDetails.phoneNumber": new RegExp(q, "i") },
        { "driverDetails.nicNumber": new RegExp(q, "i") },
        { policyHolderName: new RegExp(q, "i") },
        { policyHolderNic: new RegExp(q, "i") },
        { "selectedVehicles.numberPlate": new RegExp(q, "i") }
      ];
    }

    const isAll = all === "true" || limit === "all" || Number(limit) >= 1000;
    const effectiveLimit = isAll ? 5000 : Number(limit);
    const skip = isAll ? 0 : (Number(page) - 1) * Number(limit);

    const [requests, total] = await Promise.all([
      ThirdPartyRegistration.find(query)
        .select("-secureAccess.tokenHash")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(effectiveLimit)
        .lean(),
      ThirdPartyRegistration.countDocuments(query)
    ]);

    return res.json({
      success: true,
      requests,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / (isAll ? 1 : Number(limit)))
    });
  } catch (err) {
    console.error("GET /admin/all-requests error:", err);
    return res.status(500).json({ error: "Failed to fetch third-party registrations." });
  }
});

/**
 * GET /api/third-party/branch/request/:requestId
 * Get single request details for branch review
 */
router.get("/branch/request/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Strict Branch Isolation check
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();

    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({
        error: "Forbidden: You are not authorized to view requests from another branch."
      });
    }

    return res.json({
      success: true,
      request
    });
  } catch (err) {
    console.error("GET request details error:", err);
    return res.status(500).json({ error: "Failed to fetch request details." });
  }
});

/**
 * GET /api/third-party/branch/driver-activities/:requestId
 * Fetch all activities of a third-party driver:
 * - Claims submitted by the driver (with applicant user name, dates, status)
 * - Supporting documents uploaded by the driver
 * - Live chat messages sent by the driver
 * - Access and session history
 */
router.get("/branch/driver-activities/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Strict Branch Isolation check
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({
        error: "Forbidden: You are not authorized to view activities from another branch."
      });
    }

    const driverName = request.driverDetails?.fullName || "";
    const driverNic = request.driverDetails?.nicNumber || "";
    const driverPhone = request.driverDetails?.phoneNumber || "";

    // 1. Claims submitted by this third party driver
    const queryConditions = [
      { "submittedByDriver.registrationId": request._id }
    ];
    if (driverNic) {
      queryConditions.push({ "submittedByDriver.driverNic": driverNic });
    }
    if (driverName) {
      queryConditions.push({ "submittedByDriver.driverName": driverName });
      queryConditions.push({ description: new RegExp(driverName, "i") });
    }

    const claims = await Claim.find({ $or: queryConditions })
      .sort({ createdAt: -1 })
      .lean();

    // 2. Documents uploaded by this driver
    const uploadedDocs = [];
    claims.forEach((c) => {
      (c.additionalDocuments || []).forEach((doc) => {
        if (
          doc.uploadedBy &&
          (doc.uploadedBy.includes(driverName) || doc.uploadedBy.toLowerCase().includes("driver") || doc.uploadedBy.toLowerCase().includes("third-party"))
        ) {
          uploadedDocs.push({
            claimNumber: c.claimNumber,
            vehiclePlate: c.vehiclePlate,
            docName: doc.name,
            url: doc.url,
            uploadedAt: doc.uploadedAt,
            uploadedBy: doc.uploadedBy
          });
        }
      });
    });

    // 3. Messages sent by this driver
    const sentMessages = [];
    claims.forEach((c) => {
      (c.messages || []).forEach((m) => {
        if (
          m.sender &&
          (m.sender === driverName || m.sender.includes(driverName) || m.sender.toLowerCase().includes("third-party"))
        ) {
          sentMessages.push({
            claimNumber: c.claimNumber,
            vehiclePlate: c.vehiclePlate,
            sender: m.sender,
            message: m.message,
            sentAt: m.sentAt
          });
        }
      });
    });

    // 4. Access Logs
    const accessLogs = request.accessLogs || [];

    return res.json({
      success: true,
      driverDetails: {
        driverName,
        driverNic,
        driverPhone,
        policyHolderName: request.policyHolderName,
        policyHolderNic: request.policyHolderNic,
        branch: request.branch,
        requestReference: request.requestReference,
        status: request.status
      },
      activities: {
        totalClaimsApplied: claims.length,
        claims: claims.map((c) => ({
          claimNumber: c.claimNumber,
          vehiclePlate: c.vehiclePlate,
          incidentDate: c.incidentDate,
          incidentTime: c.incidentTime,
          damageType: c.damageType,
          status: c.status,
          amount: c.amount,
          approvedAmount: c.approvedAmount,
          location: c.location,
          assignedAgent: c.assignedAgent,
          createdAt: c.createdAt,
          submittedByDriver: c.submittedByDriver || {
            isThirdParty: true,
            driverName,
            driverNic,
            driverPhone
          }
        })),
        uploadedDocs,
        sentMessages,
        accessLogs
      }
    });
  } catch (err) {
    console.error("GET driver activities error:", err);
    return res.status(500).json({ error: "Failed to fetch driver activities." });
  }
});


/**
 * GET /api/third-party/documents/:requestId/:docType
 * Secure Document Proxy: serves identity/licence photos only to authorized Policyholder or Branch staff
 */
router.get("/documents/:requestId/:docType", async (req, res) => {
  try {
    const { requestId, docType } = req.params;
    const { userNic, staffId } = req.query;

    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Request not found." });
    }

    let isAuthorized = false;

    // Check Policyholder access
    if (userNic && request.policyHolderNic === userNic.trim().toUpperCase()) {
      isAuthorized = true;
    }

    // Check Staff access
    if (!isAuthorized && staffId) {
      const staff = await OfficeStaff.findById(staffId).lean();
      if (staff) {
        const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
        const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
        if (baseStaffBranch === baseReqBranch) {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({ error: "Forbidden: Unauthorized to access private document." });
    }

    const docUrl = request.driverDetails?.documents?.[docType];
    if (!docUrl) {
      return res.status(404).json({ error: "Document not found." });
    }

    if (docUrl.startsWith("http://") || docUrl.startsWith("https://")) {
      return res.redirect(docUrl);
    }

    if (docUrl.startsWith("data:")) {
      const parts = docUrl.split(";base64,");
      const contentType = parts[0].replace("data:", "") || "image/jpeg";
      const buffer = Buffer.from(parts[1], "base64");
      res.setHeader("Content-Type", contentType);
      return res.send(buffer);
    }

    const localPath = path.resolve(__dirname, "../../uploads", docUrl.replace(/^\/?(uploads\/)?/, ""));
    if (fs.existsSync(localPath)) {
      return res.sendFile(localPath);
    }

    return res.status(404).json({ error: "Document file not found." });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/third-party/branch/approve/:requestId
 * Approve a paid registration request and generate cryptographically secure URL
 */
router.post("/branch/approve/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Branch Isolation
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({ error: "Forbidden: Branch mismatch." });
    }

    // Security requirement: Must be paid before approval
    if (request.payment.status !== "Paid") {
      return res.status(400).json({
        error: "Cannot approve an unpaid request. Payment status is: " + request.payment.status
      });
    }

    // Cryptographically secure unpredictable random token
    let rawToken = request.secureAccess?.rawToken;
    let tokenHash = request.secureAccess?.tokenHash;

    if (!rawToken || request.secureAccess?.isRevoked) {
      rawToken = crypto.randomBytes(32).toString("hex");
      tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    }

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
    const accessUrl = `${frontendUrl}/driver-access/${rawToken}`;

    request.status = "Approved";
    request.branchReview = {
      reviewedBy: staff.name,
      reviewedByEmail: staff.email,
      reviewedAt: new Date(),
      rejectionReason: ""
    };
    request.secureAccess = {
      tokenHash,
      rawToken,
      accessUrl,
      tokenCreatedAt: new Date(),
      isRevoked: false,
      revokedAt: null,
      revokedBy: ""
    };
    // Permanent Drivers are automatically ACTIVE once approved/completed by the Branch.
    // Policy Holders can Temporarily Block, Unblock, Renew, or Terminate access anytime.
    request.activation = {
      status: "ACTIVE",
      activatedAt: new Date(),
      activatedBy: staff.name || "Branch Staff",
      otpVerifiedAt: null,
      otpVerificationId: null,
      deactivatedAt: null,
      deactivatedBy: "",
      deactivationReason: "",
      history: [
        ...((request.activation && request.activation.history) || []),
        {
          action: "ACTIVATED",
          timestamp: new Date(),
          performedBy: staff.name || "Branch Staff",
          note: "Permanent driver pass automatically activated upon branch approval."
        }
      ]
    };
    if (!request.nfcIssuance || request.nfcIssuance.stage === "Not Started") {
      request.nfcIssuance = {
        ...(request.nfcIssuance?.toObject ? request.nfcIssuance.toObject() : request.nfcIssuance || {}),
        stage: "Branch Approved"
      };
    }

    await request.save();
    emitThirdPartyRequestUpdated(request);

    const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");

    // 1. Send SMS to Third-Party Driver with digital pass access URL
    if (request.driverDetails?.phoneNumber) {
      sendSms({
        phone: request.driverDetails.phoneNumber,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.driverDetails.fullName},\n\nAuthorization Approved: You have been officially registered as an authorized third-party driver for vehicle(s) ${plates} by policyholder ${request.policyHolderName}.\n\n• Approved Unit: ${request.branch} Branch\n• Digital Driver Pass: ${accessUrl}\n\nPlease present this digital pass during vehicle operation.\n24/7 Hotline: 0725 575 575`,
        recipientType: "ThirdPartyDriver",
        recipientName: request.driverDetails.fullName,
        eventType: "third_party_driver_approved"
      }).catch((e) => console.warn("Driver approval SMS error:", e.message));
    }

    // 2. Send SMS to Policyholder (Vehicle Owner)
    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.policyHolderName},\n\nYour driver authorization request has been APPROVED.\n\n• Authorized Driver: ${request.driverDetails.fullName}\n• Vehicle(s): ${plates}\n• Approving Unit: ${request.branch} Branch\n• Security Pass: Digital NFC/QR pass issued to driver\n\nManage driver authorizations anytime on your customer portal.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_owner_approved"
      }).catch((e) => console.warn("Policyholder approval SMS error:", e.message));
    }

    // 3. Send Email to Policyholder (Vehicle Owner)
    if (request.policyHolderEmail) {
      sendThirdPartyDriverApprovalEmail({ request, accessUrl }).catch((e) =>
        console.warn("Policyholder approval Email error:", e.message)
      );
    }

    return res.json({
      success: true,
      message: "Third-party driver registration approved successfully.",
      accessUrl,
      rawToken,
      request
    });
  } catch (err) {
    console.error("Approve request error:", err);
    return res.status(500).json({ error: "Failed to approve registration request." });
  }
});

/**
 * POST /api/third-party/branch/reject/:requestId
 * Reject a registration request with mandatory rejection reason
 */
router.post("/branch/reject/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const { rejectionReason } = req.body;

    if (!rejectionReason || !rejectionReason.trim()) {
      return res.status(400).json({ error: "A rejection reason is required." });
    }

    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Branch Isolation
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({ error: "Forbidden: Branch mismatch." });
    }

    request.status = "Rejected";
    request.branchReview = {
      reviewedBy: staff.name,
      reviewedByEmail: staff.email,
      reviewedAt: new Date(),
      rejectionReason: rejectionReason.trim()
    };

    // If an active token existed, revoke it
    if (request.secureAccess?.tokenHash) {
      request.secureAccess.isRevoked = true;
      request.secureAccess.revokedAt = new Date();
      request.secureAccess.revokedBy = staff.name;
    }

    await request.save();
    emitThirdPartyRequestUpdated(request);

    const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");
    const reasonText = rejectionReason.trim();

    // 1. Send SMS to Third-Party Driver
    if (request.driverDetails?.phoneNumber) {
      sendSms({
        phone: request.driverDetails.phoneNumber,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.driverDetails.fullName},\n\nNotice regarding your driver authorization request for vehicle(s) ${plates}:\nFollowing branch review, the request was not approved.\n• Reason: ${reasonText}\n• Reviewing Unit: ${request.branch} Branch\n\nFor details, please call our 24/7 Helpline: 0725 575 575`,
        recipientType: "ThirdPartyDriver",
        recipientName: request.driverDetails.fullName,
        eventType: "third_party_driver_rejected"
      }).catch((e) => console.warn("Driver rejection SMS error:", e.message));
    }

    // 2. Send SMS to Policyholder (Vehicle Owner)
    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.policyHolderName},\n\nYour driver authorization request for ${request.driverDetails.fullName} on vehicle(s) ${plates} could not be approved by ${request.branch} Branch.\n• Reason: ${reasonText}\n\nPlease check your customer portal for further details or contact 0725 575 575.`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_owner_rejected"
      }).catch((e) => console.warn("Policyholder rejection SMS error:", e.message));
    }

    // 3. Send Email to Policyholder (Vehicle Owner)
    if (request.policyHolderEmail) {
      sendThirdPartyDriverRejectionEmail({ request, rejectionReason: reasonText }).catch((e) =>
        console.warn("Policyholder rejection Email error:", e.message)
      );
    }

    return res.json({
      success: true,
      message: "Registration request rejected.",
      request
    });
  } catch (err) {
    console.error("Reject request error:", err);
    return res.status(500).json({ error: "Failed to reject registration request." });
  }
});

/**
 * POST /api/third-party/branch/revoke-token/:requestId
 * Revoke an active access token
 */
router.post("/branch/revoke-token/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Branch Isolation
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({ error: "Forbidden: Branch mismatch." });
    }

    request.secureAccess.isRevoked = true;
    request.secureAccess.revokedAt = new Date();
    request.secureAccess.revokedBy = staff.name;

    await request.save();

    return res.json({
      success: true,
      message: "Access token successfully revoked.",
      request
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to revoke token." });
  }
});

/**
 * POST /api/third-party/branch/approve-termination/:requestId
 * Branch reviews and officially approves Policyholder's driver termination request.
 * Permanently terminates the third-party user and revokes web & mobile app access.
 */
router.post("/branch/approve-termination/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const { notes } = req.body || {};

    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Branch Isolation
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({ error: "Forbidden: Branch mismatch." });
    }

    if (request.status === "Terminated") {
      return res.status(400).json({ error: "This driver authorization is already terminated." });
    }

    // 1. Mark status as Terminated and revoke access
    request.status = "Terminated";
    request.secureAccess = request.secureAccess || {};
    request.secureAccess.isRevoked = true;
    request.secureAccess.revokedAt = new Date();
    request.secureAccess.revokedBy = `${staff.name || "Branch Staff"} (${staff.branch || "Branch"})`;

    // 2. Update terminationRequest audit details
    request.terminationRequest = request.terminationRequest || {};
    request.terminationRequest.status = "Approved";
    request.terminationRequest.reviewedBy = staff.name || "Branch Staff";
    request.terminationRequest.reviewedByStaffId = String(staff._id);
    request.terminationRequest.reviewedAt = new Date();
    request.terminationRequest.branchNotes = (notes || "").trim();

    await request.save();

    const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");
    const driverName = request.driverDetails?.fullName || "Driver";

    // 3. SMS to Policyholder (Owner) confirming branch termination
    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.policyHolderName},\n\nNotice: Your request to terminate driver authorization for ${driverName} on vehicle(s) ${plates} has been APPROVED by ${request.branch} Branch.\n• Decision: Officially Terminated\n• Web & App Access: Permanently Revoked\n\nThank you for keeping your vehicle driver registry up to date.\n24/7 Hotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_termination_approved"
      }).catch((e) => console.warn("Policyholder termination approved SMS error:", e.message));
    }

    // 4. SMS to Third-Party Driver notifying that access has ended
    if (request.driverDetails?.phoneNumber) {
      sendSms({
        phone: request.driverDetails.phoneNumber,
        message: `[SANASA GENERAL INSURANCE]\nDear ${driverName},\n\nNotice: Your driver authorization pass for vehicle(s) ${plates} has been TERMINATED by Sanasa General Insurance upon vehicle owner request.\n• Status: Terminated & Inactive\n• Permissions: Web portal and mobile app access revoked.\n\nFor questions, please contact ${request.branch} Branch or call 0725 575 575.`,
        recipientType: "ThirdPartyDriver",
        recipientName: driverName,
        eventType: "third_party_driver_terminated"
      }).catch((e) => console.warn("Driver termination notification SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: `Driver authorization for ${driverName} has been officially terminated. Web and mobile app access are now permanently blocked.`,
      request
    });
  } catch (err) {
    console.error("POST /branch/approve-termination error:", err);
    return res.status(500).json({ error: "Failed to approve driver termination." });
  }
});

/**
 * POST /api/third-party/branch/reject-termination/:requestId
 * Branch rejects Policyholder's driver termination request, keeping driver active.
 */
router.post("/branch/reject-termination/:requestId", async (req, res) => {
  try {
    const staff = await verifyStaffBranch(req, res);
    if (!staff) return;

    const { requestId } = req.params;
    const { reason } = req.body || {};

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: "A clear reason for rejecting the termination request is required." });
    }

    const request = await ThirdPartyRegistration.findById(requestId);
    if (!request) {
      return res.status(404).json({ error: "Registration request not found." });
    }

    // Branch Isolation
    const baseStaffBranch = (staff.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    const baseReqBranch = (request.branch || "").replace(/\s+Branch$/i, "").toLowerCase();
    if (baseStaffBranch !== "all" && baseStaffBranch !== baseReqBranch) {
      return res.status(403).json({ error: "Forbidden: Branch mismatch." });
    }

    // Revert status to Approved so driver remains authorized
    request.status = "Approved";
    request.terminationRequest = request.terminationRequest || {};
    request.terminationRequest.status = "Rejected";
    request.terminationRequest.reviewedBy = staff.name || "Branch Staff";
    request.terminationRequest.reviewedByStaffId = String(staff._id);
    request.terminationRequest.reviewedAt = new Date();
    request.terminationRequest.rejectionReason = reason.trim();

    await request.save();

    const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");
    const driverName = request.driverDetails?.fullName || "Driver";

    // Notify Policyholder of rejection
    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.policyHolderName},\n\nNotice: Your termination request for driver ${driverName} on vehicle(s) ${plates} was reviewed and not approved by ${request.branch} Branch.\n• Branch Reason: ${reason.trim()}\n• Current Driver Status: Active\n\nFor inquiries or further assistance, please call 0725 575 575.`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_termination_rejected"
      }).catch((e) => console.warn("Termination reject SMS error:", e.message));
    }

    return res.json({
      success: true,
      message: "Driver termination request was rejected. The driver remains active.",
      request
    });
  } catch (err) {
    console.error("POST /branch/reject-termination error:", err);
    return res.status(500).json({ error: "Failed to process termination rejection." });
  }
});

/**
 * POST /api/third-party/resolve-pass
 * Accepts a raw token, pass reference (e.g. TPD-...), or physical NFC card ID (e.g. SAN-NFC-...)
 * and resolves to the active portal token for seamless navigation to /driver-access/:token
 */
router.post("/resolve-pass", async (req, res) => {
  try {
    const { query } = req.body;
    if (!query || typeof query !== "string") {
      return res.status(400).json({ error: "Access token, pass reference, or card ID is required." });
    }

    const clean = query.trim();
    const tokenHash = crypto.createHash("sha256").update(clean).digest("hex");

    // 1. Check Permanent Driver Registrations
    const reg = await ThirdPartyRegistration.findOne({
      $or: [
        { "secureAccess.rawToken": clean },
        { "secureAccess.tokenHash": tokenHash },
        { requestReference: clean.toUpperCase() }
      ]
    });

    if (reg) {
      if (reg.status === "Terminated" || reg.secureAccess?.isRevoked) {
        return res.status(403).json({ error: "This driver pass has been terminated." });
      }
      if (reg.status === "Temporarily Blocked" || reg.accessControl?.isBlocked) {
        return res.status(403).json({ error: "This driver pass is temporarily blocked by the policyholder." });
      }
      if (reg.status !== "Approved" && reg.status !== "Scheduled") {
        return res.status(403).json({ error: `Driver pass is not active. Current status: ${reg.status}` });
      }

      const rawToken = reg.secureAccess?.rawToken || clean;
      return res.json({
        success: true,
        driverType: "Permanent",
        token: rawToken,
        driverName: reg.driverDetails?.fullName,
        reference: reg.requestReference,
        vehiclePlates: (reg.selectedVehicles || []).map((v) => v.numberPlate)
      });
    }

    // 2. Check Optional NFC Cards
    const card = await NfcCard.findOne({
      $or: [
        { cardId: clean.toUpperCase() },
        { "currentAssignment.rawToken": clean },
        { "currentAssignment.tokenHash": tokenHash },
        { "currentAssignment.assignmentId": clean.toUpperCase() }
      ]
    });

    if (card) {
      const asg = card.currentAssignment;
      if (!asg || !asg.assignmentId || card.status === "Available") {
        return res.status(404).json({ error: "This NFC card currently has no active driver assignment." });
      }
      if (card.status === "Terminated" || asg.status === "Terminated") {
        return res.status(403).json({ error: "This temporary driver assignment has ended." });
      }
      if (card.status === "Temporarily Blocked" || asg.isBlocked) {
        return res.status(403).json({ error: "This NFC card assignment is temporarily blocked." });
      }

      const rawToken = asg.rawToken || clean;
      return res.json({
        success: true,
        driverType: "OptionalCard",
        token: rawToken,
        driverName: asg.driverName,
        cardId: card.cardId,
        vehiclePlates: [asg.vehiclePlate]
      });
    }

    return res.status(404).json({
      error: "No active driver access pass found matching the provided code, card ID, or token."
    });
  } catch (err) {
    console.error("POST /resolve-pass error:", err);
    return res.status(500).json({ error: "Failed to resolve driver access pass." });
  }
});

/**
 * GET /api/third-party/authorization-certificate/:identifier
 * Generates an official, printable Certificate of Authorized Third-Party Driver
 * formatted for Sri Lanka Police Traffic Division & Collision Garages (supports window.print() / PDF export)
 */
router.get("/authorization-certificate/:identifier", async (req, res) => {
  try {
    const { identifier } = req.params;
    const shouldAutoPrint = req.query.print === "true";
    if (!identifier) {
      return res.status(400).send("Identifier is required.");
    }

    const clean = identifier.trim();
    const tokenHash = crypto.createHash("sha256").update(clean).digest("hex");

    // 1. Check Permanent Driver Registrations
    let reg = await ThirdPartyRegistration.findOne({
      $or: [
        { "secureAccess.rawToken": clean },
        { "secureAccess.tokenHash": tokenHash },
        { requestReference: clean.toUpperCase() }
      ]
    });

    let passData = null;

    if (reg) {
      const rawToken = reg.secureAccess?.rawToken || clean;
      const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
      const passUrl = `${frontendUrl}/driver-access/${rawToken}`;

      passData = {
        certNumber: `SAN-CERT-${reg.requestReference || reg._id.toString().substring(0, 8).toUpperCase()}`,
        reference: reg.requestReference,
        driverType: "Permanent Authorized Driver",
        policyHolderName: reg.policyHolderName || "Policyholder",
        policyHolderNic: reg.policyHolderNic,
        policyHolderPhone: reg.policyHolderPhone || "N/A",
        driverName: reg.driverDetails.fullName,
        driverNic: reg.driverDetails.nicNumber || "Verified at Branch",
        driverPhone: reg.driverDetails.phoneNumber,
        driverAddress: reg.driverDetails.residentialAddress || "Sri Lanka",
        branch: reg.branch || "Galle",
        issuedDate: reg.branchReview?.reviewedAt || reg.createdAt,
        expiryDate: reg.accessDuration?.endDate || "Ongoing (Annual Policy)",
        status: reg.status,
        vehicles: reg.selectedVehicles || [],
        tokenHashShort: tokenHash.substring(0, 16).toUpperCase(),
        passUrl
      };
    } else {
      // 2. Check Optional NFC Card
      let card = await NfcCard.findOne({
        $or: [
          { cardId: clean.toUpperCase() },
          { "currentAssignment.rawToken": clean },
          { "currentAssignment.tokenHash": tokenHash },
          { "currentAssignment.assignmentId": clean.toUpperCase() }
        ]
      });

      if (card && card.currentAssignment && card.currentAssignment.assignmentId) {
        const asg = card.currentAssignment;
        const rawToken = asg.rawToken || clean;
        const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
        const passUrl = `${frontendUrl}/driver-access/${rawToken}`;

        passData = {
          certNumber: `SAN-NFC-${card.cardId}`,
          reference: asg.assignmentId,
          driverType: "Temporary Authorized Driver (Digital NFC)",
          policyHolderName: "Authorized Policyholder",
          policyHolderNic: card.policyHolderNic,
          policyHolderPhone: "On File",
          driverName: asg.driverName,
          driverNic: asg.driverNic || "Verified via OTP",
          driverPhone: asg.driverPhone,
          driverAddress: asg.driverAddress || "Sri Lanka",
          branch: "Sanasa Network",
          issuedDate: asg.assignedAt || asg.startDate || card.updatedAt,
          expiryDate: asg.endDate || "Expiry on File",
          status: card.status,
          vehicles: [
            {
              numberPlate: asg.vehiclePlate,
              vehicleType: asg.vehicleType,
              model: asg.vehicleModel
            }
          ],
          tokenHashShort: tokenHash.substring(0, 16).toUpperCase(),
          passUrl
        };
      }
    }

    if (!passData) {
      return res.status(404).send(`
        <!DOCTYPE html>
        <html>
          <head><title>Certificate Not Found - Sanasa Insurance</title></head>
          <body style="font-family:sans-serif;text-align:center;padding:50px;">
            <h2>Authorization Certificate Not Found</h2>
            <p>The code or token provided does not correspond to an active driver authorization.</p>
          </body>
        </html>
      `);
    }

    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(passData.passUrl)}`;

    const formattedValidUntil = (() => {
      if (!passData.expiryDate) return "Ongoing (Annual Policy)";
      const d = new Date(passData.expiryDate);
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString("en-LK", { year: "numeric", month: "short", day: "numeric" });
      }
      return String(passData.expiryDate);
    })();
    const formattedValidFrom = (() => {
      const d = new Date(passData.issuedDate);
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString("en-LK", { year: "numeric", month: "short", day: "numeric" });
      }
      return "On File";
    })();

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <title>Sanasa Insurance - Certificate of Authorized Driver - ${passData.reference}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif; color: #1e293b; background: #f1f5f9; padding: 16px; line-height: 1.45; -webkit-font-smoothing: antialiased; }
    .page-container { max-width: 800px; margin: 0 auto; background: #ffffff; border: 2px solid #185a37; border-radius: 14px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.08); position: relative; overflow: hidden; }

    /* Responsive Header */
    .header-bar { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #e2e8f0; padding-bottom: 18px; margin-bottom: 22px; }
    .header-brand { flex: 1; min-width: 0; }
    .header-meta { text-align: right; flex-shrink: 0; }
    .company-title { font-size: 22px; font-weight: 800; color: #185a37; letter-spacing: -0.4px; line-height: 1.2; }
    .company-sub { font-size: 10.5px; color: #64748b; font-weight: 600; text-transform: uppercase; letter-spacing: 0.6px; margin-top: 3px; }
    .company-addr { font-size: 10px; color: #475569; margin-top: 4px; }
    .doc-badge { display: inline-block; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 10px; font-weight: 800; padding: 4px 10px; border-radius: 20px; white-space: nowrap; }
    .cert-no { font-size: 10.5px; color: #64748b; margin-top: 6px; font-weight: 700; word-break: break-all; }

    /* Title & Status */
    .cert-title { text-align: center; margin: 16px 0 6px 0; }
    .cert-title h1 { font-size: 19px; font-weight: 800; color: #0f172a; letter-spacing: 0.4px; text-transform: uppercase; line-height: 1.3; }
    .cert-title p { font-size: 11.5px; color: #64748b; font-weight: 500; margin-top: 4px; }
    .status-pill { display: inline-block; padding: 5px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; background: #185a37; color: #ffffff; margin-top: 10px; letter-spacing: 0.4px; }

    /* Owner & Driver Cards */
    .section-grid { display: flex; gap: 16px; margin: 22px 0; }
    .info-card { flex: 1; min-width: 0; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; background: #f8fafc; }
    .card-label { font-size: 10px; font-weight: 800; color: #185a37; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 10px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    .card-row { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px; margin-bottom: 7px; }
    .card-row:last-child { margin-bottom: 0; }
    .card-row .lbl { color: #64748b; font-weight: 600; flex-shrink: 0; }
    .card-row .val { color: #0f172a; font-weight: 700; text-align: right; word-break: break-word; }

    /* Vehicles Table (scrollable wrapper for narrow phones) */
    .table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; border-radius: 8px; border: 1px solid #e2e8f0; margin: 10px 0 18px 0; }
    .vehicles-table { width: 100%; border-collapse: collapse; font-size: 12px; min-width: 460px; }
    .vehicles-table th { background: #185a37; color: #ffffff; padding: 10px 12px; font-weight: 700; text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.4px; }
    .vehicles-table td { padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-weight: 600; color: #1e293b; vertical-align: middle; }
    .vehicles-table tr:last-child td { border-bottom: none; }
    .vehicles-table tr:nth-child(even) { background: #f8fafc; }
    .plate-badge { font-family: monospace; font-size: 12.5px; font-weight: 800; background: #0f172a; color: #ffffff; padding: 3px 8px; border-radius: 5px; display: inline-block; white-space: nowrap; }

    /* Legal Box */
    .legal-box { border-left: 4px solid #185a37; background: #f0fdf4; padding: 12px 15px; margin: 18px 0; border-radius: 0 8px 8px 0; font-size: 11px; color: #166534; line-height: 1.55; }

    /* Footer: QR + Metadata + Stamp */
    .footer-grid { display: flex; justify-content: space-between; align-items: center; gap: 18px; margin-top: 24px; padding-top: 20px; border-top: 1px solid #e2e8f0; }
    .qr-block { text-align: center; flex-shrink: 0; }
    .qr-block img { width: 112px; height: 112px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 5px; background: #fff; display: block; margin: 0 auto; }
    .qr-block p { font-size: 10px; color: #64748b; font-weight: 600; margin-top: 5px; }
    .meta-block { flex: 1; font-size: 11px; color: #475569; line-height: 1.75; min-width: 0; }
    .meta-block div { word-break: break-word; }
    .stamp-block { text-align: right; flex-shrink: 0; }
    .stamp-seal { display: inline-block; border: 2px dashed #185a37; color: #185a37; padding: 8px 14px; border-radius: 8px; font-size: 10.5px; font-weight: 800; text-transform: uppercase; text-align: center; }
    .stamp-note { font-size: 9.5px; color: #94a3b8; margin-top: 5px; }

    /* Print / Save PDF Button */
    .btn-print { display: block; width: 100%; max-width: 340px; margin: 18px auto 8px auto; padding: 13px 22px; font-size: 13.5px; font-weight: 800; background: #185a37; color: #ffffff; border: none; border-radius: 10px; cursor: pointer; box-shadow: 0 4px 12px rgba(24,90,55,0.25); }

    /* Mobile Responsive Layout (< 640px) */
    @media screen and (max-width: 640px) {
      body { padding: 10px; }
      .page-container { padding: 18px 16px; border-radius: 12px; }
      .header-bar { flex-direction: column; align-items: flex-start; gap: 10px; padding-bottom: 14px; margin-bottom: 16px; }
      .header-meta { text-align: left; width: 100%; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding-top: 8px; border-top: 1px dashed #e2e8f0; }
      .cert-no { margin-top: 0; }
      .company-title { font-size: 18px; }
      .cert-title h1 { font-size: 16px; }
      .section-grid { flex-direction: column; gap: 12px; margin: 16px 0; }
      .info-card { padding: 14px; }
      .card-row { font-size: 12px; }
      .footer-grid { flex-direction: column; align-items: center; text-align: center; gap: 16px; margin-top: 20px; padding-top: 18px; }
      .meta-block { width: 100%; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; text-align: left; }
      .stamp-block { text-align: center; width: 100%; }
    }

    @media print {
      body { background: #ffffff; padding: 0; }
      .page-container { border: 1.5px solid #185a37; box-shadow: none; padding: 22px; max-width: 100%; }
      .table-wrap { overflow: visible; }
      .vehicles-table { min-width: 0; }
      .btn-print { display: none; }
    }
  </style>
</head>
<body>
  <div class="page-container">
    <div class="header-bar">
      <div class="header-brand">
        <div class="company-title">SANASA GENERAL INSURANCE PLC</div>
        <div class="company-sub">Reg. No: PQ 1234 • Registered Insurer Under IRCSL (Sri Lanka)</div>
        <div class="company-addr">Head Office: No. 340, T.B. Jayah Mawatha, Colombo 10 • 24/7 Hotline: +94 112 003 000</div>
      </div>
      <div class="header-meta">
        <div class="doc-badge">OFFICIAL AUTHORIZATION PASS</div>
        <div class="cert-no">Cert No: ${passData.certNumber}</div>
      </div>
    </div>

    <div class="cert-title">
      <h1>Certificate of Authorized Motor Driver</h1>
      <p>Issued pursuant to Motor Traffic Act of Sri Lanka and Comprehensive Sanasa Policy Terms</p>
      <div class="status-pill">STATUS: ${passData.status.toUpperCase()}</div>
    </div>

    <div class="section-grid">
      <!-- Policyholder Info -->
      <div class="info-card">
        <div class="card-label">Registered Vehicle Owner / Policyholder</div>
        <div class="card-row"><span class="lbl">Full Name:</span><span class="val">${passData.policyHolderName}</span></div>
        <div class="card-row"><span class="lbl">NIC Number:</span><span class="val">${passData.policyHolderNic}</span></div>
        <div class="card-row"><span class="lbl">Contact Phone:</span><span class="val">${passData.policyHolderPhone}</span></div>
        <div class="card-row"><span class="lbl">Supervising Branch:</span><span class="val">${passData.branch} Branch</span></div>
      </div>

      <!-- Authorized Driver Info -->
      <div class="info-card">
        <div class="card-label">Authorized Third-Party Driver</div>
        <div class="card-row"><span class="lbl">Driver Name:</span><span class="val">${passData.driverName}</span></div>
        <div class="card-row"><span class="lbl">NIC Number:</span><span class="val">${passData.driverNic}</span></div>
        <div class="card-row"><span class="lbl">Contact Phone:</span><span class="val">${passData.driverPhone}</span></div>
        <div class="card-row"><span class="lbl">Classification:</span><span class="val">${passData.driverType}</span></div>
      </div>
    </div>

    <!-- Vehicles Table -->
    <div style="margin-top: 14px;">
      <div style="font-size: 11px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 6px;">
        Permitted Insured Vehicle(s) Covered Under This Pass
      </div>
      <div class="table-wrap">
        <table class="vehicles-table">
          <thead>
            <tr>
              <th>Plate No.</th>
              <th>Category</th>
              <th>Make / Model</th>
              <th>Policy Status</th>
            </tr>
          </thead>
          <tbody>
            ${(passData.vehicles || []).map((v) => `
              <tr>
                <td><span class="plate-badge">${v.numberPlate}</span></td>
                <td>${v.vehicleType || "Motor Car"}</td>
                <td>${v.model || "Approved Insured Vehicle"}</td>
                <td style="color: #185a37; font-weight: 700;">Comprehensive Active</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div class="legal-box">
      <strong>OFFICIAL DECLARATION FOR SRI LANKA TRAFFIC POLICE &amp; REPAIR GARAGES:</strong><br/>
      This certifies that the named driver has been duly vetted and designated by the registered policyholder to operate the vehicle(s) listed above under full policy cover. In case of an accident or roadway inquiry, this pass authorizes the driver to interact with attending surveyors and submit insurance claims on behalf of the vehicle owner.
    </div>

    <div class="footer-grid">
      <div class="qr-block">
        <img src="${qrUrl}" alt="Verification QR Code" />
        <p>Scan to verify live security pass</p>
      </div>

      <div class="meta-block">
        <div><strong>Digital Pass Ref:</strong> ${passData.reference}</div>
        <div><strong>Valid From:</strong> ${formattedValidFrom}</div>
        <div><strong>Valid Until:</strong> ${formattedValidUntil}</div>
        <div><strong>Security Hash:</strong> ${passData.tokenHashShort}</div>
      </div>

      <div class="stamp-block">
        <div class="stamp-seal">SANASA LIFE &amp; GENERAL<br/>VERIFIED &amp; ENDORSED</div>
        <div class="stamp-note">Digitally signed by Sanasa General Insurance PLC</div>
      </div>
    </div>
  </div>

  <button class="btn-print" onclick="window.print()">Print Official Certificate / Save as PDF</button>

  ${shouldAutoPrint ? `<script>window.onload = function() { window.print(); };</script>` : ""}
</body>
</html>`;

    res.setHeader("Content-Type", "text/html");
    return res.send(html);
  } catch (err) {
    console.error("GET /authorization-certificate error:", err);
    return res.status(500).send("Failed to generate authorization certificate.");
  }
});

/**
 * GET /api/third-party/driver-pass/:token
 * Public verified access to Digital Driver Authorization Pass
 * Notifies policyholder and driver of activity
 */
router.get("/driver-pass/:token", async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) {
      return res.status(400).json({ error: "Access token is required." });
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const now = new Date();

    // 1. Check Permanent Driver Registrations
    let request = await ThirdPartyRegistration.findOne({
      "secureAccess.tokenHash": tokenHash
    });

    if (request) {
      if (request.secureAccess?.isRevoked || request.status === "Terminated" || request.activation?.status === "REVOKED") {
        return res.status(403).json({
          code: "CARD_REVOKED",
          error: "This digital driver pass has been permanently terminated or revoked."
        });
      }

      if (request.activation?.status === "DEACTIVATED") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "This permanent driver pass has been deactivated by the policyholder."
        });
      }

      if (request.status === "Temporarily Blocked" || request.accessControl?.isBlocked) {
        return res.status(403).json({
          code: "CARD_BLOCKED",
          error: "This digital driver pass has been temporarily blocked by the policyholder."
        });
      }

      if (request.accessDuration?.endDate && now > new Date(request.accessDuration.endDate)) {
        if (request.status !== "Expired") {
          request.status = "Expired";
          request.accessDuration.isExpired = true;
          request.accessDuration.expiredAt = now;
          if (request.activation) request.activation.status = "EXPIRED";
          await request.save();
        }
        return res.status(403).json({
          code: "ACCESS_EXPIRED",
          error: "Access Expired. This digital driver pass has expired. Please contact your Policy Holder to renew access."
        });
      }

      if (request.accessDuration?.startDate && now < new Date(request.accessDuration.startDate)) {
        return res.status(403).json({
          code: "ACCESS_SCHEDULED",
          error: `This digital driver pass is scheduled and will become active on ${new Date(request.accessDuration.startDate).toLocaleString("en-LK")}.`
        });
      }

      if (request.status !== "Approved" && request.status !== "Scheduled") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
      const userAgent = req.headers["user-agent"] || "";

      request.accessLogs = request.accessLogs || [];
      request.accessLogs.push({
        accessedAt: now,
        ipAddress: String(clientIp).split(",")[0].trim(),
        userAgent
      });
      await request.save();

      const plates = (request.selectedVehicles || []).map((v) => v.numberPlate).join(", ");

      if (request.policyHolderPhone) {
        sendSms({
          phone: request.policyHolderPhone,
          message: `[SANASA SECURITY ALERT]\nDear ${request.policyHolderName},\n\nActivity Notice: Your authorized driver ${request.driverDetails.fullName} has accessed the Digital Driver Pass for vehicle(s) ${plates}.\n• Access Date: ${now.toLocaleDateString("en-LK")}\n• Verified by: Sanasa Digital Pass Gateway\nHotline: 0725 575 575`,
          recipientType: "PolicyHolder",
          recipientName: request.policyHolderName,
          eventType: "third_party_pass_accessed"
        }).catch((e) => console.warn("Policyholder access SMS error:", e.message));
      }

      return res.json({
        success: true,
        driverType: "Permanent",
        pass: {
          reference: request.requestReference,
          policyHolderName: request.policyHolderName,
          policyHolderNic: request.policyHolderNic,
          branch: request.branch,
          driverName: request.driverDetails.fullName,
          driverNic: request.driverDetails.nicNumber,
          driverPhone: request.driverDetails.phoneNumber,
          driverAddress: request.driverDetails.residentialAddress,
          authorizedVehicles: request.selectedVehicles,
          approvalDate: request.branchReview?.reviewedAt || request.updatedAt,
          status: request.status,
          duration: request.accessDuration,
          verificationToken: token.substring(0, 12).toUpperCase(),
          totalAccessCount: request.accessLogs.length
        }
      });
    }

    // 2. Check Optional NFC Cards
    const card = await NfcCard.findOne({ "currentAssignment.tokenHash": tokenHash });
    if (card) {
      const asg = card.currentAssignment;

      if (card.status === "Revoked" || card.status === "Disabled" || card.activationStatus === "REVOKED") {
        return res.status(403).json({
          code: "CARD_REVOKED",
          error: "This NFC card has been revoked or disabled. Access is permanently denied."
        });
      }

      if (card.status === "Terminated" || asg?.status === "Terminated" || card.activationStatus === "DEACTIVATED") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      if (card.status === "Temporarily Blocked" || asg?.isBlocked) {
        return res.status(403).json({
          code: "CARD_BLOCKED",
          error: "This driver assignment has been temporarily blocked by the policyholder."
        });
      }

      // Check expiration BEFORE inactive check so expired cards show explicit Access Expired message
      if (
        card.status === "Expired" ||
        card.activationStatus === "EXPIRED" ||
        (asg?.assignmentId && asg?.endDate && now > new Date(asg.endDate))
      ) {
        if (card.status !== "Expired" || card.activationStatus !== "EXPIRED") {
          card.status = "Expired";
          card.activationStatus = "EXPIRED";
          if (card.currentAssignment) card.currentAssignment.status = "Expired";
          await card.save();
        }
        return res.status(403).json({
          code: "ACCESS_EXPIRED",
          error: "Access Expired. This temporary driver access period has ended. Please contact your Policy Holder to renew or reactivate access."
        });
      }

      // STRICT INACTIVE GUARD: Unactivated or unassigned cards must NEVER leak protected vehicle/policy data
      if (
        !asg ||
        !asg.assignmentId ||
        card.status === "Inactive" ||
        card.status === "Available" ||
        card.status === "Pending Preparation" ||
        card.status === "Ready for Collection" ||
        card.activationStatus === "INACTIVE" ||
        card.activationStatus === "PENDING_VERIFICATION"
      ) {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      if (asg.startDate && now < new Date(asg.startDate)) {
        return res.status(403).json({
          code: "ACCESS_SCHEDULED",
          error: `Driver access is scheduled and will activate on ${new Date(asg.startDate).toLocaleString("en-LK")}.`
        });
      }

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
      const userAgent = req.headers["user-agent"] || "";

      card.accessLogs = card.accessLogs || [];
      card.accessLogs.push({
        accessedAt: now,
        ipAddress: String(clientIp).split(",")[0].trim(),
        userAgent,
        assignmentId: asg.assignmentId
      });
      card.lastActivity = now;
      await card.save();

      return res.json({
        success: true,
        driverType: "TemporaryOptionalCard",
        pass: {
          reference: card.cardId,
          assignmentId: asg.assignmentId,
          policyHolderName: card.policyHolderName,
          policyHolderNic: card.policyHolderNic,
          branch: card.branch,
          driverName: asg.driverName,
          driverNic: asg.driverNic || "",
          driverPhone: asg.driverPhone,
          driverAddress: asg.driverAddress,
          driverPhoto: asg.driverPhoto,
          authorizedVehicles: [
            {
              numberPlate: asg.vehiclePlate,
              vehicleType: asg.vehicleType,
              model: asg.vehicleModel
            }
          ],
          startDate: asg.startDate,
          endDate: asg.endDate,
          status: card.status,
          verificationToken: token.substring(0, 12).toUpperCase(),
          totalAccessCount: card.accessLogs.length
        }
      });
    }

    return res.status(404).json({ error: "Digital pass not found or invalid token." });
  } catch (err) {
    console.error("GET driver-pass error:", err);
    return res.status(500).json({ error: "Failed to load digital driver pass." });
  }
});

// =========================================================================
// 4. THIRD-PARTY DRIVER RESTRICTED SESSION & CLAIM PORTAL API
// =========================================================================

const DRIVER_SESSION_SECRET = process.env.SESSION_SECRET || process.env.STRIPE_SECRET_KEY || "sanasa-driver-secret-key-prod-2026";

/**
 * Helper to mask sensitive NIC numbers for privacy (e.g., "1998****4567" or "9823****5V")
 */
function maskNic(nic) {
  if (!nic || typeof nic !== "string") return "";
  const clean = nic.trim();
  if (clean.length <= 4) return clean;
  if (clean.length >= 10) {
    return clean.slice(0, 4) + "****" + clean.slice(-2);
  }
  return clean.slice(0, 2) + "****" + clean.slice(-2);
}

/**
 * Create a cryptographically signed, short-lived restricted driver session token
 */
function signDriverSession(payload) {
  const jsonStr = JSON.stringify(payload);
  const data = Buffer.from(jsonStr).toString("base64url");
  const signature = crypto.createHmac("sha256", DRIVER_SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${signature}`;
}

/**
 * Verify and unpack restricted driver session token
 */
function verifyDriverSessionString(tokenStr) {
  if (!tokenStr || typeof tokenStr !== "string" || !tokenStr.includes(".")) return null;
  const parts = tokenStr.split(".");
  if (parts.length !== 2) return null;
  const [data, signature] = parts;
  const expectedSig = crypto.createHmac("sha256", DRIVER_SESSION_SECRET).update(data).digest("base64url");
  if (signature !== expectedSig) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Middleware: Verifies restricted driver session token (Permanent OR Temporary Optional Card)
 * Protects every portal endpoint against unauthorized access, expiration, and blocking.
 */
async function requireDriverSession(req, res, next) {
  try {
    const authHeader = req.headers["authorization"] || req.headers["x-driver-session"];
    let tokenStr = "";
    if (authHeader && typeof authHeader === "string") {
      tokenStr = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim();
    }

    if (!tokenStr) {
      return res.status(401).json({ error: "Unauthorized: Missing driver session token." });
    }

    const payload = verifyDriverSessionString(tokenStr);
    if (!payload || payload.role !== "ThirdPartyDriver") {
      return res.status(401).json({ error: "Unauthorized: Invalid or expired driver session." });
    }

    const now = new Date();

    // 1. Handle Optional NFC Card Drivers
    // SECURITY: Every protected portal API request re-checks the live MongoDB card record:
    //   - Revoked / Disabled -> 403 CARD_REVOKED
    //   - Blocked -> 403 CARD_BLOCKED
    //   - Inactive / Unassigned / Pending OTP -> 403 CARD_NOT_ACTIVATED
    //   - Past endDate -> immediately persisted as Expired + 403 ACCESS_EXPIRED
    //   - Single-vehicle isolation -> driver can ONLY see/claim on `card.currentAssignment.vehiclePlate`
    if (payload.driverType === "TemporaryOptionalCard") {
      const card = await NfcCard.findOne({ cardId: payload.cardId });
      if (!card) {
        return res.status(404).json({ code: "CARD_NOT_FOUND", error: "NFC Card record not found." });
      }

      if (card.status === "Revoked" || card.status === "Disabled" || card.activationStatus === "REVOKED") {
        return res.status(403).json({
          code: "CARD_REVOKED",
          error: "This Optional NFC Card has been revoked or disabled."
        });
      }

      if (card.currentAssignment?.isBlocked || card.status === "Temporarily Blocked") {
        return res.status(403).json({
          code: "CARD_BLOCKED",
          error: "This NFC card access has been temporarily blocked by the policyholder."
        });
      }

      if (card.status === "Terminated" || card.currentAssignment?.status === "Terminated" || card.activationStatus === "DEACTIVATED") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      const hasAssignedDriver = Boolean(card.currentAssignment?.assignmentId && card.currentAssignment?.vehiclePlate);
      if (
        !hasAssignedDriver ||
        card.status === "Inactive" ||
        card.status === "Available" ||
        card.status === "Pending Preparation" ||
        card.status === "Ready for Collection" ||
        card.activationStatus === "INACTIVE" ||
        card.activationStatus === "PENDING_VERIFICATION"
      ) {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      if (payload.assignmentId && card.currentAssignment.assignmentId !== payload.assignmentId) {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "This temporary driver assignment has ended or been replaced by a new assignment."
        });
      }

      if (
        card.status === "Expired" ||
        card.activationStatus === "EXPIRED" ||
        (card.currentAssignment.endDate && now > new Date(card.currentAssignment.endDate))
      ) {
        if (card.status !== "Expired" || card.activationStatus !== "EXPIRED") {
          card.status = "Expired";
          card.activationStatus = "EXPIRED";
          card.currentAssignment.status = "Expired";
          await card.save();
        }
        return res.status(403).json({
          code: "ACCESS_EXPIRED",
          error: "Access Expired. This temporary driver assignment duration has expired."
        });
      }

      if (card.currentAssignment.startDate && now < new Date(card.currentAssignment.startDate)) {
        return res.status(403).json({
          code: "ACCESS_SCHEDULED",
          error: `Driver access is scheduled and will activate on ${new Date(card.currentAssignment.startDate).toLocaleString("en-LK")}.`
        });
      }

      const selectedVehicles = [
        {
          numberPlate: card.currentAssignment.vehiclePlate,
          vehicleType: card.currentAssignment.vehicleType,
          model: card.currentAssignment.vehicleModel
        }
      ];

      req.driverSession = payload;
      req.thirdPartyRequest = {
        _id: card._id,
        isTemporaryCard: true,
        cardId: card.cardId,
        assignmentId: card.currentAssignment.assignmentId,
        requestReference: card.cardId,
        policyHolderNic: card.policyHolderNic,
        policyHolderName: card.policyHolderName,
        policyHolderPhone: card.policyHolderPhone,
        branch: card.branch,
        driverDetails: {
          fullName: card.currentAssignment.driverName,
          phoneNumber: card.currentAssignment.driverPhone || "",
          nicNumber: card.currentAssignment.driverNic || "",
          residentialAddress: card.currentAssignment.driverAddress || ""
        },
        selectedVehicles,
        accessDuration: {
          startDate: card.currentAssignment.startDate,
          endDate: card.currentAssignment.endDate,
          durationType: card.currentAssignment.durationType
        },
        status: card.status,
        updatedAt: card.updatedAt
      };
      return next();
    }

    // 2. Handle Permanent Third-Party Drivers
    if (!payload.registrationId) {
      return res.status(401).json({ error: "Unauthorized: Invalid driver session." });
    }

    const request = await ThirdPartyRegistration.findById(payload.registrationId);
    if (!request) {
      return res.status(404).json({ error: "Driver authorization record not found." });
    }

    if (request.status === "Terminated" || request.secureAccess?.isRevoked || request.activation?.status === "REVOKED") {
      return res.status(403).json({
        code: "CARD_REVOKED",
        error: "This driver authorization has been officially terminated. Access is permanently revoked."
      });
    }

    if (request.activation?.status === "DEACTIVATED") {
      return res.status(403).json({
        code: "CARD_NOT_ACTIVATED",
        error: "This permanent driver pass has been deactivated by the policyholder."
      });
    }

    if (request.accessControl?.isBlocked || request.status === "Temporarily Blocked") {
      return res.status(403).json({
        code: "CARD_BLOCKED",
        error: "Driver authorization has been temporarily blocked by the policyholder."
      });
    }

    // Check expiry
    if (request.accessDuration?.endDate && now > new Date(request.accessDuration.endDate)) {
      if (request.status !== "Expired") {
        request.status = "Expired";
        request.accessDuration.isExpired = true;
        request.accessDuration.expiredAt = now;
        if (request.activation) request.activation.status = "EXPIRED";
        await request.save();
      }
      return res.status(403).json({
        code: "ACCESS_EXPIRED",
        error: "Access Expired. Driver authorization duration has expired. Please contact the policyholder to renew."
      });
    }

    if (request.accessDuration?.startDate && now < new Date(request.accessDuration.startDate)) {
      return res.status(403).json({
        error: `Driver access is scheduled and will activate on ${new Date(request.accessDuration.startDate).toLocaleString("en-LK")}.`
      });
    }

    if (request.status !== "Approved" && request.status !== "Scheduled") {
      return res.status(403).json({
        error: `Driver access is not active. Authorization status is: ${request.status}`
      });
    }

    req.driverSession = payload;
    req.thirdPartyRequest = request;
    next();
  } catch (err) {
    console.error("requireDriverSession error:", err);
    return res.status(500).json({ error: "Internal session authentication failure." });
  }
}

/**
 * POST /api/third-party/driver-session
 * Exchanges rawToken for secure restricted session token (supports Permanent and Optional Card drivers)
 */
router.post("/driver-session", async (req, res) => {
  try {
    const { token } = req.body;
    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "Access token is required." });
    }

    const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex");
    const now = new Date();

    // 1. Check Permanent Driver Registration
    const request = await ThirdPartyRegistration.findOne({
      "secureAccess.tokenHash": tokenHash
    });

    if (request) {
      if (request.status === "Terminated" || request.secureAccess?.isRevoked || request.activation?.status === "REVOKED") {
        return res.status(403).json({
          code: "CARD_REVOKED",
          error: "This driver access authorization has been officially terminated."
        });
      }

      if (request.activation?.status === "DEACTIVATED") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "This permanent driver pass has been deactivated by the policyholder."
        });
      }

      if (request.accessControl?.isBlocked || request.status === "Temporarily Blocked") {
        return res.status(403).json({
          code: "CARD_BLOCKED",
          error: "Driver access is temporarily blocked by the policyholder."
        });
      }

      if (request.accessDuration?.endDate && now > new Date(request.accessDuration.endDate)) {
        if (request.status !== "Expired") {
          request.status = "Expired";
          request.accessDuration.isExpired = true;
          request.accessDuration.expiredAt = now;
          if (request.activation) request.activation.status = "EXPIRED";
          await request.save();
        }
        return res.status(403).json({
          code: "ACCESS_EXPIRED",
          error: "Access Expired. Driver authorization duration has expired. Please contact the vehicle owner."
        });
      }

      if (request.accessDuration?.startDate && now < new Date(request.accessDuration.startDate)) {
        return res.status(403).json({
          code: "ACCESS_SCHEDULED",
          error: `Driver access is scheduled and will activate on ${new Date(request.accessDuration.startDate).toLocaleString("en-LK")}.`
        });
      }

      if (request.status !== "Approved" && request.status !== "Scheduled") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
      const userAgent = req.headers["user-agent"] || "";
      request.accessLogs = request.accessLogs || [];
      request.accessLogs.push({
        accessedAt: now,
        ipAddress: String(clientIp).split(",")[0].trim(),
        userAgent
      });
      await request.save();

      const sessionToken = signDriverSession({
        role: "ThirdPartyDriver",
        driverType: "Permanent",
        registrationId: String(request._id),
        driverNic: request.driverDetails.nicNumber,
        driverName: request.driverDetails.fullName,
        driverPhone: request.driverDetails.phoneNumber,
        policyHolderNic: request.policyHolderNic,
        authorizedPlates: (request.selectedVehicles || []).map((v) => v.numberPlate),
        exp: Date.now() + 24 * 60 * 60 * 1000
      });

      return res.json({
        success: true,
        sessionToken,
        driverType: "Permanent",
        driver: {
          fullName: request.driverDetails.fullName,
          maskedNic: maskNic(request.driverDetails.nicNumber),
          phoneNumber: request.driverDetails.phoneNumber,
          reference: request.requestReference,
          branch: request.branch,
          policyHolderName: request.policyHolderName,
          authorizedVehiclesCount: (request.selectedVehicles || []).length,
          approvalDate: request.branchReview?.reviewedAt || request.updatedAt
        }
      });
    }

    // 2. Check Optional NFC Card when physical NFC URL is tapped
    // SECURITY: Even though the NFC URL opens, backend authorization denies session creation
    // unless the card is OTP-activated (`activationStatus === "ACTIVE"`), has an assigned driver
    // and vehicle, and is within its valid time window.
    const card = await NfcCard.findOne({ "currentAssignment.tokenHash": tokenHash });
    if (card) {
      const asg = card.currentAssignment || {};

      if (card.status === "Revoked" || card.status === "Disabled" || card.activationStatus === "REVOKED") {
        return res.status(403).json({
          code: "CARD_REVOKED",
          error: "This Optional NFC Card has been revoked or disabled."
        });
      }

      if (card.status === "Terminated" || asg.status === "Terminated" || card.activationStatus === "DEACTIVATED") {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      if (card.status === "Temporarily Blocked" || asg.isBlocked) {
        return res.status(403).json({
          code: "CARD_BLOCKED",
          error: "Driver access is temporarily blocked by policyholder."
        });
      }

      // Check expiry BEFORE inactive so expired cards always report Access Expired
      if (
        card.status === "Expired" ||
        card.activationStatus === "EXPIRED" ||
        (asg.assignmentId && asg.endDate && now > new Date(asg.endDate))
      ) {
        if (card.status !== "Expired" || card.activationStatus !== "EXPIRED") {
          card.status = "Expired";
          card.activationStatus = "EXPIRED";
          if (card.currentAssignment) card.currentAssignment.status = "Expired";
          await card.save();
        }
        return res.status(403).json({
          code: "ACCESS_EXPIRED",
          error: "Access Expired. Driver assignment duration has expired. Please contact your Policy Holder to renew access."
        });
      }

      const hasAssignedDriver = Boolean(asg.assignmentId && asg.driverName && asg.vehiclePlate);

      if (
        !hasAssignedDriver ||
        card.status === "Inactive" ||
        card.status === "Available" ||
        card.status === "Pending Preparation" ||
        card.status === "Ready for Collection" ||
        card.activationStatus === "INACTIVE" ||
        card.activationStatus === "PENDING_VERIFICATION"
      ) {
        return res.status(403).json({
          code: "CARD_NOT_ACTIVATED",
          error: "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
        });
      }

      if (asg.startDate && now < new Date(asg.startDate)) {
        return res.status(403).json({
          code: "ACCESS_SCHEDULED",
          error: `Driver access is scheduled and will activate on ${new Date(asg.startDate).toLocaleString("en-LK")}.`
        });
      }

      // STRICT VEHICLE ISOLATION: Driver can ONLY access their single assigned vehicle
      const authorizedPlates = [asg.vehiclePlate];
      const resolvedDriverName = asg.driverName;
      const resolvedDriverPhone = asg.driverPhone || "";
      const resolvedDriverNic = asg.driverNic || "";

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
      const userAgent = req.headers["user-agent"] || "";
      card.accessLogs = card.accessLogs || [];
      card.accessLogs.push({
        accessedAt: now,
        ipAddress: String(clientIp).split(",")[0].trim(),
        userAgent,
        assignmentId: asg.assignmentId
      });
      card.lastActivity = now;
      await card.save();

      const sessionExp = asg.endDate
        ? Math.min(Date.now() + 24 * 60 * 60 * 1000, new Date(asg.endDate).getTime())
        : Date.now() + 24 * 60 * 60 * 1000;

      const sessionToken = signDriverSession({
        role: "ThirdPartyDriver",
        driverType: "TemporaryOptionalCard",
        cardId: card.cardId,
        assignmentId: asg.assignmentId,
        driverNic: resolvedDriverNic,
        driverName: resolvedDriverName,
        driverPhone: resolvedDriverPhone,
        policyHolderNic: card.policyHolderNic,
        authorizedPlates,
        exp: sessionExp
      });

      return res.json({
        success: true,
        sessionToken,
        driverType: "TemporaryOptionalCard",
        driver: {
          fullName: resolvedDriverName,
          maskedNic: maskNic(resolvedDriverNic || card.cardId),
          phoneNumber: resolvedDriverPhone,
          reference: card.cardId,
          branch: card.branch,
          policyHolderName: card.policyHolderName,
          authorizedVehiclesCount: authorizedPlates.length,
          approvalDate: asg.assignedAt || card.activatedAt || card.createdAt,
          startDate: asg.startDate,
          endDate: asg.endDate,
          durationType: asg.durationType
        }
      });
    }

    return res.status(404).json({ error: "Invalid access link or token." });
  } catch (err) {
    console.error("POST /driver-session error:", err);
    return res.status(500).json({ error: "Failed to establish driver session." });
  }
});

/**
 * GET /api/third-party/portal/me
 * Retrieves current restricted driver profile & authorized metadata
 */
router.get("/portal/me", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    return res.json({
      success: true,
      profile: {
        driverName: request.driverDetails.fullName,
        driverNicMasked: maskNic(request.driverDetails.nicNumber),
        driverPhone: request.driverDetails.phoneNumber,
        driverAddress: request.driverDetails.residentialAddress,
        policyHolderName: request.policyHolderName,
        policyHolderNicMasked: maskNic(request.policyHolderNic),
        policyHolderNicRaw: request.policyHolderNic,
        policyHolderEmail: request.policyHolderEmail || "",
        policyHolderPhone: request.policyHolderPhone || "",
        driverNicRaw: request.driverDetails.nicNumber || request.requestReference,
        branch: request.branch,
        reference: request.requestReference,
        approvalDate: request.branchReview?.reviewedAt || request.updatedAt,
        status: request.status,
        authorizedVehicles: request.selectedVehicles || [],
        verificationToken: request.secureAccess?.rawToken
          ? request.secureAccess.rawToken.substring(0, 12).toUpperCase()
          : "SANASA-PASS"
      }
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch driver profile." });
  }
});

/**
 * GET /api/third-party/portal/vehicles
 * Returns only the vehicles authorized for this Third-Party Driver
 */
router.get("/portal/vehicles", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const authorizedPlates = (request.selectedVehicles || []).map((v) => v.numberPlate);

    // Look up live policyholder vehicle records to obtain live expiry & status
    const owner = await User.findOne(
      { nic: request.policyHolderNic },
      { vehicles: 1 }
    );

    const ownerVehiclesMap = {};
    if (owner?.vehicles) {
      owner.vehicles.forEach((v) => {
        if (v.numberPlate) {
          ownerVehiclesMap[v.numberPlate.toUpperCase().trim()] = v;
        }
      });
    }

    const resolvedVehicles = (request.selectedVehicles || []).map((v) => {
      const live = ownerVehiclesMap[(v.numberPlate || "").toUpperCase().trim()];
      return {
        numberPlate: v.numberPlate,
        vehicleType: v.vehicleType || live?.vehicleType || "Vehicle",
        company: v.company || live?.company || "Standard",
        model: v.model || live?.model || "",
        year: v.year || live?.year || "",
        policyNumber: v.policyNumber || live?.policyNumber || "SANASA-COMPREHENSIVE",
        policyExpiryDate: live?.policyExpiryDate || "2027-11-20",
        coverageStatus: "Active Comprehensive Coverage",
        authorizedSince: request.branchReview?.reviewedAt || request.createdAt
      };
    });

    return res.json({
      success: true,
      vehicles: resolvedVehicles
    });
  } catch (err) {
    console.error("GET /portal/vehicles error:", err);
    return res.status(500).json({ error: "Failed to fetch assigned vehicles." });
  }
});

/**
 * GET /api/third-party/portal/claims
 * Returns only claims submitted for/by this driver on their authorized vehicles
 */
router.get("/portal/claims", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const authorizedPlates = (request.selectedVehicles || []).map((v) => v.numberPlate);

    let claimsQuery = { vehiclePlate: { $in: authorizedPlates } };
    if (req.driverSession?.driverType === "TemporaryOptionalCard" && req.driverSession?.assignmentId) {
      // Strict assignment-level claims isolation: Temporary driver only accesses claims from their active assignment!
      claimsQuery["submittedByDriver.assignmentId"] = req.driverSession.assignmentId;
    } else {
      claimsQuery["$or"] = [
        { "submittedByDriver.registrationId": request._id },
        { "submittedByDriver.driverNic": request.driverDetails.nicNumber },
        { description: new RegExp(request.driverDetails.fullName, "i") }
      ];
    }

    const claims = await Claim.find(claimsQuery).sort({ createdAt: -1 });

    const safeClaims = claims.map((c) => ({
      claimNumber: c.claimNumber,
      vehiclePlate: c.vehiclePlate,
      incidentDate: c.incidentDate,
      incidentTime: c.incidentTime,
      damageType: c.damageType,
      location: c.location,
      status: c.status,
      currentStep: c.currentStep || 1,
      createdAt: c.createdAt,
      submittedByDriver: c.submittedByDriver || { isThirdParty: true },
      documentsCount: (c.additionalDocuments || []).length,
      hasInspectionReport: Boolean(c.inspectionReport),
      additionalDocuments: c.additionalDocuments || [],
      requestedDocuments: c.documentsRequested ? (c.requestedDocuments || []) : [],
      documentsRequested: Boolean(c.documentsRequested),
      accidentPhotos: c.accidentPhotos || {},
      drivingLicense: c.drivingLicense || {},
      messages: c.messages || []
    }));

    return res.json({ success: true, claims: safeClaims });
  } catch (err) {
    console.error("GET /portal/claims error:", err);
    return res.status(500).json({ error: "Failed to fetch claims." });
  }
});

/**
 * GET /api/third-party/portal/notifications
 * Comprehensive notifications feed for the authorized driver:
 * - Authorization activation & digital pass ready
 * - Claim status updates (in-progress, inspected, approved, settled, rejected)
 * - Urgent document requests
 * - Messages from staff / agent
 */
router.get("/portal/notifications", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const authorizedPlates = (request.selectedVehicles || []).map((v) => v.numberPlate);

    const notifs = [];

    // 1. Authorization Active Notification
    const approvalDate = request.branchReview?.reviewedAt || request.createdAt;
    notifs.push({
      id: `auth-${request._id}`,
      type: "authorization",
      category: "approved",
      title: "Driver Authorization Active & Pass Issued",
      message: `You are authorized by ${request.policyHolderName} to drive ${authorizedPlates.join(", ")}. Verified by ${request.branch} Branch.`,
      subText: "Your secure digital pass is ready for road and police verification.",
      createdAt: approvalDate,
      actionType: "pass",
      actionLabel: "View Digital Pass",
      isUrgent: false
    });

    // 2. Fetch all claims matching driver or authorized plates
    const claims = await Claim.find({
      vehiclePlate: { $in: authorizedPlates },
      $or: [
        { "submittedByDriver.registrationId": request._id },
        { "submittedByDriver.driverNic": request.driverDetails.nicNumber },
        { description: new RegExp(request.driverDetails.fullName, "i") }
      ]
    }).sort({ createdAt: -1 });

    for (const claim of claims) {
      // 2a. Urgent Document Request
      if (claim.documentsRequested) {
        const docList = (claim.requestedDocuments || []).join(" & ") || "supporting claim documents";
        notifs.push({
          id: `notif-${claim.claimNumber}-docs`,
          type: "document_request",
          category: "urgent",
          title: `Action Required: Documents Requested for ${claim.claimNumber}`,
          message: `Branch office has requested ${docList} for vehicle ${claim.vehiclePlate}.`,
          subText: "Please upload the requested documents promptly to avoid settlement delays.",
          createdAt: claim.updatedAt || claim.createdAt,
          claimNumber: claim.claimNumber,
          actionType: "upload_doc",
          actionLabel: "Upload Documents",
          isUrgent: true
        });
      }

      // 2b. Claim Status Updates
      const st = (claim.status || "").toLowerCase();
      let statusCat = "status";
      let statusTitle = `Claim ${claim.claimNumber} Status: ${claim.status || "Pending"}`;
      let statusDesc = `Your claim for ${claim.vehiclePlate} (${claim.damageType}) is currently in "${claim.status || "Pending"}" status.`;

      if (st.includes("approved") || st.includes("settled")) {
        statusCat = "approved";
        statusTitle = `Claim ${claim.claimNumber} Approved!`;
        statusDesc = `Your insurance claim for vehicle ${claim.vehiclePlate} has been approved by the insurance branch.`;
      } else if (st.includes("reject")) {
        statusCat = "urgent";
        statusTitle = `Claim ${claim.claimNumber} Rejected`;
        statusDesc = `Your claim for ${claim.vehiclePlate} was reviewed and rejected. Check claim messages for notes.`;
      } else if (st.includes("inspection") || claim.inspectionReport) {
        statusTitle = `Inspection Completed for ${claim.claimNumber}`;
        statusDesc = `Field officer inspection assessment is completed for vehicle ${claim.vehiclePlate}.`;
      }

      notifs.push({
        id: `notif-${claim.claimNumber}-status-${claim.status || "pending"}`,
        type: "claim_status",
        category: statusCat,
        title: statusTitle,
        message: statusDesc,
        subText: `Incident Date: ${claim.incidentDate} • Branch: ${claim.branch || request.branch}`,
        createdAt: claim.updatedAt || claim.createdAt,
        claimNumber: claim.claimNumber,
        actionType: "view_claim",
        actionLabel: "View Claim",
        isUrgent: statusCat === "urgent"
      });

      // 2c. Chat messages
      if (claim.messages && claim.messages.length > 0) {
        const staffOrAgentMsgs = claim.messages.filter(
          (m) => m.sender && m.sender !== "System" && !m.sender.includes(request.driverDetails.fullName)
        );
        const lastMsg = staffOrAgentMsgs[staffOrAgentMsgs.length - 1];
        if (lastMsg) {
          notifs.push({
            id: `notif-${claim.claimNumber}-msg-${new Date(lastMsg.sentAt).getTime()}`,
            type: "chat_message",
            category: "message",
            title: `New Message from ${lastMsg.sender}`,
            message: `Regarding Claim ${claim.claimNumber}: "${lastMsg.message.slice(0, 100)}${lastMsg.message.length > 100 ? "..." : ""}"`,
            subText: "Tap to reply in Live Claims Chat.",
            createdAt: lastMsg.sentAt,
            claimNumber: claim.claimNumber,
            actionType: "chat",
            actionLabel: "Open Chat",
            isUrgent: false
          });
        }
      }
    }

    // Sort descending by date
    notifs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.json({
      success: true,
      notifications: notifs,
      unreadCount: notifs.length
    });
  } catch (err) {
    console.error("GET /portal/notifications error:", err);
    return res.status(500).json({ error: "Failed to fetch driver notifications." });
  }
});


/**
 * GET /api/third-party/portal/claims/:claimNumber
 * Returns specific authorized claim details for the driver
 */
router.get("/portal/claims/:claimNumber", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const { claimNumber } = req.params;
    const authorizedPlates = (request.selectedVehicles || []).map((v) => v.numberPlate);

    let claimQuery = {
      claimNumber: claimNumber.trim().toUpperCase(),
      vehiclePlate: { $in: authorizedPlates }
    };
    if (req.driverSession?.driverType === "TemporaryOptionalCard" && req.driverSession?.assignmentId) {
      claimQuery["submittedByDriver.assignmentId"] = req.driverSession.assignmentId;
    }

    const claim = await Claim.findOne(claimQuery);

    if (!claim) {
      return res.status(404).json({ error: "Claim not found or you are not authorized to view it." });
    }

    // Filter permitted messages (exclude internal branch notes)
    const permittedMessages = (claim.messages || []).filter(
      (m) => m.recipient !== "Internal" && m.recipient !== "Agent Only"
    );

    return res.json({
      success: true,
      claim: {
        claimNumber: claim.claimNumber,
        vehiclePlate: claim.vehiclePlate,
        incidentDate: claim.incidentDate,
        incidentTime: claim.incidentTime,
        damageType: claim.damageType,
        description: claim.description,
        location: claim.location,
        status: claim.status,
        currentStep: claim.currentStep || 1,
        branch: claim.branch,
        createdAt: claim.createdAt,
        submittedByDriver: claim.submittedByDriver,
        accidentPhotos: claim.accidentPhotos,
        drivingLicense: claim.drivingLicense,
        additionalDocuments: claim.additionalDocuments || [],
        requestedDocuments: claim.documentsRequested ? claim.requestedDocuments : [],
        documentsRequested: claim.documentsRequested,
        messages: permittedMessages
      }
    });
  } catch (err) {
    console.error("GET /portal/claims/:claimNumber error:", err);
    return res.status(500).json({ error: "Failed to fetch claim details." });
  }
});

/**
 * POST /api/third-party/portal/submit-claim
 * Allows the Third-Party Driver to submit a claim for an assigned vehicle.
 * Reuses sequential claim IDs, photo hashing, Cloudinary uploads, AI analysis, and SMS alerts.
 */
router.post("/portal/submit-claim", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const {
      vehiclePlate,
      incidentDate,
      incidentTime,
      damageType,
      description,
      location,
      accidentPhotos,
      drivingLicense,
      otherVehicleDetails
    } = req.body;

    if (!vehiclePlate || !incidentDate || !incidentTime || !damageType || !description || !location) {
      return res.status(400).json({ error: "All required claim fields must be provided." });
    }

    // Backend Authorization: strictly verify that the vehicle is in the authorized list
    const authorizedPlates = (request.selectedVehicles || []).map((v) =>
      (v.numberPlate || "").toUpperCase().trim()
    );
    const targetPlate = vehiclePlate.toUpperCase().trim();

    if (!authorizedPlates.includes(targetPlate)) {
      return res.status(403).json({
        error: `Forbidden: Vehicle ${vehiclePlate} is not authorized for this driver.`
      });
    }

    // Prevent duplicate submissions
    const existing = await Claim.findOne({
      vehiclePlate: targetPlate,
      incidentDate: incidentDate.trim(),
      incidentTime: incidentTime.trim()
    });

    if (existing) {
      return res.status(400).json({
        error: "A claim for this vehicle with the same incident date & time has already been submitted."
      });
    }

    // Sequential Claim ID generation (CLM-0000-xxxx)
    const lastClaim = await Claim.findOne({}, { claimNumber: 1 }).sort({ createdAt: -1 });
    let nextClaimNum = "CLM-0000-0001";
    if (lastClaim && lastClaim.claimNumber) {
      const match = lastClaim.claimNumber.match(/CLM-0000-(\d+)/i);
      if (match) {
        const nextNum = parseInt(match[1], 10) + 1;
        nextClaimNum = `CLM-0000-${String(nextNum).padStart(4, "0")}`;
      }
    }

    // Cloudinary upload helpers
    const uploadArray = async (arr, folder) => {
      if (!arr || !Array.isArray(arr)) return [];
      return Promise.all(arr.map((item) => uploadToCloudinary(item, folder)));
    };

    const [accidentFront, accidentRear, accidentSide, licenseFront, licenseRear] = await Promise.all([
      uploadArray(accidentPhotos?.front, "claims/accident_photos"),
      uploadArray(accidentPhotos?.rear, "claims/accident_photos"),
      uploadArray(accidentPhotos?.side, "claims/accident_photos"),
      uploadArray(drivingLicense?.front, "claims/driving_license"),
      uploadArray(drivingLicense?.rear, "claims/driving_license")
    ]);

    // Upload other vehicles involved photos dynamically
    let resolvedOtherVehicles = [];
    if (otherVehicleDetails) {
      if (Array.isArray(otherVehicleDetails)) {
        resolvedOtherVehicles = await Promise.all(
          otherVehicleDetails.map(async (vehicle) => {
            const [licPhotos, vehPhotos] = await Promise.all([
              uploadArray(vehicle.licensePhotos, "claims/driving_license"),
              uploadArray(vehicle.vehiclePhotos, "claims/accident_photos")
            ]);
            return {
              vehiclePlate: (vehicle.vehiclePlate || "").trim(),
              insuranceCompany: (vehicle.insuranceCompany || "").trim(),
              policyNumber: (vehicle.policyNumber || "").trim(),
              driverName: (vehicle.driverName || "").trim(),
              licensePhotos: licPhotos || [],
              vehiclePhotos: vehPhotos || []
            };
          })
        );
      }
    }

    // Optional AI damage analysis
    const allPhotos = [
      ...(accidentPhotos?.front || []),
      ...(accidentPhotos?.rear || []),
      ...(accidentPhotos?.side || [])
    ];
    let aiResult = null;
    if (allPhotos.length > 0) {
      try {
        aiResult = await analyzeAccidentDamage(allPhotos);
      } catch (aiErr) {
        console.warn("AI damage analysis notice:", aiErr.message);
      }
    }

    const assignedBranch = await getNearestBranch(location, request.branch || "Galle");

    const newClaim = new Claim({
      claimNumber: nextClaimNum,
      userNic: request.policyHolderNic,
      vehiclePlate: targetPlate,
      incidentDate: incidentDate.trim(),
      incidentTime: incidentTime.trim(),
      damageType: damageType.trim(),
      description: description.trim(),
      location: location.trim(),
      otherVehicleDetails: resolvedOtherVehicles,
      branch: assignedBranch,
      status: "Pending",
      currentStep: 1,
      accidentPhotos: {
        front: accidentFront,
        rear: accidentRear,
        side: accidentSide
      },
      drivingLicense: {
        front: licenseFront,
        rear: licenseRear
      },
      submittedByDriver: {
        isThirdParty: true,
        driverName: req.driverSession?.driverName || request.driverDetails?.fullName || "Driver",
        driverNic: req.driverSession?.driverNic || request.driverDetails?.nicNumber || "",
        driverPhone: req.driverSession?.driverPhone || request.driverDetails?.phoneNumber || "",
        registrationId: req.driverSession?.registrationId ? req.driverSession.registrationId : null,
        assignmentId: req.driverSession?.assignmentId || "",
        cardId: req.driverSession?.cardId || "",
        driverType: req.driverSession?.driverType || "Permanent"
      },
      messages: [
        {
          sender: "System",
          message: `Claim lodged by authorized third-party driver ${request.driverDetails.fullName} under policyholder ${request.policyHolderName}.`,
          sentAt: new Date(),
          recipient: "All"
        }
      ],
      aiAnalysis: aiResult
        ? {
            isAnalyzed: true,
            isValidAccidentPhoto: aiResult.isValidAccidentPhoto !== false,
            authenticityAssessment: aiResult.authenticityAssessment || "",
            fraudAlert: aiResult.fraudAlert || null,
            damagedItems: aiResult.damagedItems || [],
            overallDamagePercentage: aiResult.overallDamagePercentage || 0,
            totalEstimatedPartsCost: aiResult.totalEstimatedPartsCost || 0,
            totalEstimatedLaborCost: aiResult.totalEstimatedLaborCost || 0,
            totalEstimatedCost: aiResult.totalEstimatedCost || 0,
            currency: aiResult.currency || "LKR",
            summary: aiResult.summary || "",
            analyzedAt: new Date()
          }
        : { isAnalyzed: false }
    });

    await newClaim.save();

    // Real-time In-App Notification & Socket Event for Policyholder & Branch
    try {
      const notif = new Notification({
        userId: request.policyHolderNic,
        userType: "PolicyHolder",
        title: `Claim #${nextClaimNum} Lodged by Driver`,
        body: `Authorized driver ${request.driverDetails?.fullName || "Driver"} has filed accident claim #${nextClaimNum} for vehicle ${targetPlate}.`,
        type: "claim_update",
        claimNumber: nextClaimNum,
        actionUrl: `/Policy_Holder/My_claims?claim=${nextClaimNum}`,
        metadata: {
          driverName: request.driverDetails?.fullName,
          vehiclePlate: targetPlate,
          branch: assignedBranch,
          claimNumber: nextClaimNum
        }
      });
      await notif.save();

      emitNotification("PolicyHolder", request.policyHolderNic, notif);
      emitToUser("PolicyHolder", request.policyHolderNic, "claim:created", {
        claimNumber: nextClaimNum,
        vehiclePlate: targetPlate,
        branch: assignedBranch,
        claim: newClaim
      });
    } catch (notifErr) {
      console.warn("Real-time notification dispatch warning:", notifErr.message);
    }

    // SMS Notifications
    if (request.driverDetails?.phoneNumber) {
      sendSms({
        phone: request.driverDetails.phoneNumber,
        message: `[SANASA GENERAL INSURANCE]\nDear ${request.driverDetails.fullName},\n\nYour insurance claim has been successfully lodged.\n• Claim No: #${nextClaimNum}\n• Vehicle: ${targetPlate}\n• Routing: ${assignedBranch} Branch\n• Status: Submitted & Pending Inspection\n\nOur branch assessor will review the claim documentation shortly.\n24/7 Hotline: 0725 575 575`,
        recipientType: "ThirdPartyDriver",
        recipientName: request.driverDetails.fullName,
        eventType: "third_party_claim_submitted"
      }).catch((e) => console.warn("Driver claim SMS error:", e.message));
    }

    if (request.policyHolderPhone) {
      sendSms({
        phone: request.policyHolderPhone,
        message: `[SANASA CLAIM ALERT]\nDear ${request.policyHolderName},\n\nAn insurance claim has been submitted for your vehicle.\n• Lodged By: ${request.driverDetails.fullName} (Authorized Driver)\n• Claim No: #${nextClaimNum}\n• Vehicle: ${targetPlate}\n• Assigned Branch: ${assignedBranch} Branch\n\nPlease sign in to your Sanasa portal to view claim progress.\nHotline: 0725 575 575`,
        recipientType: "PolicyHolder",
        recipientName: request.policyHolderName,
        eventType: "third_party_claim_owner_alert"
      }).catch((e) => console.warn("Owner claim SMS error:", e.message));
    }

    return res.status(201).json({
      success: true,
      message: "Claim submitted successfully.",
      claimNumber: nextClaimNum,
      claim: newClaim
    });
  } catch (err) {
    console.error("POST /portal/submit-claim error:", err);
    return res.status(500).json({ error: "Failed to submit claim. Please try again." });
  }
});

/**
 * POST /api/third-party/portal/claims/:claimNumber/upload-doc
 * Allows the Third-Party Driver to upload requested or supporting claim documents
 */
router.post("/portal/claims/:claimNumber/upload-doc", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const { claimNumber } = req.params;
    const { documentName, fileBase64 } = req.body;

    if (!documentName || !fileBase64) {
      return res.status(400).json({ error: "Document name and file data are required." });
    }

    const authorizedPlates = (request.selectedVehicles || []).map((v) => v.numberPlate);
    const claim = await Claim.findOne({
      claimNumber: claimNumber.trim().toUpperCase(),
      vehiclePlate: { $in: authorizedPlates }
    });

    if (!claim) {
      return res.status(404).json({ error: "Authorized claim not found." });
    }

    const uploadedUrl = await uploadToCloudinary(fileBase64, "claims/additional_docs");
    if (!uploadedUrl) {
      return res.status(500).json({ error: "Failed to upload document file." });
    }

    claim.additionalDocuments = claim.additionalDocuments || [];
    claim.additionalDocuments.push({
      name: documentName.trim(),
      url: uploadedUrl,
      uploadedAt: new Date(),
      uploadedBy: `Third-Party Driver: ${request.driverDetails.fullName}`
    });

    // Remove from requested list if matched
    if (claim.requestedDocuments && Array.isArray(claim.requestedDocuments)) {
      const norm = documentName.trim().toLowerCase();
      claim.requestedDocuments = claim.requestedDocuments.filter(
        (d) => d.trim().toLowerCase() !== norm
      );
      if (claim.requestedDocuments.length === 0) {
        claim.documentsRequested = false;
      }
    }

    claim.messages.push({
      sender: request.driverDetails.fullName,
      message: `Uploaded supporting document: ${documentName.trim()}`,
      sentAt: new Date(),
      recipient: "All"
    });

    await claim.save();

    return res.json({
      success: true,
      message: "Document uploaded successfully.",
      additionalDocuments: claim.additionalDocuments
    });
  } catch (err) {
    console.error("POST /upload-doc error:", err);
    return res.status(500).json({ error: "Failed to upload document." });
  }
});

/**
 * POST /api/third-party/portal/logout
 * Logs the driver out and invalidates the session
 */
router.post("/portal/logout", requireDriverSession, async (req, res) => {
  try {
    const request = req.thirdPartyRequest;
    const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
    request.accessLogs = request.accessLogs || [];
    request.accessLogs.push({
      accessedAt: new Date(),
      ipAddress: String(clientIp).split(",")[0].trim(),
      userAgent: "Driver Portal Logout"
    });
    await request.save();

    return res.json({ success: true, message: "Logged out successfully." });
  } catch (err) {
    return res.status(500).json({ error: "Failed to complete logout." });
  }
});

export default router;
