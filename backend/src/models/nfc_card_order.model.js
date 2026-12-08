import mongoose from "mongoose";

/**
 * NFC Card Order Schema (MongoDB Collection: "nfccardorders")
 * ---------------------------------------------------------------------------
 * Tracks a Policy Holder's physical NFC card purchase order from initial
 * placement through all 6 branch fulfillment stages:
 *   1. ORDER_PLACED                   ("Request Submitted")
 *   2. ORDER_RECEIVED_BY_BRANCH       ("Approved")
 *   3. PROCESSING                     ("Processing")
 *   4. NFC_CARD_PREPARATION           ("NFC Card Preparation")
 *   5. COMPLETED_READY_FOR_COLLECTION ("Ready for Collection") -> triggers Policy Holder SMS
 *   6. COLLECTED                      ("Collected")            -> cards still remain INACTIVE
 */
const nfcCardOrderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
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
    policyHolderEmail: {
      type: String,
      default: ""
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
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: 50,
      default: 1
    },
    unitPrice: {
      type: Number,
      required: true,
      default: 500
    },
    totalAmount: {
      type: Number,
      required: true,
      default: 500
    },
    currency: {
      type: String,
      required: true,
      default: "LKR"
    },
    reason: {
      type: String,
      default: "Temporary driver access"
    },
    // Human-readable order status displayed in dashboards
    status: {
      type: String,
      enum: [
        "Request Submitted",
        "Approved",
        "Processing",
        "NFC Card Preparation",
        "Ready for Collection",
        "Collected",
        "Rejected",
        "Pending Payment",
        "Paid",
        "Fulfilled",
        "Cancelled"
      ],
      default: "Request Submitted",
      index: true
    },
    // Standardized machine-readable stage code for the 6-stage tracking lifecycle
    stageCode: {
      type: String,
      enum: [
        "ORDER_PLACED",
        "ORDER_RECEIVED_BY_BRANCH",
        "PROCESSING",
        "NFC_CARD_PREPARATION",
        "COMPLETED_READY_FOR_COLLECTION",
        "COLLECTED",
        "REJECTED",
        "PENDING_PAYMENT"
      ],
      default: "ORDER_PLACED",
      index: true
    },
    // Dynamic MongoDB _id of the assigned Branch (OfficeStaff) handling this order
    branchId: {
      type: String,
      default: ""
    },
    rejectionReason: {
      type: String,
      default: ""
    },
    // Full chronological tracking history (previous -> new status, staff member, branch, timestamp)
    statusHistory: [
      {
        previousStatus: { type: String, default: "" },
        status: { type: String, required: true },
        stageCode: { type: String, default: "" },
        timestamp: { type: Date, default: Date.now },
        updatedBy: { type: String, default: "System" },
        branchId: { type: String, default: "" },
        note: { type: String, default: "" }
      }
    ],
    branchReview: {
      reviewedByStaffId: { type: String, default: "" },
      reviewedByStaffName: { type: String, default: "" },
      reviewedAt: { type: Date, default: null },
      notes: { type: String, default: "" }
    },
    collectionInfo: {
      collectedAt: { type: Date, default: null },
      collectedBy: { type: String, default: "" },
      confirmedByStaffId: { type: String, default: "" },
      confirmedByStaffName: { type: String, default: "" },
      notes: { type: String, default: "" }
    },
    // Tracks the automatic "Card Ready for Collection" SMS so we NEVER send duplicates
    // and allow authorized branch staff to safely retry ONLY if delivery failed.
    readySmsNotification: {
      status: {
        type: String,
        enum: ["not_sent", "sent", "delivered", "failed"],
        default: "not_sent"
      },
      sentAt: { type: Date, default: null },
      lastAttemptAt: { type: Date, default: null },
      attempts: { type: Number, default: 0 },
      recipientPhone: { type: String, default: "" },
      branchName: { type: String, default: "" },
      branchPhone: { type: String, default: "" },
      message: { type: String, default: "" },
      errorMessage: { type: String, default: "" },
      smsLogId: { type: String, default: "" },
      idempotencyKey: { type: String, default: "" }
    },
    smsNotifications: [
      {
        eventType: { type: String, required: true },
        recipientPhone: { type: String, default: "" },
        message: { type: String, default: "" },
        status: { type: String, enum: ["sent", "delivered", "failed"], default: "sent" },
        sentAt: { type: Date, default: Date.now },
        triggeredBy: { type: String, default: "System" },
        errorMessage: { type: String, default: "" },
        idempotencyKey: { type: String, default: "" }
      }
    ],
    payment: {
      status: {
        type: String,
        enum: ["Pending Payment", "Paid", "Failed", "Cancelled"],
        default: "Pending Payment",
        index: true
      },
      stripeSessionId: {
        type: String,
        default: "",
        index: true
      },
      stripePaymentIntentId: {
        type: String,
        default: ""
      },
      paidAt: {
        type: Date,
        default: null
      },
      amountPaid: {
        type: Number,
        default: 0
      },
      currency: {
        type: String,
        default: "LKR"
      }
    },
    issuedCards: [
      {
        cardId: { type: String, required: true },
        cardUrl: { type: String, default: "" },
        rawToken: { type: String, default: "" },
        tokenHash: { type: String, default: "" },
        isPrepared: { type: Boolean, default: false },
        preparedAt: { type: Date, default: null },
        status: { type: String, default: "Pending Preparation" },
        issuedAt: { type: Date, default: Date.now }
      }
    ],
    notes: {
      type: String,
      default: ""
    }
  },
  { timestamps: true }
);

nfcCardOrderSchema.index({ policyHolderNic: 1, createdAt: -1 });

const NfcCardOrder = mongoose.model("NfcCardOrder", nfcCardOrderSchema);

export default NfcCardOrder;
