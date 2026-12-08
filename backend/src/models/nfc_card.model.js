import mongoose from "mongoose";

/**
 * NFC Card Schema (MongoDB Collection: "nfccards")
 * ---------------------------------------------------------------------------
 * Represents a single physical Optional / Temporary NFC Card issued to a
 * Policy Holder by their assigned SANASA branch.
 *
 * KEY SECURITY LIFECYCLE:
 *   1. Branch creates card -> status: "Pending Preparation", activationStatus: "INACTIVE"
 *   2. Branch encodes & marks ready -> status: "Available", activationStatus: "INACTIVE"
 *      (Physical card still shows "Access Not Activated" if tapped!)
 *   3. Policy Holder registers a driver + verifies SMS & Email OTP ->
 *      status: "Active", activationStatus: "ACTIVE" (Access timer starts now!)
 *   4. Duration ends -> status: "Expired", activationStatus: "EXPIRED"
 *      (Physical card URL/token is preserved so tapping shows "Access Expired"
 *       and the Policy Holder can reuse the card later with a new OTP.)
 */
const nfcCardSchema = new mongoose.Schema(
  {
    cardId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
    },
    cardUid: {
      type: String,
      default: "",
      trim: true
    },
    policyHolderNic: {
      type: String,
      required: true,
      index: true
    },
    policyHolderName: {
      type: String,
      required: true
    },
    policyHolderPhone: {
      type: String,
      default: ""
    },
    branch: {
      type: String,
      required: true,
      index: true
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NfcCardOrder",
      default: null,
      index: true
    },
    // High-level workflow status of the physical card
    status: {
      type: String,
      enum: [
        "Inactive",
        "Pending Preparation",
        "Ready for Collection",
        "Available",
        "Scheduled",
        "Active",
        "Temporarily Blocked",
        "Expired",
        "Revoked",
        "Disabled"
      ],
      default: "Inactive",
      index: true
    },
    // Strict security gate checked on EVERY NFC tap and protected driver API call.
    // Only "ACTIVE" allows access; all other states block protected vehicle/claim routes.
    activationStatus: {
      type: String,
      enum: ["INACTIVE", "PENDING_VERIFICATION", "ACTIVE", "EXPIRED", "DEACTIVATED", "REVOKED"],
      default: "INACTIVE",
      index: true
    },
    // Distinguishes Optional (time-limited) vs Permanent driver cards
    driverType: {
      type: String,
      enum: ["Optional", "Permanent"],
      default: "Optional"
    },
    // Audit timestamps for when the card was OTP-activated or manually deactivated
    activatedAt: { type: Date, default: null },
    activatedBy: { type: String, default: "" },
    deactivatedAt: { type: Date, default: null },
    deactivatedBy: { type: String, default: "" },
    deactivationReason: { type: String, default: "" },
    // Currently active (or most recent) driver assigned to this physical NFC card.
    // NOTE: tokenHash / rawToken / accessUrl are NEVER wiped on expiration or termination
    // so the physical NFC tag does not need to be re-encoded.
    currentAssignment: {
      assignmentId: { type: String, default: "", index: true },
      driverName: { type: String, default: "" },
      driverPhone: { type: String, default: "" },
      driverNic: { type: String, default: "" },
      driverAddress: { type: String, default: "" },
      driverPhoto: { type: String, default: "" },
      vehiclePlate: { type: String, default: "" },
      vehicleType: { type: String, default: "" },
      vehicleModel: { type: String, default: "" },
      startDate: { type: Date, default: null },
      endDate: { type: Date, default: null },
      durationType: {
        type: String,
        enum: ["1 Week", "2 Weeks", "3 Weeks", "4 Weeks", "1 Day", "2 Days", "7 Days", "10 Days", "Custom", ""],
        default: ""
      },
      reason: { type: String, default: "" },
      status: {
        type: String,
        enum: ["None", "Inactive", "Scheduled", "Active", "Temporarily Blocked", "Expired", "Terminated"],
        default: "None"
      },
      isBlocked: { type: Boolean, default: false },
      blockedAt: { type: Date, default: null },
      blockedReason: { type: String, default: "" },
      expiryAlertSent: { type: Boolean, default: false },
      otpVerifiedAt: { type: Date, default: null },
      tokenHash: { type: String, default: "", index: true },
      rawToken: { type: String, default: "" },
      accessUrl: { type: String, default: "" },
      assignedAt: { type: Date, default: null },
      assignedBy: { type: String, default: "" }
    },
    // Complete audit log of every activation, deactivation, expiration, or revocation event
    activationHistory: [
      {
        action: { type: String, required: true }, // "ACTIVATED", "DEACTIVATED", "EXPIRED", "REVOKED", "BLOCKED", "UNBLOCKED"
        assignmentId: { type: String, default: "" },
        driverName: { type: String, default: "" },
        vehiclePlate: { type: String, default: "" },
        performedBy: { type: String, default: "" },
        otpVerificationId: { type: mongoose.Schema.Types.ObjectId, ref: "OtpVerification", default: null },
        timestamp: { type: Date, default: Date.now },
        note: { type: String, default: "" }
      }
    ],
    assignmentHistory: [
      {
        assignmentId: { type: String, required: true },
        driverName: { type: String, required: true },
        driverPhone: { type: String, default: "" },
        driverNic: { type: String, default: "" },
        driverAddress: { type: String, default: "" },
        driverPhoto: { type: String, default: "" },
        vehiclePlate: { type: String, required: true },
        vehicleType: { type: String, default: "" },
        vehicleModel: { type: String, default: "" },
        startDate: { type: Date, required: true },
        endDate: { type: Date, required: true },
        durationType: { type: String, default: "" },
        reason: { type: String, default: "" },
        status: { type: String, default: "Expired" },
        assignedAt: { type: Date, default: Date.now },
        endedAt: { type: Date, default: Date.now },
        endReason: { type: String, default: "Expired" },
        assignedBy: { type: String, default: "" },
        events: [
          {
            eventType: { type: String, required: true }, // "Assigned", "Blocked", "Unblocked", "Terminated", "Expired"
            timestamp: { type: Date, default: Date.now },
            performedBy: { type: String, default: "" },
            note: { type: String, default: "" }
          }
        ]
      }
    ],
    lastActivity: {
      type: Date,
      default: null
    },
    accessLogs: [
      {
        accessedAt: { type: Date, default: Date.now },
        ipAddress: { type: String, default: "" },
        userAgent: { type: String, default: "" },
        assignmentId: { type: String, default: "" }
      }
    ],
    notes: {
      type: String,
      default: ""
    }
  },
  { timestamps: true }
);

nfcCardSchema.index({ policyHolderNic: 1, status: 1 });
nfcCardSchema.index({ "currentAssignment.tokenHash": 1 });
nfcCardSchema.index({ "currentAssignment.assignmentId": 1 });

const NfcCard = mongoose.model("NfcCard", nfcCardSchema);

export default NfcCard;
