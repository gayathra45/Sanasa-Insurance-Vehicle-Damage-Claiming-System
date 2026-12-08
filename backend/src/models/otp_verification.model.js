import mongoose from "mongoose";

const otpVerificationSchema = new mongoose.Schema(
  {
    policyHolderNic: {
      type: String,
      required: true,
      index: true
    },
    phoneNumber: {
      type: String,
      default: ""
    },
    email: {
      type: String,
      default: ""
    },
    purpose: {
      type: String,
      required: true,
      default: "NFC_CARD_ASSIGNMENT"
    },
    driverType: {
      type: String,
      enum: ["Optional", "Permanent"],
      default: "Optional"
    },
    cardId: {
      type: String,
      default: ""
    },
    registrationId: {
      type: String,
      default: ""
    },
    otpHash: {
      type: String,
      required: true
    },
    attempts: {
      type: Number,
      default: 0
    },
    maxAttempts: {
      type: Number,
      default: 5
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 10 * 60 * 1000)
    },
    isVerified: {
      type: Boolean,
      default: false
    },
    verifiedAt: {
      type: Date,
      default: null
    },
    isUsed: {
      type: Boolean,
      default: false
    },
    usedAt: {
      type: Date,
      default: null
    },
    isInvalidated: {
      type: Boolean,
      default: false
    },
    invalidatedAt: {
      type: Date,
      default: null
    },
    channels: {
      smsDelivered: { type: Boolean, default: false },
      emailDelivered: { type: Boolean, default: false },
      smsError: { type: String, default: "" },
      emailError: { type: String, default: "" }
    },
    createdAt: {
      type: Date,
      default: Date.now,
      expires: 2592000 // Retain verification audit trail for 30 days; validity enforced by expiresAt (10 min)
    }
  },
  { timestamps: true }
);

otpVerificationSchema.index({ policyHolderNic: 1, purpose: 1, cardId: 1, registrationId: 1 });

const OtpVerification = mongoose.model("OtpVerification", otpVerificationSchema);

export default OtpVerification;
