import express from "express";
import crypto from "crypto";
import User from "../models/user.model.js";
import Claim from "../models/claim.model.js";
import Agent from "../models/agent.model.js";
import InspectionReport from "../models/inspection_report.model.js";
import ProfileUpdateRequest from "../models/profile_update_request.model.js";
import { uploadToCloudinary } from "../utils/upload.js";
import { logAgentActivity } from "../utils/activity.js";
import { sendAgentActivityEmail, sendEmail } from "../utils/email.js";
import { compareGarageEstimateWithPhotosAndAI } from "../utils/aiAnalyzer.js";
import {
  notifyDocumentsVerified,
  notifyAgentDocumentsUploaded,
  notifyPolicyholderLogin,
  notifyPolicyholderProfileUpdated,
  notifyPolicyholderDocumentUploaded
} from "../services/smsNotificationService.js";

const router = express.Router();

function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

// 1. Policy holder login by NIC and Password
router.post("/login", async (req, res) => {
  try {
    const { nic, password } = req.body;
    if (!nic || !password) {
      return res.status(400).json({ error: "NIC and Password are required." });
    }

    const cleanNic = nic.trim().toUpperCase();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(400).json({ error: "Invalid NIC or Password." });
    }

    const hashedInput = hashPassword(password);
    if (user.password !== hashedInput) {
      return res.status(400).json({ error: "Invalid NIC or Password." });
    }

    // Return user details excluding password
    const userObj = user.toObject();
    delete userObj.password;

    // Filter out unapproved vehicles from policy holder session
    if (userObj.vehicles && Array.isArray(userObj.vehicles)) {
      userObj.vehicles = userObj.vehicles.filter(v => !v.status || v.status === "Approved");
    }

    const userAgent = req.headers["user-agent"] || "";
    const isMobile = userAgent.includes("okhttp") || userAgent.includes("Expo") || userAgent.includes("Mobile") || req.body.device === "Mobile App";
    const deviceType = isMobile ? "Mobile App" : "Web Portal";

    try {
      notifyPolicyholderLogin(user, deviceType);
    } catch (smsErr) {
      console.warn("Policyholder login SMS warning:", smsErr.message);
    }

    res.json({ message: "Login successful", user: userObj });
  } catch (err) {
    console.error("Policy holder login API error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 2. Fetch user's claims list
router.get("/user-claims", async (req, res) => {
  try {
    const { nic, includeDocs } = req.query;
    if (!nic) {
      return res.status(400).json({ error: "NIC query parameter is required." });
    }

    const cleanNic = nic.trim();
    const projection = includeDocs === "false"
      ? { accidentPhotos: 0, drivingLicense: 0 }
      : {};

    const claims = await Claim.find({ userNic: cleanNic }, projection).sort({ createdAt: -1 }).lean();

    // Resolve assigned agent names
    const agentEmails = [...new Set(claims.map(c => c.assignedAgent).filter(Boolean))];
    const agents = agentEmails.length > 0
      ? await Agent.find({ email: { $in: agentEmails } }, { email: 1, name: 1 }).lean()
      : [];
    const agentMap = {};
    agents.forEach(a => {
      agentMap[a.email.toLowerCase().trim()] = a.name;
    });

    const claimsWithAgentNames = claims.map(c => ({
      ...c,
      assignedAgentName: c.assignedAgent ? (agentMap[c.assignedAgent.toLowerCase().trim()] || c.assignedAgent) : ""
    }));

    res.json({ claims: claimsWithAgentNames });
  } catch (err) {
    console.error("Fetch user claims API error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 3. Track a single claim by Claim Number
router.get("/track-claim", async (req, res) => {
  try {
    const { claimNumber } = req.query;
    if (!claimNumber) {
      return res.status(400).json({ error: "Claim number query parameter is required." });
    }

    const claim = await Claim.findOne({ claimNumber: claimNumber.trim().toUpperCase() });
    if (!claim) {
      return res.status(404).json({ error: "No claim found with the provided Claim ID." });
    }

    const plainObj = claim.toObject();
    if (claim.assignedAgent) {
      const agent = await Agent.findOne({ email: claim.assignedAgent }, { name: 1 });
      plainObj.assignedAgentName = agent ? agent.name : claim.assignedAgent;
    } else {
      plainObj.assignedAgentName = "";
    }

    res.json({ claim: plainObj });
  } catch (err) {
    console.error("Track claim API error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 4. Direct Upload of Garage Estimate Report
router.post("/upload-garage-estimate/:claimNumber", async (req, res) => {
  try {
    const { claimNumber } = req.params;
    const { fileData, fileName } = req.body;

    if (!fileData) {
      return res.status(400).json({ error: "Document file data is required." });
    }

    const claim = await Claim.findOne({ claimNumber: claimNumber.trim().toUpperCase() });
    if (!claim) {
      return res.status(404).json({ error: "Claim not found." });
    }

    const docName = fileName || "Garage Estimate Report";
    const uploadedUrl = await uploadToCloudinary(fileData, "claims/additional_documents");

    // Add to additional documents
    claim.additionalDocuments.push({
      name: docName,
      url: uploadedUrl,
      uploadedAt: new Date(),
      uploadedBy: "Policy Holder"
    });

    // Remove from requested list
    if (claim.requestedDocuments && Array.isArray(claim.requestedDocuments)) {
      claim.requestedDocuments = claim.requestedDocuments.filter(
        d => !d.toLowerCase().includes("garage")
      );
    }
    if (claim.requestedDocuments.length === 0) {
      claim.documentsRequested = false;
    }

    // Set to Review status
    claim.status = "Review";
    claim.currentStep = 4;

    // Convert accident photos to base64 for AI forensic cross-check
    const allUrls = [
      ...(claim.accidentPhotos?.front || []),
      ...(claim.accidentPhotos?.rear || []),
      ...(claim.accidentPhotos?.side || []),
      ...(claim.additionalDocuments || []).filter(d => d.uploadedBy === "Agent" && d.url).map(d => d.url)
    ];

    let base64Photos = [];
    if (allUrls.length > 0) {
      const photoPromises = allUrls.slice(0, 6).map(async (url) => {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 6000);
          const response = await fetch(url, { signal: controller.signal });
          clearTimeout(timeoutId);
          if (response.ok) {
            const arrayBuffer = await response.arrayBuffer();
            return Buffer.from(arrayBuffer).toString("base64");
          }
        } catch (fetchErr) {
          console.warn(`Failed fetching photo from ${url}:`, fetchErr.message);
        }
        return null;
      });
      const fetched = await Promise.all(photoPromises);
      base64Photos = fetched.filter(Boolean);
    }

    // Fetch Agent Physical Inspection Report
    const inspectionReportDoc = await InspectionReport.findOne({
      claimNumber: { $regex: new RegExp(`^${claim.claimNumber.trim()}$`, "i") }
    });

    const physicalFindings = {
      markers: inspectionReportDoc?.damageMarkers || claim.inspectionData?.damageMarkers || [],
      checklist: inspectionReportDoc?.checklist || claim.inspectionData?.checklist || [],
      vehicleCondition: inspectionReportDoc?.vehicleCondition || claim.inspectionData?.vehicleCondition || {},
      agentNotes: inspectionReportDoc?.agentNotes || claim.inspectionReport || "",
      legacyReportText: claim.inspectionReport || "",
      vehicleCategory: inspectionReportDoc?.vehicleCategory || claim.vehicleType || "Car"
    };

    const vehicleInfo = {
      vehiclePlate: claim.vehiclePlate,
      damageType: claim.damageType,
      vehicleType: physicalFindings.vehicleCategory
    };

    // Run AI comparison between garage doc, accident photos, and agent physical findings
    const comparison = await compareGarageEstimateWithPhotosAndAI(
      fileData,
      base64Photos,
      claim.aiAnalysis,
      physicalFindings,
      vehicleInfo
    );

    comparison.garageDocumentUrl = uploadedUrl;
    claim.garageEstimateComparison = comparison;

    claim.messages.push({
      sender: "Policy Holder",
      message: `Uploaded official Garage Estimate Report. AI forensic cross-check completed with ${comparison.matchConfidenceScore}% photo match confidence.`,
      sentAt: new Date()
    });

    claim.markModified("requestedDocuments");
    claim.markModified("additionalDocuments");
    claim.markModified("garageEstimateComparison");
    claim.updatedAt = new Date();
    await claim.save();

    // Trigger non-blocking SMS notifications for Policyholder and Agent
    try {
      notifyPolicyholderDocumentUploaded(claim, "Garage Estimate Report");
      notifyDocumentsVerified(claim, "Garage Estimate Report");
      notifyAgentDocumentsUploaded(claim, "Garage Estimate Report");
    } catch (smsErr) {
      console.warn("Garage estimate upload SMS warning:", smsErr.message);
    }

    res.json({
      message: "Garage Estimate Report uploaded and cross-checked successfully!",
      claim,
      garageEstimateComparison: claim.garageEstimateComparison
    });
  } catch (err) {
    console.error("Upload garage estimate error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 5. Update claim details (status, amount, currentStep, append message, upload documents)
router.patch("/update-claim/:claimNumber", async (req, res) => {
  try {
    const { claimNumber } = req.params;
    const {
      status,
      amount,
      currentStep,
      documentsRequested,
      requestedDocuments,
      messageText,
      messageSender,
      uploadedDocuments,
      paymentReceipt,
      bankName,
      bankBranch,
      bankAccount
    } = req.body;

    const claim = await Claim.findOne({ claimNumber: claimNumber.trim().toUpperCase() });
    if (!claim) {
      return res.status(404).json({ error: "Claim not found." });
    }

    if (status !== undefined) claim.status = status;
    if (amount !== undefined) claim.amount = amount;
    if (currentStep !== undefined) claim.currentStep = currentStep;
    if (documentsRequested !== undefined) claim.documentsRequested = documentsRequested;
    if (requestedDocuments !== undefined) claim.requestedDocuments = requestedDocuments;
    if (paymentReceipt !== undefined) {
      claim.paymentReceipt = paymentReceipt;
      if (paymentReceipt && (!currentStep || Number(currentStep) < 6)) {
        claim.currentStep = 6;
      }
    }
    if (bankName !== undefined) claim.bankName = bankName;
    if (bankBranch !== undefined) claim.bankBranch = bankBranch;
    if (bankAccount !== undefined) claim.bankAccount = bankAccount;

    if (messageText) {
      claim.messages.push({
        sender: messageSender || "Office Staff",
        message: messageText,
        sentAt: new Date()
      });
    }

    // Process additional document uploads
    if (uploadedDocuments && Array.isArray(uploadedDocuments)) {
      for (const doc of uploadedDocuments) {
        const { documentName, fileData, uploadedBy } = doc;
        if (documentName && fileData) {
          const uploadedUrl = await uploadToCloudinary(fileData, "claims/additional_documents");
          
          const creator = uploadedBy || req.body.uploadedBy || "Policy Holder";
          
          // Add to additionalDocuments array
          claim.additionalDocuments.push({
            name: documentName,
            url: uploadedUrl,
            uploadedAt: new Date(),
            uploadedBy: creator
          });

          if (creator === "Agent" && claim.assignedAgent) {
            const userAgent = req.headers["user-agent"] || "";
            const isMobile = userAgent.includes("okhttp") || userAgent.includes("Expo") || userAgent.includes("Mobile") || req.body.device === "Mobile App";
            const deviceType = isMobile ? "Mobile App" : "Web";
            await logAgentActivity(claim.assignedAgent, "Document Uploaded", deviceType, `Uploaded document: ${documentName} for claim ${claim.claimNumber}`);
          }

          // If this is a garage estimate report, auto-trigger AI comparison against accident photos
          const isGarageDoc = documentName.toLowerCase().includes("garage") || 
                              documentName.toLowerCase().includes("estimate") ||
                              (claim.requestedDocuments && claim.requestedDocuments.some(r => r.toLowerCase().includes("garage") || r.toLowerCase().includes("estimate")));
          
          if (isGarageDoc) {
            try {
              const allUrls = [
                ...(claim.accidentPhotos?.front || []),
                ...(claim.accidentPhotos?.rear || []),
                ...(claim.accidentPhotos?.side || []),
                ...(claim.additionalDocuments || []).filter(d => d.uploadedBy === "Agent" && d.url).map(d => d.url)
              ];

              let base64Photos = [];
              if (allUrls.length > 0) {
                const photoPromises = allUrls.slice(0, 6).map(async (url) => {
                  try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 6000);
                    const response = await fetch(url, { signal: controller.signal });
                    clearTimeout(timeoutId);
                    if (response.ok) {
                      const arrayBuffer = await response.arrayBuffer();
                      return Buffer.from(arrayBuffer).toString("base64");
                    }
                  } catch (fetchErr) {
                    console.warn(`Failed fetching photo from ${url}:`, fetchErr.message);
                  }
                  return null;
                });
                const fetched = await Promise.all(photoPromises);
                base64Photos = fetched.filter(Boolean);
              }

              const comparison = await compareGarageEstimateWithPhotosAndAI(
                fileData,
                base64Photos,
                claim.aiAnalysis,
                claim.inspectionReport || ""
              );
              comparison.garageDocumentUrl = uploadedUrl;
              claim.garageEstimateComparison = comparison;

              // Append AI evaluation message
              claim.messages.push({
                sender: "Sanasa AI",
                message: `AI Forensic Comparison completed for Garage Estimate. Match Confidence: ${comparison.matchConfidenceScore}%. Verdict: ${comparison.verdict}. Cost Variance: ${comparison.costDifferencePercentage}%.`,
                sentAt: new Date(),
                recipient: "All"
              });
            } catch (aiErr) {
              console.warn("Garage estimate auto-comparison warning:", aiErr.message);
            }
          }

          // Remove uploaded document from requested list (flexible matching)
          if (claim.requestedDocuments && Array.isArray(claim.requestedDocuments)) {
            const normDocName = documentName.trim().toLowerCase();
            claim.requestedDocuments = claim.requestedDocuments.filter(d => {
              const normD = d.trim().toLowerCase();
              if (normD === normDocName) return false;
              if (normDocName.includes("garage") && normD.includes("garage")) return false;
              if (normDocName.includes("police") && normD.includes("police")) return false;
              if (normDocName.includes("estimate") && normD.includes("estimate")) return false;
              if (normDocName.includes("license") && normD.includes("license")) return false;
              return true;
            });
          }

          // Append audit message to claim history
          claim.messages.push({
            sender: creator,
            message: `Uploaded requested document: ${documentName}`,
            sentAt: new Date()
          });
        }
      }

      // Check if any remaining requested documents belong to User
      const remainingUserDocs = (claim.requestedDocuments || []).filter(name => {
        const msg = [...(claim.messages || [])]
          .reverse()
          .find(m => m.message && m.message.includes(`Requested: ${name}`));
        if (msg && msg.message.includes("[Document Request to Agent]")) return false;
        if (msg && msg.message.includes("[Document Request to User]")) return true;
        return (claim.documentRequestTo || "User") !== "Agent";
      });

      if (remainingUserDocs.length === 0) {
        claim.documentsRequested = false;
        if (!claim.status || claim.status === "Pending" || claim.status.toLowerCase().includes("doc")) {
          claim.status = "Review";
          claim.currentStep = 4;
        }
      }
    }

    claim.markModified("requestedDocuments");
    claim.markModified("additionalDocuments");
    claim.markModified("garageEstimateComparison");
    claim.updatedAt = new Date();
    await claim.save();

    // Send activity update email to agent
    if (claim.assignedAgent) {
      let customMsg = "The policy holder has updated the claim details.";
      let activityText = "Claim Updated by Policy Holder";
      
      if (uploadedDocuments && Array.isArray(uploadedDocuments) && uploadedDocuments.length > 0) {
        activityText = "Document Uploaded";
        customMsg = `The policy holder uploaded document(s): ${uploadedDocuments.map(d => d.documentName).join(", ")}.`;
      } else if (messageText) {
        activityText = "Message Received";
        customMsg = `The policy holder sent a message: "${messageText}"`;
      }
      
      await sendAgentActivityEmail(claim.assignedAgent, activityText, claim, customMsg);
    }

    // Trigger non-blocking SMS notifications for Policyholder and Agent
    try {
      if (uploadedDocuments && Array.isArray(uploadedDocuments) && uploadedDocuments.length > 0) {
        const docSummary = uploadedDocuments.map(d => d.documentName).join(", ");
        notifyPolicyholderDocumentUploaded(claim, docSummary);
        notifyDocumentsVerified(claim, docSummary);
        notifyAgentDocumentsUploaded(claim, docSummary);
      }
    } catch (smsErr) {
      console.warn("Document upload SMS warning:", smsErr.message);
    }

    res.json({ message: "Claim updated successfully", claim });
  } catch (err) {
    console.error("Update claim API error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 6. Send an email from the policy holder contact page
router.post("/contact/email", async (req, res) => {
  try {
    const { name, email, nic, phone, subject, message } = req.body;
    if (!subject || !message) {
      return res.status(400).json({ error: "Subject and message are required." });
    }

    const recipient = "claims@sanasainsurance.lk";
    const emailSubject = `Contact Request: ${subject}`;
    
    const htmlBody = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 16px;">
        <h2 style="color: #004f6e; border-bottom: 2px solid #004f6e; padding-bottom: 10px;">Contact Inquiry from Policy Holder</h2>
        <table style="width: 100%; border-collapse: collapse; margin-top: 15px; margin-bottom: 20px;">
          <tr>
            <td style="padding: 6px 0; font-weight: bold; color: #475569; width: 120px;">Name:</td>
            <td style="padding: 6px 0; color: #0f172a;">${name || "Anonymous Policy Holder"}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: bold; color: #475569;">Email:</td>
            <td style="padding: 6px 0; color: #0f172a;">${email || "Not Provided"}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: bold; color: #475569;">NIC:</td>
            <td style="padding: 6px 0; color: #0f172a;">${nic || "Not Provided"}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: bold; color: #475569;">Phone:</td>
            <td style="padding: 6px 0; color: #0f172a;">${phone || "Not Provided"}</td>
          </tr>
        </table>
        
        <div style="background-color: #f8fafc; border-left: 4px solid #004f6e; padding: 15px; border-radius: 4px;">
          <h3 style="margin-top: 0; color: #0f172a;">Message:</h3>
          <p style="white-space: pre-wrap; color: #334155; line-height: 1.6; margin-bottom: 0;">${message}</p>
        </div>
        
        <p style="font-size: 12px; color: #94a3b8; margin-top: 30px; border-top: 1px solid #e2e8f0; padding-top: 10px;">
          Sent from Sanasa Insurance Portal Contact Form
        </p>
      </div>
    `;

    const textBody = `
Contact Request: ${subject}

Policy Holder Details:
- Name: ${name || "Anonymous Policy Holder"}
- Email: ${email || "Not Provided"}
- NIC: ${nic || "Not Provided"}
- Phone: ${phone || "Not Provided"}

Message:
${message}

--
Sent from Sanasa Insurance Portal Contact Form
    `;

    const emailRes = await sendEmail(recipient, emailSubject, htmlBody, textBody);
    if (emailRes.sent) {
      res.json({ message: "Email sent successfully!" });
    } else {
      res.status(500).json({ error: emailRes.error || "Failed to send email." });
    }
  } catch (err) {
    console.error("Contact email sending API error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 7. Delete/Cancel claim (only allowed before agent is assigned)
router.delete("/delete-claim/:claimNumber", async (req, res) => {
  try {
    const { claimNumber } = req.params;
    if (!claimNumber) {
      return res.status(400).json({ error: "Claim number parameter is required." });
    }

    const cleanClaimNum = claimNumber.trim().toUpperCase();
    const claim = await Claim.findOne({ claimNumber: cleanClaimNum });
    if (!claim) {
      return res.status(404).json({ error: "Claim not found." });
    }

    // Check if an agent has already been assigned
    if (claim.assignedAgent || claim.currentStep >= 2) {
      return res.status(400).json({ error: "Cannot cancel this claim. An agent has already been assigned to it." });
    }

    // Delete the claim
    await Claim.findOneAndDelete({ claimNumber: cleanClaimNum });

    res.json({ message: "Claim cancelled and deleted successfully." });
  } catch (err) {
    console.error("Delete claim API error:", err);
    res.status(500).json({ error: "An internal server error occurred while deleting the claim." });
  }
});

// 8. GET policy holder profile by NIC
router.get("/profile", async (req, res) => {
  try {
    const { nic, email } = req.query;
    if (!nic && !email) {
      return res.status(400).json({ error: "NIC or Email query parameter is required." });
    }

    const query = {};
    if (nic) {
      const escapedNic = nic.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      query.nic = { $regex: new RegExp(`^${escapedNic}$`, "i") };
    }
    if (email) query.email = email.trim().toLowerCase();

    const user = await User.findOne(query, { password: 0 });
    if (!user) {
      return res.status(404).json({ error: "Policy holder not found." });
    }

    res.json({ user });
  } catch (err) {
    console.error("Get policy holder profile error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 9. PUT update policy holder profile (photo, mobile, address, bankDetails, etc.)
router.put("/profile", async (req, res) => {
  try {
    const { nic, firstName, lastName, mobile, email, address, province, city, bankDetails, profilePhoto, currentPassword, newPassword } = req.body;
    if (!nic) {
      return res.status(400).json({ error: "NIC is required to update profile." });
    }

    const cleanNic = nic.trim();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policy holder not found." });
    }

    if (firstName) user.firstName = firstName.trim();
    if (lastName) user.lastName = lastName.trim();
    if (mobile) user.mobile = mobile.trim();
    if (email) user.email = email.trim().toLowerCase();
    if (address) user.address = address.trim();
    if (province) user.province = province.trim();
    if (city) user.city = city.trim();

    if (bankDetails) {
      user.bankDetails = {
        bankName: bankDetails.bankName || user.bankDetails?.bankName || "",
        branchName: bankDetails.branchName || user.bankDetails?.branchName || "",
        accountNumber: bankDetails.accountNumber || user.bankDetails?.accountNumber || "",
        accountHolderName: bankDetails.accountHolderName || user.bankDetails?.accountHolderName || ""
      };
    }

    if (profilePhoto !== undefined) {
      if (profilePhoto && profilePhoto.startsWith("data:image")) {
        try {
          const photoUrl = await uploadToCloudinary(profilePhoto, "policy_holders/avatars");
          user.profilePhoto = photoUrl;
        } catch (uploadErr) {
          console.warn("Cloudinary upload failed for avatar, storing direct:", uploadErr.message);
          user.profilePhoto = profilePhoto;
        }
      } else {
        user.profilePhoto = profilePhoto;
      }
    }

    if (newPassword && newPassword.trim().length >= 6) {
      if (!currentPassword) {
        return res.status(400).json({ error: "Current password is required to change password." });
      }
      const hashedCurrent = hashPassword(currentPassword.trim());
      if (user.password !== hashedCurrent) {
        return res.status(400).json({ error: "Current password is incorrect. Please enter your existing password." });
      }
      user.password = hashPassword(newPassword.trim());
    }

    await user.save();

    // Trigger SMS notification for profile edit
    try {
      notifyPolicyholderProfileUpdated(user, newPassword ? "Security & Personal Info" : "Personal Information");
    } catch (smsErr) {
      console.warn("Profile update SMS warning:", smsErr.message);
    }

    const userObj = user.toObject();
    delete userObj.password;

    res.json({ message: "Profile updated successfully.", user: userObj });
  } catch (err) {
    console.error("Update policy holder profile error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

// 10. POST submit a profile / KYC update request for branch approval
router.post("/profile-update-request", async (req, res) => {
  try {
    const { nic, requestType, requestedChanges } = req.body;
    if (!nic) {
      return res.status(400).json({ error: "NIC is required to submit an update request." });
    }

    const cleanNic = nic.trim();
    const user = await User.findOne({ nic: cleanNic });
    if (!user) {
      return res.status(404).json({ error: "Policy holder not found." });
    }

    if (!requestedChanges || typeof requestedChanges !== "object" || Object.keys(requestedChanges).length === 0) {
      return res.status(400).json({ error: "No changes provided in the update request." });
    }

    // Security check: strictly disallow editing nic, branch, referenceNumber
    const sanitizedChanges = { ...requestedChanges };
    delete sanitizedChanges.nic;
    delete sanitizedChanges.branch;
    delete sanitizedChanges.referenceNumber;
    delete sanitizedChanges._id;
    delete sanitizedChanges.password;

    // Handle document image uploads if any base64 images are sent in documents
    if (sanitizedChanges.documents && typeof sanitizedChanges.documents === "object") {
      const docKeys = ["nicFront", "nicBack", "vehicleReg", "revenueLicense"];
      for (const key of docKeys) {
        const val = sanitizedChanges.documents[key];
        if (val && typeof val === "string" && val.startsWith("data:image")) {
          try {
            const uploadedUrl = await uploadToCloudinary(val, "policy_holders/kyc_documents");
            sanitizedChanges.documents[key] = uploadedUrl;
          } catch (uploadErr) {
            console.warn(`Cloudinary upload failed for document ${key}, storing directly:`, uploadErr.message);
          }
        }
      }
    }

    // Capture original state snapshot
    const originalData = {
      firstName: user.firstName,
      lastName: user.lastName,
      mobile: user.mobile,
      email: user.email,
      dob: user.dob,
      address: user.address,
      province: user.province,
      city: user.city,
      documents: {
        nicFront: user.documents?.nicFront || "",
        nicBack: user.documents?.nicBack || "",
        vehicleReg: user.documents?.vehicleReg || "",
        revenueLicense: user.documents?.revenueLicense || ""
      }
    };

    // Determine request type
    let finalType = requestType || "Personal & Contact";
    if (sanitizedChanges.documents && (sanitizedChanges.firstName || sanitizedChanges.lastName || sanitizedChanges.mobile || sanitizedChanges.email || sanitizedChanges.address)) {
      finalType = "Personal & Documents";
    } else if (sanitizedChanges.documents && !sanitizedChanges.firstName && !sanitizedChanges.lastName && !sanitizedChanges.mobile && !sanitizedChanges.email && !sanitizedChanges.address) {
      finalType = "KYC Documents";
    }

    const newRequest = new ProfileUpdateRequest({
      userNic: user.nic,
      userReferenceNumber: user.referenceNumber || "",
      userName: `${user.firstName || ""} ${user.lastName || ""}`.trim(),
      userEmail: user.email || "",
      userMobile: user.mobile || "",
      branch: user.branch || "Galle",
      requestType: finalType,
      originalData,
      requestedChanges: sanitizedChanges,
      status: "Pending"
    });

    await newRequest.save();

    // Trigger SMS notification for profile update request submission
    try {
      notifyPolicyholderProfileUpdated(user, `${finalType} Update Request Submitted`);
    } catch (smsErr) {
      console.warn("Profile update request SMS warning:", smsErr.message);
    }

    res.status(201).json({
      message: "Your profile update request has been submitted to your branch for review.",
      request: newRequest
    });
  } catch (err) {
    console.error("Submit profile update request error:", err);
    res.status(500).json({ error: err.message || "An internal server error occurred." });
  }
});

// 11. GET policy holder's profile update requests
router.get("/profile-update-requests", async (req, res) => {
  try {
    const { nic } = req.query;
    if (!nic) {
      return res.status(400).json({ error: "NIC query parameter is required." });
    }

    const cleanNic = nic.trim();
    const requests = await ProfileUpdateRequest.find({ userNic: cleanNic }).sort({ createdAt: -1 });

    res.json({ requests });
  } catch (err) {
    console.error("Fetch policy holder profile update requests error:", err);
    res.status(500).json({ error: "An internal server error occurred." });
  }
});

export default router;

