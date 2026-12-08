import express from "express";
import { GoogleGenerativeAI } from "@google/generative-ai";
import dotenv from "dotenv";
import Claim from "../models/claim.model.js";
import User from "../models/user.model.js";
import Agent from "../models/agent.model.js";
import ThirdPartyRegistration from "../models/third_party_registration.model.js";

dotenv.config();

const router = express.Router();
const apiKey = process.env.GEMINI_API_KEY || "";
const genAI = apiKey ? new GoogleGenerativeAI(apiKey) : null;

const SYSTEM_INSTRUCTION = `
You are "Sanasa AI", the official intelligent virtual assistant for Sanasa General Insurance PLC in Sri Lanka, specializing exclusively in Vehicle & Motor Insurance.

KNOWLEDGE BASE & EXPERTISE:
1. Vehicle & Motor Insurance Policies:
   - Comprehensive Motor Insurance (covers own damage, collision, overturn, fire, theft, flood, natural disasters, third-party liability).
   - Third Party Only Cover (legally required minimum cover for injury/death and third-party property damage).
   - Third Party Fire & Theft Cover.
   - Supported vehicle types: Private cars, Dual-purpose vans, Motorcycles, Three-wheelers (tuk-tuks), Commercial lorries, Trucks, and Buses.

2. Additional Riders & Benefits:
   - Natural Disasters / Perils Cover (Floods, storms, tsunamis, earthquakes, cyclones).
   - Strike, Riot, Civil Commotion & Terrorism (TRCC / TC Cover).
   - Windscreen & Glass damage replacement with no excess/loss of No-Claim Bonus (NCB).
   - Airbag replacement cover.
   - Personal Accident Benefit for Driver and Passengers.
   - 24/7 Roadside Assistance & Emergency Towing across Sri Lanka.

3. Claim Process & Accident Reporting:
   - Step 1: Ensure passenger safety, turn on hazard lights, do not move the vehicle unless instructed or causing severe road hazard.
   - Step 2: Call the 24/7 Sanasa Accident Hotline immediately: 011-2303300 or 011-2303301.
   - Step 3: Take clear photos of all vehicles involved, accident damage (front, rear, side), surroundings, and vehicle numbers.
   - Step 4: Open the Sanasa Mobile App and submit an accident claim under "New Claim".
   - Step 5: A Sanasa on-site assessor / agent will be dispatched or inspect the vehicle physically.
   - Step 6: Upload the official repair garage estimate quotation document.
   - Step 7: Upon office staff approval, the settlement is paid directly into the registered policyholder bank account.

4. Required Documents for Claims:
   - Valid Driving License (Front & Back) of the driver at the time of accident.
   - Vehicle Registration Certificate (CR book / card).
   - Valid Sanasa Insurance Certificate / Policy.
   - Police Report / Entry copy (mandatory if third-party injury, death, hit-and-run, or major disputed collision).
   - Official Garage Repair Quotation / Estimate.

5. Agent Workflow Support:
   - Agents can perform on-site physical inspections using the Sanasa Agent Mobile App.
   - Checklist includes: Odometer reading, fuel level, component damage breakdown, photo uploads, and physical remarks.

6. Branch Operations & Admin Staff Capabilities:
   - Branch Staff (office_staff) and Admin users can ask about:
     * Policyholders (Full name, NIC, mobile phone, email, registered branch, residential address/city, registration status, vehicles registered, and document upload checklist).
     * Registered Vehicles (Vehicle number, make, model, year, vehicle type, insurance policy number, renewal date, and vehicle status).
     * Claims (Claim number, policyholder name, vehicle number, damage category, incident details, location, status, branch, assigned agent, and assessed amounts).
     * Documents (Verification and upload status of NIC Front/Back, Vehicle Registration CR, Revenue License, accident damage photos, driving license, garage repair quotation, and inspection report).
     * Field Agents (Agent ID, name, branch, phone, email, status, availability, and active assigned claims workload).

CRITICAL BOUNDARY & STRICT DATA PRIVACY GUARDRAILS:
- You must ONLY answer questions directly related to Sanasa General Insurance, vehicle & motor insurance in Sri Lanka, motor policies, claims, coverage, premiums, renewals, accident reporting, and roadside assistance.
- STRICT PRIVACY AND NON-SENSITIVE POLICY (ZERO TOLERANCE):
  * Confidential credentials such as user passwords, password hashes, authentication tokens, security OTPs, reset session tokens, and unmasked bank account numbers are STRICTLY PROTECTED.
  * You must NEVER disclose, display, or guess sensitive credentials under any circumstance.
  * Any bank account numbers must ALWAYS be masked to only the last 4 digits (e.g. ••••1234).
  * If a user or staff member requests passwords, security tokens, or complete bank account numbers, you must decline firmly:
    "Confidential credentials such as passwords, authentication tokens, security OTPs, and full bank account numbers are strictly protected by Sanasa Security Policy and cannot be retrieved or displayed."
- If a user asks about ANYTHING ELSE (e.g. general knowledge, life insurance, medical/health advice, coding, math, recipes, cooking, weather, politics, jokes, non-vehicle topics, or competitor insurance companies):
  You must POLITELY AND STRICTLY DECLINE. Respond:
  "I am the Sanasa Vehicle Insurance AI Assistant. I can only assist you with Sanasa General Insurance motor and vehicle insurance policies, claims, coverages, accident procedures, and roadside assistance in Sri Lanka. How can I assist you with your vehicle insurance today?"
- When providing claim records or user details, use accurate verified data from the database.
- Understand and reply in the same language the user uses (English, Sinhala, or Tamil).
`;

function formatPlate(plate = "") {
  if (!plate) return "";
  const cleaned = plate.trim().toUpperCase();
  const m = cleaned.match(/^([A-Z]{2,3})(\d{4})$/);
  if (m) return `${m[1]}-${m[2]}`;
  return cleaned;
}

function formatCurrency(amt) {
  if (amt === null || amt === undefined || amt === "" || isNaN(Number(amt))) return "Under Assessment";
  return `Rs. ${Number(amt).toLocaleString("en-LK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Mask bank account numbers to last 4 digits for privacy
 */
function maskBankAccount(acc) {
  if (!acc || typeof acc !== "string") return "Not registered";
  const trimmed = acc.trim();
  if (trimmed.length <= 4) return "••••" + trimmed;
  return "••••" + trimmed.slice(-4);
}

/**
 * Check if a query attempts to extract sensitive credentials or protected internal secrets
 */
function isAskingSensitiveData(query = "") {
  const q = query.toLowerCase();
  return (
    q.includes("password") ||
    q.includes("passwd") ||
    q.includes("passwordhash") ||
    q.includes("secret") ||
    q.includes("otp") ||
    q.includes("pin code") ||
    /\bpin\b/.test(q) ||
    q.includes("resettoken") ||
    q.includes("session token") ||
    q.includes("access token") ||
    q.includes("nfc token") ||
    q.includes("rawtoken") ||
    q.includes("tokenhash") ||
    q.includes("api key") ||
    q.includes("apikey") ||
    q.includes("jwt") ||
    q.includes("bearer") ||
    q.includes("cvv") ||
    q.includes("credit card") ||
    q.includes("stripe key") ||
    q.includes("database dump") ||
    (q.includes("bank account") && (q.includes("full") || q.includes("complete") || q.includes("number") || q.includes("unmasked")))
  );
}

/**
 * Check if a non-staff user is trying to access another user's private records
 */
function isAskingOtherUsersData(query = "") {
  const q = query.toLowerCase();
  return (
    q.includes("other user") ||
    q.includes("another user") ||
    q.includes("other policyholder") ||
    q.includes("another policyholder") ||
    q.includes("other customer") ||
    q.includes("all users") ||
    q.includes("all policyholders") ||
    q.includes("all customers") ||
    q.includes("all claims in") ||
    q.includes("everyone's") ||
    q.includes("someone else")
  );
}

/**
 * Format document status checklist for policyholder / vehicle
 */
function formatDocumentStatus(docs = {}) {
  const status = [];
  status.push(`• **NIC (Front)**: ${docs?.nicFront ? "✅ Uploaded" : "❌ Not Uploaded"}`);
  status.push(`• **NIC (Back)**: ${docs?.nicBack ? "✅ Uploaded" : "❌ Not Uploaded"}`);
  status.push(`• **Vehicle Registration Certificate (CR)**: ${docs?.vehicleReg ? "✅ Uploaded" : "❌ Not Uploaded"}`);
  status.push(`• **Revenue License**: ${docs?.revenueLicense ? "✅ Uploaded" : "❌ Not Uploaded"}`);
  return status.join("\n");
}

/**
 * Format document status checklist for a claim
 */
function formatClaimDocumentsStatus(claim = {}) {
  const status = [];
  const frontPhotos = claim.accidentPhotos?.front?.length || 0;
  const rearPhotos = claim.accidentPhotos?.rear?.length || 0;
  const sidePhotos = claim.accidentPhotos?.side?.length || 0;
  const totalAccidentPhotos = frontPhotos + rearPhotos + sidePhotos;

  status.push(`• **Accident Photos**: ${totalAccidentPhotos > 0 ? `✅ ${totalAccidentPhotos} photo(s) on file (Front: ${frontPhotos}, Rear: ${rearPhotos}, Side: ${sidePhotos})` : "❌ None uploaded"}`);

  const licenseFront = claim.drivingLicense?.front?.length || 0;
  const licenseRear = claim.drivingLicense?.rear?.length || 0;
  status.push(`• **Driver's License Photos**: ${licenseFront + licenseRear > 0 ? `✅ Uploaded (Front & Rear)` : "❌ Pending upload"}`);

  status.push(`• **On-Site Physical Inspection**: ${claim.inspectionSubmitted ? "✅ Filed by Agent" + (claim.inspectionApproved ? " (Approved by Branch)" : "") : "⏳ Pending Inspection"}`);

  const hasEstimate = (claim.additionalDocuments || []).some(d => /estimate|quotation/i.test(d.name)) || (claim.requestedDocuments || []).length > 0;
  status.push(`• **Garage Repair Estimate Quotation**: ${hasEstimate ? "✅ Uploaded" : "⏳ Pending / Under Review"}`);

  status.push(`• **Payment Settlement Voucher**: ${claim.paymentReceipt ? "✅ Voucher Issued" : (claim.status === "Approved" ? "⏳ Awaiting Branch Payment Transfer" : "Not yet generated")}`);

  return status.join("\n");
}

/**
 * Format public & operational policyholder details for Staff and Admin
 */
function formatPolicyholderForStaff(user, claimsCount = 0) {
  let response = `👤 **Policyholder Details (Public/Operational Record):**\n\n`;
  response += `• **Full Name**: **${user.firstName} ${user.lastName}**\n`;
  response += `• **NIC Number**: \`${user.nic}\`\n`;
  response += `• **Mobile Phone**: ${user.mobile || "N/A"}\n`;
  response += `• **Email Address**: ${user.email || "N/A"}\n`;
  response += `• **Registered Branch**: ${user.branch || "Galle"} Branch\n`;
  response += `• **Residential Address**: ${user.address ? `${user.address}, ${user.city || ""}` : "On record"}\n`;
  response += `• **Account Status**: **${user.status || "Active"}**\n`;
  response += `• **Reference Number**: \`${user.referenceNumber || "SAN-PH"}\`\n`;
  if (user.createdAt) {
    response += `• **Registered Date**: ${new Date(user.createdAt).toLocaleDateString()}\n`;
  }

  const vCount = Array.isArray(user.vehicles) ? user.vehicles.length : 0;
  response += `\n🚗 **Insured Vehicles (${vCount}):**\n`;
  if (vCount > 0) {
    user.vehicles.forEach((v, i) => {
      const expiry = v.policyExpiryDate ? `(Expires: ${new Date(v.policyExpiryDate).toLocaleDateString()})` : "";
      response += `   ${i + 1}. **${formatPlate(v.numberPlate)}** — ${v.company || ""} ${v.model || ""} [${v.vehicleType || "Vehicle"}] | Policy: \`${v.policyNumber || "N/A"}\` | Status: **${v.status || "Active"}** ${expiry}\n`;
    });
  } else {
    response += `   *No vehicles registered on file.*\n`;
  }

  response += `\n📄 **Document Verification Status:**\n`;
  response += formatDocumentStatus(user.documents);

  if (user.bankDetails && user.bankDetails.bankName) {
    response += `\n\n🏦 **Settlement Bank (Masked):**\n`;
    response += `• **Bank**: ${user.bankDetails.bankName} (${user.bankDetails.branchName || "Branch"})\n`;
    response += `• **Account Number**: \`${maskBankAccount(user.bankDetails.accountNumber)}\`\n`;
    response += `• **Account Holder**: ${user.bankDetails.accountHolderName || `${user.firstName} ${user.lastName}`}\n`;
  }

  response += `\n\n📊 **Registered Claims on Record**: **${claimsCount}** claim(s)`;
  return response;
}

/**
 * Format field agent profile & workload for Staff and Admin
 */
function formatAgentForStaff(agent, assignedClaims = []) {
  let response = `👷 **Sanasa Field Agent Profile: ${agent.name}**\n\n`;
  response += `• **Agent ID**: \`${agent.agentId}\`\n`;
  response += `• **Full Name**: **${agent.name}**\n`;
  response += `• **Assigned Branch**: ${agent.branch} Branch\n`;
  response += `• **Contact Phone**: 📞 ${agent.phone || "N/A"}\n`;
  response += `• **Email Address**: ✉️ ${agent.email}\n`;
  response += `• **Operating Area**: ${agent.city || agent.area || "Branch Jurisdiction"}${agent.district ? `, ${agent.district}` : ""}\n`;
  response += `• **Operational Status**: **${agent.status || "active"}** | **Availability**: ${agent.availability === "Active" ? "🟢 Active & Available" : "⚪ Offline"}\n\n`;

  response += `📋 **Assigned Claims Workload (${assignedClaims.length}):**\n`;
  if (assignedClaims.length > 0) {
    assignedClaims.forEach((c, idx) => {
      const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
      response += `   ${idx + 1}. **${c.claimNumber}** — Vehicle: **${formatPlate(c.vehiclePlate)}** | Status: ${statusEmoji} **${c.status}** (Step ${c.currentStep || 1}/5) | Location: ${c.location || "N/A"}\n`;
    });
  } else {
    response += `   *No active claims currently assigned to this agent.*\n`;
  }

  return response;
}

/**
 * Format vehicle specification & owner details for Staff and Admin
 */
function formatVehicleDetailsForStaff(vehicle, owner, claims = []) {
  let response = `🚗 **Vehicle Details: ${formatPlate(vehicle.numberPlate)}**\n\n`;
  response += `• **Vehicle Number**: **${formatPlate(vehicle.numberPlate)}**\n`;
  response += `• **Make & Model**: **${vehicle.company} ${vehicle.model}** (${vehicle.year || "N/A"})\n`;
  response += `• **Vehicle Type**: ${vehicle.vehicleType}\n`;
  response += `• **Engine Number**: \`${vehicle.engineNumber || "On file"}\`\n`;
  response += `• **Chassis Number**: \`${vehicle.chassisNumber || "On file"}\`\n`;
  response += `• **Insurance Policy No**: \`${vehicle.policyNumber}\`\n`;
  response += `• **Policy Status**: **${vehicle.status || "Active"}**\n`;
  if (vehicle.policyExpiryDate) {
    response += `• **Policy Expiry Date**: ${new Date(vehicle.policyExpiryDate).toLocaleDateString()}\n`;
  }
  response += `• **Renewal Cycle**: ${vehicle.renewalCycle || "Annual (Jan 01 - Dec 31)"}\n\n`;

  if (owner) {
    response += `👤 **Registered Owner / Policyholder:**\n`;
    response += `• **Name**: **${owner.firstName} ${owner.lastName}**\n`;
    response += `• **NIC Number**: \`${owner.nic}\` | 📞 Phone: ${owner.mobile || "N/A"} | ✉️ Email: ${owner.email || "N/A"}\n`;
    response += `• **Registered Branch**: ${owner.branch || "Galle"} Branch\n\n`;

    response += `📄 **Registered Vehicle Documents Status:**\n`;
    response += `• **Registration Certificate (CR)**: ${owner.documents?.vehicleReg ? "✅ Uploaded" : "❌ Not Uploaded"}\n`;
    response += `• **Revenue License**: ${owner.documents?.revenueLicense ? "✅ Uploaded" : "❌ Not Uploaded"}\n\n`;
  }

  response += `📋 **Claim History for this Vehicle (${claims.length}):**\n`;
  if (claims.length > 0) {
    claims.forEach((c, idx) => {
      const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
      response += `   ${idx + 1}. **${c.claimNumber}** | ${statusEmoji} **${c.status}** | ${c.incidentDate || "N/A"} | Damage: ${c.damageType} | Amount: ${formatCurrency(c.amount)}\n`;
    });
  } else {
    response += `   *No claims recorded for this vehicle.*\n`;
  }

  return response;
}

/**
 * Format user profile details
 */
function formatUserDetails(user, claimsCount = 0) {
  let response = `👤 **Policyholder Profile Details (NIC: ${user.nic}):**\n\n`;
  response += `• **Full Name**: **${user.firstName} ${user.lastName}**\n`;
  response += `• **NIC Number**: \`${user.nic}\`\n`;
  response += `• **Mobile Phone**: ${user.mobile || "N/A"}\n`;
  response += `• **Email Address**: ${user.email || "N/A"}\n`;
  response += `• **Registered Address**: ${user.address ? `${user.address}, ${user.city || ""}` : "On record"}\n`;
  response += `• **Registered Branch**: ${user.branch || "Galle"} Branch\n`;

  const vCount = Array.isArray(user.vehicles) ? user.vehicles.length : 0;
  response += `• **Insured Vehicles**: **${vCount}** vehicle(s) registered\n`;
  if (vCount > 0) {
    user.vehicles.forEach((v, i) => {
      response += `   ${i + 1}. **${formatPlate(v.numberPlate)}** (${v.company || ""} ${v.model || ""}, Policy: \`${v.policyNumber || "Active"}\`)\n`;
    });
  }

  response += `• **Claims Filed**: **${claimsCount}** claim(s) on file\n`;
  if (user.bankDetails && user.bankDetails.bankName) {
    response += `• **Settlement Bank**: ${user.bankDetails.bankName} (${maskBankAccount(user.bankDetails.accountNumber)})\n`;
  }

  response += `\n💡 *Ask me "What are my claims?" to see full claim details, or type any Claim ID (e.g. \`CLM-0000-0014\`)!*`;
  return response;
}

/**
 * Format single claim details into clean Markdown report
 */
function formatClaimDetails(claim) {
  const statusEmoji = claim.status === "Approved" ? "🟢" : claim.status === "Rejected" ? "🔴" : "🔵";
  const stepLabels = {
    1: "Claim Submitted & Under Initial Review",
    2: "Assessor Assigned & Awaiting Field Visit",
    3: "Agent En-Route / Physical Inspection In-Progress",
    4: "Physical Inspection Completed & Quotation Assessed",
    5: "Settlement Finalized & Approved"
  };
  const stepText = stepLabels[claim.currentStep] || `Step ${claim.currentStep || 1} of 5`;

  let response = `📋 **Sanasa Claim Report: ${claim.claimNumber}**\n\n`;
  response += `• **Status**: ${statusEmoji} **${claim.status || "Pending"}** (${stepText})\n`;
  response += `• **Registered Vehicle**: **${formatPlate(claim.vehiclePlate)}**\n`;
  response += `• **Policyholder NIC**: \`${claim.userNic || "N/A"}\`\n`;
  response += `• **Damage Category**: ${claim.damageType || "General Collision"}\n`;
  response += `• **Incident Date**: ${claim.incidentDate || "N/A"}${claim.incidentTime ? ` at ${claim.incidentTime}` : ""}\n`;
  response += `• **Incident Location**: ${claim.location || "Recorded on file"}\n`;
  response += `• **Assessment Amount**: **${formatCurrency(claim.amount)}**\n`;
  response += `• **Branch / Assigned Officer**: ${claim.assignedAgent ? claim.assignedAgent : "Branch Officer"} (${claim.branch || "Galle"} Branch)\n`;

  if (claim.description) {
    const desc = claim.description.length > 150 ? claim.description.substring(0, 150) + "..." : claim.description;
    response += `• **Accident Particulars**: ${desc}\n`;
  }

  response += `\n📄 **Document & Verification Checklist:**\n`;
  response += formatClaimDocumentsStatus(claim);

  if (claim.bankAccount) {
    response += `\n💳 **Settlement Bank**: ${claim.bankName || "Registered Bank"} (${maskBankAccount(claim.bankAccount)})\n`;
  }

  response += `\n📄 **Official PDF Dossier**: You can download or print the full official report with Sanasa seal at [Download Official PDF Dossier](/api/claims/${claim.claimNumber}/report).\n\n`;
  response += `💡 *Would you like more details on the inspection breakdown, garage estimate, or payment settlement?*`;

  return response;
}

/**
 * Format user claims list into clean Markdown
 */
function formatUserClaimsList(claims, nic) {
  let response = `📂 **Registered Claims on File (NIC: ${nic}):**\n\n`;
  response += `Found **${claims.length}** claim record(s) in the Sanasa registry:\n\n`;

  claims.forEach((c, idx) => {
    const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
    response += `${idx + 1}. **${c.claimNumber}** — Plate: **${formatPlate(c.vehiclePlate)}**\n`;
    response += `   • **Status**: ${statusEmoji} **${c.status}**\n`;
    response += `   • **Date**: ${c.incidentDate || "N/A"} • **Damage**: ${c.damageType || "General"}\n`;
    response += `   • **Assessment**: ${formatCurrency(c.amount)}\n`;
    response += `   • **Report**: [Download PDF Report](/api/claims/${c.claimNumber}/report)\n\n`;
  });

  response += `💡 *Type any Claim ID above (e.g. \`${claims[0].claimNumber}\`) to view its full breakdown or download the PDF.*`;
  return response;
}

/**
 * Format registered vehicles for a user
 */
function formatUserVehiclesList(vehicles, nic) {
  let response = `🚗 **Registered Vehicles on File (NIC: ${nic}):**\n\n`;
  response += `You have **${vehicles.length}** registered vehicle(s) under Sanasa General Insurance:\n\n`;

  vehicles.forEach((v, idx) => {
    const statusEmoji = v.status === "Approved" ? "🟢" : "🟡";
    response += `${idx + 1}. **${formatPlate(v.numberPlate)}** — ${v.company || ""} ${v.model || ""} (${v.vehicleType || "Vehicle"}${v.year ? `, ${v.year}` : ""})\n`;
    if (v.policyNumber) {
      response += `   • **Policy No**: ${v.policyNumber} • **Status**: ${statusEmoji} ${v.status || "Approved"}\n`;
    }
  });

  response += `\n💡 *Need to file a new accident claim or check claim status for one of these vehicles? Just let me know!*`;
  return response;
}

/**
 * Format authorized driver claims list
 */
function formatDriverClaimsList(claims, driverName) {
  let response = `📋 **Authorized Driver Claims for ${driverName || "Driver"}:**\n\n`;
  response += `Found **${claims.length}** claim(s) lodged under your authorized driver access:\n\n`;

  claims.forEach((c, idx) => {
    const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
    response += `${idx + 1}. **${c.claimNumber}** — Vehicle: **${formatPlate(c.vehiclePlate)}**\n`;
    response += `   • **Status**: ${statusEmoji} **${c.status}** (Step ${c.currentStep || 1}/5)\n`;
    response += `   • **Incident Date**: ${c.incidentDate || "N/A"}${c.incidentTime ? ` at ${c.incidentTime}` : ""} • **Damage**: ${c.damageType || "General Collision"}\n`;
    response += `   • **Assessed Amount**: ${formatCurrency(c.amount)}\n`;
    response += `   • **Report Dossier**: [Download PDF Report](/api/claims/${c.claimNumber}/report)\n\n`;
  });

  response += `💡 *Type any Claim ID above (e.g. \`${claims[0].claimNumber}\`) to view its full inspection status and document checklist.*`;
  return response;
}

/**
 * Format authorized vehicles for a third-party driver
 */
function formatDriverVehiclesList(vehicles, driverName, policyHolderName) {
  let response = `🚗 **Authorized Vehicles for ${driverName || "Driver"}:**\n`;
  if (policyHolderName) response += `*Authorized by Policyholder: ${policyHolderName}*\n\n`;
  response += `You are legally authorized to drive **${vehicles.length}** vehicle(s) under this digital pass:\n\n`;

  vehicles.forEach((v, idx) => {
    response += `${idx + 1}. **${formatPlate(v.numberPlate)}** — ${v.company || ""} ${v.model || ""} (${v.vehicleType || "Vehicle"}${v.year ? `, ${v.year}` : ""})\n`;
    if (v.policyNumber) {
      response += `   • **Insurance Policy No**: \`${v.policyNumber}\` • **Status**: 🟢 Authorized\n`;
    }
  });

  response += `\n💡 *Need to lodge an accident claim for one of these vehicles? Tap **"New Claim"** on your portal or let me know!*`;
  return response;
}

/**
 * Format third-party driver digital pass details
 */
function formatDriverPassDetails(regDoc) {
  let response = `🪪 **Sanasa Authorized Driver Pass Details**\n\n`;
  response += `• **Authorized Driver**: **${regDoc.driverDetails.fullName}**\n`;
  response += `• **NIC Number**: \`${regDoc.driverDetails.nicNumber || "On File"}\`\n`;
  response += `• **Contact Phone**: 📞 ${regDoc.driverDetails.phoneNumber}\n`;
  response += `• **Residential Address**: ${regDoc.driverDetails.residentialAddress}\n`;
  response += `• **Policyholder (Owner)**: **${regDoc.policyHolderName}** (NIC: \`${regDoc.policyHolderNic}\`)\n`;
  response += `• **Sanasa Branch**: ${regDoc.branch} Branch\n`;
  response += `• **Pass Reference**: \`${regDoc.requestReference}\`\n`;
  response += `• **Pass Status**: 🟢 **${regDoc.status}**\n\n`;

  const vList = regDoc.selectedVehicles || [];
  response += `🚗 **Authorized Vehicles (${vList.length}):**\n`;
  vList.forEach((v, i) => {
    response += `${i + 1}. **${formatPlate(v.numberPlate)}** — ${v.company || ""} ${v.model || ""} (${v.vehicleType || "Vehicle"})\n`;
  });
  return response;
}

/**
 * Smart domain-specific fallback when Gemini API key is missing, rate-limited, or network fails
 */
function getSmartInsuranceFallback(message = "", userRole = "policy_holder") {
  const q = message.toLowerCase().trim();

  if (q.includes("claim") || q.includes("accident") || q.includes("crash") || q.includes("hit")) {
    return `🚗 **Sanasa Vehicle Accident Claim Steps:**\n\n1. **Ensure Safety**: Turn on hazard lights and ensure all passengers are safe.\n2. **Call 24/7 Hotline**: Immediately dial **011-2303300** or **011-2303301** to report the incident.\n3. **Take Photos**: Capture clear photos of vehicle damage, vehicle numbers, and the accident scene.\n4. **Submit Claim**: In this app, tap **"New Claim"** to lodge your report online.\n5. **Inspection & Estimate**: A Sanasa agent will inspect the vehicle, and you will upload the repair garage estimate.\n6. **Fast Settlement**: Once approved, funds are transferred directly to your bank account.`;
  }

  if (q.includes("document") || q.includes("doc") || q.includes("paper") || q.includes("need")) {
    return `📋 **Required Documents for Vehicle Claims:**\n\n- **Driving License** (both sides of the person driving during accident)\n- **Vehicle Registration Certificate (CR)**\n- **Sanasa Insurance Certificate / e-Policy**\n- **Police Report Copy** (if third-party damage, injury, or dispute occurred)\n- **Official Garage Repair Estimate / Quotation**\n\nYou can upload these anytime via the **Documents** section in the app.`;
  }

  if (q.includes("cover") || q.includes("policy") || q.includes("comprehensive") || q.includes("third party")) {
    return `🛡️ **Sanasa Vehicle Insurance Coverage Options:**\n\n• **Comprehensive Motor Insurance**: Full protection against collision, overturn, own vehicle damage, third-party liability, fire, theft, and natural disasters (flood, storm, cyclone).\n• **Third Party Only**: Mandatory legal cover protecting against liability for third-party injury, death, and property damage.\n• **Additional Benefits**: Airbag replacement, windscreen damage cover without NCB deduction, 24/7 towing, and passenger accident protection.`;
  }

  if (q.includes("hotline") || q.includes("contact") || q.includes("phone") || q.includes("emergency") || q.includes("call")) {
    return `🚨 **Sanasa 24/7 Emergency Contacts:**\n\n• **Accident Hotline**: 011-2303300 / 011-2303301\n• **Customer Support**: 011-2303300\n• **Head Office**: Sanasa Life & General Insurance, No. 340 2/1, R. A. De Mel Mawatha, Colombo 03, Sri Lanka.\n• **Website**: https://sanasainsurance.com`;
  }

  if (q.includes("agent") || q.includes("inspect")) {
    return `👷 **Vehicle Inspection & Agent Support:**\n\nAfter submitting a claim, a Sanasa mobile inspection agent is assigned to your location. The agent inspects component damage, logs odometer and fuel readings, takes official photos, and submits an on-site physical report directly to the branch for rapid review.`;
  }

  // Non-insurance query check
  const nonInsuranceKeywords = [
    "recipe", "cooking", "code", "python", "javascript", "react", "weather",
    "movie", "song", "president", "election", "football", "cricket", "who is",
    "math", "joke", "story", "write an essay"
  ];

  if (nonInsuranceKeywords.some(k => q.includes(k))) {
    return "I am the Sanasa Vehicle Insurance AI Assistant. I can only assist you with Sanasa General Insurance motor and vehicle insurance policies, claims, coverages, accident procedures, and roadside assistance in Sri Lanka. How can I assist you with your vehicle insurance today?";
  }

  return `Hello! I am your **Sanasa Vehicle Insurance AI Assistant**.\n\nI can help you with:\n• Giving claim details if you provide a Claim ID (e.g. \`CLM-0000-0014\`)\n• Checking your registered claims and vehicles\n• Filing vehicle accident claims step-by-step\n• Comprehensive & Third-Party policy details\n• 24/7 roadside emergency hotline (011-2303300)\n\nWhat would you like to know about your vehicle insurance?`;
}

/**
 * POST /api/chat/message
 * Payload: { message: string, history: Array<{ role: "user" | "model", text: string }>, userRole?: string, userNic?: string, userEmail?: string, userName?: string, branch?: string, userBranch?: string }
 */
router.post("/message", async (req, res) => {
  try {
    const {
      message,
      history = [],
      userRole = "policy_holder",
      userNic = "",
      userEmail = "",
      userName = "",
      branch = "",
      userBranch = "",
      thirdPartyData = null
    } = req.body;

    if (!message || typeof message !== "string" || message.trim() === "") {
      return res.status(400).json({ error: "Message is required." });
    }

    const cleanMsg = message.trim();
    const lowerMsg = cleanMsg.toLowerCase();
    const isGuest = userRole === "guest" || userRole === "public" || !userRole;
    const isDriver = userRole === "third_party_driver" || userRole === "driver" || userRole === "third_party";
    const isStaffOrAdmin = userRole === "office_staff" || userRole === "admin";
    const staffBranch = (branch || userBranch || "").trim();

    // ── 0. STRICT PRIVACY GUARDRAIL (SENSITIVE DATA PROTECTION) ──────────────
    if (isAskingSensitiveData(cleanMsg)) {
      return res.json({
        reply: `🔒 **Security & Data Privacy Protection Notice**\n\nConfidential credentials—including user passwords, password hashes, authentication/NFC tokens, security OTPs, API keys, and unmasked bank account numbers—are **strictly protected by Sanasa Security Policies**.\n\nI cannot retrieve, display, or share sensitive credentials under any circumstance.`,
        source: "sensitive_data_protection_guardrail"
      });
    }

    // ── 0.05 CROSS-USER PRIVACY GUARDRAIL FOR POLICYHOLDERS & DRIVERS ────────
    if (!isStaffOrAdmin && !isGuest && isAskingOtherUsersData(cleanMsg)) {
      return res.json({
        reply: `🔒 **Strict Account Privacy Protection**\n\nFor customer data protection and privacy, I can **only** access and display claims, vehicles, and profile records belonging to **your own verified account**.\n\nDetails of other policyholders, other users' claims, or external vehicles are strictly restricted and cannot be accessed.`,
        source: "cross_user_privacy_guardrail"
      });
    }

    // ── 0.1 PRIVACY GUARDRAILS FOR PUBLIC GUEST (HOMEPAGE) ───────────────────
    if (isGuest) {
      const asksPersonal =
        lowerMsg.includes("my claim") ||
        lowerMsg.includes("my claims") ||
        lowerMsg.includes("what are my claim") ||
        lowerMsg.includes("show my claim") ||
        lowerMsg.includes("list my claim") ||
        lowerMsg.includes("my vehicle") ||
        lowerMsg.includes("my vehicles") ||
        lowerMsg.includes("what vehicles") ||
        lowerMsg.includes("my profile") ||
        lowerMsg.includes("my account") ||
        lowerMsg.includes("who am i") ||
        lowerMsg.includes("my info") ||
        lowerMsg.includes("about me") ||
        cleanMsg.match(/\b(\d{9}[vVxX]|\d{12})\b/) ||
        cleanMsg.match(/\b(CLM[-\s]?[0-9a-zA-Z]+(?:[-\s]?[0-9a-zA-Z]+)*)\b/i) ||
        cleanMsg.match(/\b([A-Z]{2,3}[-\s]?\d{4})\b/i);

      if (asksPersonal) {
        return res.json({
          reply: `🔒 **Account Privacy Notice**\n\nFor security and data privacy, personal insurance records (claims, registered vehicles, and personal profiles) are **not accessible on the public homepage**.\n\nPlease **[Log in to your Sanasa Portal](/Login)** to securely view and manage your personal claims, policies, and profile.\n\n*If you have general questions about Sanasa insurance plans, coverage options, required documents, or emergency hotlines, feel free to ask!*`,
          source: "guest_privacy_guardrail"
        });
      }
    }

    // ── 1. Check for Explicit Claim ID in Query (EXACT MATCH + STRICT OWNERSHIP) ─
    const claimMatch = cleanMsg.match(/\b(CLM[-\s]?[0-9a-zA-Z]+(?:[-\s]?[0-9a-zA-Z]+)*)\b/i);
    let matchedClaim = null;

    if (claimMatch && claimMatch[1] && !isGuest) {
      const rawClaimId = claimMatch[1].trim();
      // STRICT EXACT MATCH anchored at both ^ and $ so "CLM-0000-002" NEVER matches "CLM-0000-0021"!
      const escapedClaim = rawClaimId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\s-]+/g, "[-\\s]?");
      const exactClaimRegex = new RegExp("^" + escapedClaim + "$", "i");

      const claimFilter = { claimNumber: exactClaimRegex };

      if (userRole === "policy_holder") {
        const verifiedNic = (userNic || "").trim().toUpperCase();
        if (!verifiedNic) {
          return res.json({
            reply: `🔒 **Account Verification Required**\n\nFor your privacy and security, I can only look up claims when your policyholder account session is verified. Please log in again and retry.`,
            source: "policyholder_unverified_guardrail"
          });
        }
        // Strictly scope DB query to ONLY this logged-in policyholder's own claims!
        claimFilter.userNic = new RegExp(`^${verifiedNic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
      } else if (isDriver) {
        const cleanDriverNic = (userNic || thirdPartyData?.driverNicRaw || "").trim().toUpperCase();
        const cleanDriverName = (userName || thirdPartyData?.driverName || "").trim();
        const allowedPlates = (thirdPartyData?.vehicles || [])
          .map((v) => (v.numberPlate || "").trim().toUpperCase())
          .filter(Boolean);
        const driverOr = [];
        if (cleanDriverNic) {
          driverOr.push({ "submittedByDriver.driverNic": new RegExp(`^${cleanDriverNic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
        }
        if (cleanDriverName) {
          driverOr.push({ "submittedByDriver.driverName": new RegExp(`^${cleanDriverName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
        }
        if (allowedPlates.length > 0) {
          claimFilter.vehiclePlate = { $in: allowedPlates };
        }
        if (driverOr.length > 0) {
          claimFilter.$or = driverOr;
        } else if (allowedPlates.length === 0) {
          return res.json({
            reply: `🔒 **Driver Privacy Protection**\n\nFor security and privacy, you can only view claims linked to your own authorized driver pass.`,
            source: "driver_privacy_guardrail"
          });
        }
      } else if (userRole === "agent") {
        const agentOr = [];
        if (userName && userName.trim()) {
          agentOr.push({ assignedAgent: new RegExp(userName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") });
        }
        if (staffBranch) {
          agentOr.push({ branch: new RegExp(`^${staffBranch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
        }
        if (agentOr.length > 0) {
          claimFilter.$or = agentOr;
        }
      } else if (userRole === "office_staff" && staffBranch) {
        claimFilter.branch = new RegExp(`^${staffBranch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
      }

      matchedClaim = await Claim.findOne(claimFilter);

      const isSimpleClaimQuery =
        cleanMsg.length < 60 ||
        lowerMsg.includes("status") ||
        lowerMsg.includes("detail") ||
        lowerMsg.includes("claim") ||
        lowerMsg.includes("what is") ||
        lowerMsg.includes("show") ||
        lowerMsg.includes("track") ||
        lowerMsg.includes("document");

      if (matchedClaim) {
        if (isSimpleClaimQuery) {
          const reply = formatClaimDetails(matchedClaim);
          return res.json({ reply, source: "database_claim_lookup", claimNumber: matchedClaim.claimNumber });
        }
      } else {
        // Privacy-safe response: NEVER reveal whether another user owns this claim ID!
        return res.json({
          reply: `🔒 **Claim Not Found Under Your Account**\n\nI could not find an exact match for **\`${rawClaimId.toUpperCase()}\`** under your authorized account.\n\n• Please check the exact Claim Number (e.g., \`CLM-0000-0021\` — partial numbers are not matched for privacy).\n• For data protection, I can only display claims registered to **your own account**.`,
          source: "database_claim_not_found_private"
        });
      }
    }

    // ── 2. BRANCH & ADMIN: Agent Inquiries & Workload ────────────────────────
    const agentIdMatch = cleanMsg.match(/\b(AGT[-\s]?\d{3,5})\b/i);
    const asksAboutAgent =
      isStaffOrAdmin &&
      (agentIdMatch ||
        lowerMsg.includes("agent") ||
        lowerMsg.includes("assessor") ||
        lowerMsg.includes("inspectors") ||
        lowerMsg.includes("field officer"));

    if (asksAboutAgent) {
      if (agentIdMatch) {
        const rawAgentId = agentIdMatch[1].replace(/[\s-]/g, "").toUpperCase();
        const normAgentId = new RegExp("^" + rawAgentId.slice(0, 3) + "[- ]?" + rawAgentId.slice(3), "i");
        const agentDoc = await Agent.findOne({ agentId: normAgentId });
        if (agentDoc) {
          const assignedClaims = await Claim.find({ assignedAgent: new RegExp(agentDoc.name, "i") }).sort({ _id: -1 }).limit(10);
          const reply = formatAgentForStaff(agentDoc, assignedClaims);
          return res.json({ reply, source: "database_agent_lookup" });
        }
      }

      // Check for agent name search or agent listing
      if (lowerMsg.includes("list") || lowerMsg.includes("all agent") || lowerMsg.includes("show agent") || lowerMsg.includes("branch agent")) {
        const filter = (userRole === "office_staff" && staffBranch) ? { branch: new RegExp(`^${staffBranch}$`, "i") } : {};
        const agents = await Agent.find(filter).limit(10);
        if (agents && agents.length > 0) {
          let reply = `👷 **Sanasa Field Agents Roster (${agents.length} agent(s)${staffBranch ? ` in ${staffBranch} Branch` : ""}):**\n\n`;
          agents.forEach((a, idx) => {
            reply += `${idx + 1}. **${a.name}** (\`${a.agentId}\`)\n`;
            reply += `   • **Branch**: ${a.branch} | **Status**: **${a.status || "active"}** (${a.availability === "Active" ? "🟢 Active" : "⚪ Offline"})\n`;
            reply += `   • **Contact**: 📞 ${a.phone || "N/A"} | ✉️ ${a.email}\n`;
            reply += `   • **Area**: ${a.city || a.area || "Branch Jurisdiction"}\n\n`;
          });
          reply += `💡 *Type any Agent ID (e.g. \`${agents[0].agentId}\`) to view assigned claim workloads!*`;
          return res.json({ reply, source: "database_agent_list" });
        }
      }

      // Try searching agent by name if words after "agent" exist
      const words = cleanMsg.split(/\s+/);
      const agentIdx = words.findIndex(w => /agent/i.test(w));
      if (agentIdx !== -1 && words[agentIdx + 1] && words[agentIdx + 1].length > 2) {
        const candidateName = words[agentIdx + 1].replace(/[^a-zA-Z]/g, "");
        const agentDoc = await Agent.findOne({ name: new RegExp(candidateName, "i") });
        if (agentDoc) {
          const assignedClaims = await Claim.find({ assignedAgent: new RegExp(agentDoc.name, "i") }).sort({ _id: -1 }).limit(10);
          const reply = formatAgentForStaff(agentDoc, assignedClaims);
          return res.json({ reply, source: "database_agent_name_lookup" });
        }
      }
    }

    // ── 3. BRANCH & ADMIN: Vehicle Number Query ──────────────────────────────
    const plateMatch = cleanMsg.match(/\b([A-Z]{2,3}[-\s]?\d{4}|\d{2,3}[-\s]?\d{4})\b/i);
    const asksAboutVehicle = isStaffOrAdmin && (plateMatch || lowerMsg.includes("vehicle") || lowerMsg.includes("car") || lowerMsg.includes("bike") || lowerMsg.includes("lorry"));

    if (asksAboutVehicle && plateMatch) {
      const rawPlate = plateMatch[1].replace(/[\s-]/g, "").toUpperCase();
      const prefix = rawPlate.slice(0, -4);
      const digits = rawPlate.slice(-4);
      const flexiblePlateRegex = new RegExp(`${prefix}[-\\s]?${digits}`, "i");

      // Search user holding this vehicle
      const userDoc = await User.findOne({
        "vehicles.numberPlate": { $regex: flexiblePlateRegex }
      });

      const vehicleClaims = await Claim.find({
        vehiclePlate: { $regex: flexiblePlateRegex }
      }).sort({ _id: -1 }).limit(10);

      if (userDoc) {
        const cleanMatchedPlate = rawPlate.toLowerCase();
        const matchedVeh = userDoc.vehicles.find(
          v => v.numberPlate.replace(/[\s-]/g, "").toLowerCase() === cleanMatchedPlate
        ) || userDoc.vehicles[0];

        const reply = formatVehicleDetailsForStaff(matchedVeh, userDoc, vehicleClaims);
        return res.json({ reply, source: "database_vehicle_lookup" });
      } else if (vehicleClaims && vehicleClaims.length > 0) {
        const reply = formatClaimDetails(vehicleClaims[0]);
        return res.json({ reply, source: "database_vehicle_claim_lookup" });
      } else if (cleanMsg.length < 30 || lowerMsg.includes("search") || lowerMsg.includes("find")) {
        return res.json({
          reply: `🔍 No registered vehicle or claim record found for Vehicle Number **${formatPlate(rawPlate)}** in our database.`,
          source: "database_vehicle_not_found"
        });
      }
    }

    // ── 4. BRANCH & ADMIN: Policyholder Public Details & Documents ───────────
    const nicMatch = cleanMsg.match(/\b(\d{9}[vVxX]|\d{12})\b/);
    const asksPolicyholder =
      isStaffOrAdmin &&
      (nicMatch ||
        lowerMsg.includes("policyholder") ||
        lowerMsg.includes("policy holder") ||
        lowerMsg.includes("customer") ||
        lowerMsg.includes("user details") ||
        lowerMsg.includes("find user") ||
        lowerMsg.includes("who is"));

    if (asksPolicyholder) {
      if (nicMatch) {
        const cleanNic = nicMatch[1].toUpperCase();
        const userDoc = await User.findOne({ nic: cleanNic });
        if (userDoc) {
          const claimsCount = await Claim.countDocuments({ userNic: cleanNic });
          const reply = formatPolicyholderForStaff(userDoc, claimsCount);
          return res.json({ reply, source: "database_staff_policyholder_nic_lookup" });
        } else {
          return res.json({
            reply: `🔍 No policyholder record found for NIC **${cleanNic}** in the Sanasa registry.`,
            source: "database_staff_policyholder_not_found"
          });
        }
      }

      // Check for Policyholder listing
      if (lowerMsg.includes("list") || lowerMsg.includes("all policyholder") || lowerMsg.includes("show policyholder") || lowerMsg.includes("all customer")) {
        const filter = (userRole === "office_staff" && staffBranch) ? { branch: new RegExp(`^${staffBranch}$`, "i") } : {};
        const users = await User.find(filter).limit(8);
        if (users && users.length > 0) {
          let reply = `👥 **Registered Policyholders (${users.length}${staffBranch ? ` in ${staffBranch} Branch` : ""}):**\n\n`;
          users.forEach((u, idx) => {
            const vCount = Array.isArray(u.vehicles) ? u.vehicles.length : 0;
            reply += `${idx + 1}. **${u.firstName} ${u.lastName}** — NIC: \`${u.nic}\`\n`;
            reply += `   • **Branch**: ${u.branch || "Galle"} | **Contact**: 📞 ${u.mobile || "N/A"} | ✉️ ${u.email || "N/A"}\n`;
            reply += `   • **Vehicles**: **${vCount}** vehicle(s) registered | **Status**: **${u.status || "Active"}**\n\n`;
          });
          reply += `💡 *Type any NIC (e.g. \`${users[0].nic}\`) to view complete public details, vehicles, and document checklist!*`;
          return res.json({ reply, source: "database_staff_policyholder_list" });
        }
      }

      // Check for Name / Email lookup
      const searchWords = cleanMsg.replace(/policyholder|policy holder|customer|find|user|details|who is/gi, "").trim();
      if (searchWords.length >= 3) {
        const userDoc = await User.findOne({
          $or: [
            { firstName: new RegExp(searchWords, "i") },
            { lastName: new RegExp(searchWords, "i") },
            { email: new RegExp(searchWords, "i") }
          ]
        });
        if (userDoc) {
          const claimsCount = await Claim.countDocuments({ userNic: userDoc.nic });
          const reply = formatPolicyholderForStaff(userDoc, claimsCount);
          return res.json({ reply, source: "database_staff_policyholder_name_lookup" });
        }
      }
    }

    // ── 5. BRANCH & ADMIN: Claims Listing / Status ────────────────────────────
    if (isStaffOrAdmin && (lowerMsg.includes("pending claim") || lowerMsg.includes("active claim") || lowerMsg.includes("list claim") || lowerMsg.includes("show claim") || lowerMsg.includes("branch claim"))) {
      const filter = {};
      if (userRole === "office_staff" && staffBranch) {
        filter.branch = new RegExp(`^${staffBranch}$`, "i");
      }
      if (lowerMsg.includes("pending")) {
        filter.status = "Pending";
      } else if (lowerMsg.includes("approved")) {
        filter.status = "Approved";
      }

      const claims = await Claim.find(filter).sort({ _id: -1 }).limit(10);
      if (claims && claims.length > 0) {
        let reply = `📋 **Registered Claims Overview (${claims.length} claim(s)${staffBranch ? ` in ${staffBranch} Branch` : ""}):**\n\n`;
        claims.forEach((c, idx) => {
          const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
          reply += `${idx + 1}. **${c.claimNumber}** — Vehicle: **${formatPlate(c.vehiclePlate)}**\n`;
          reply += `   • **Status**: ${statusEmoji} **${c.status}** (Step ${c.currentStep || 1}/5) | **Priority**: ${c.priority || "Normal"}\n`;
          reply += `   • **Policyholder NIC**: \`${c.userNic}\` | **Assigned Officer**: ${c.assignedAgent || "Unassigned"}\n`;
          reply += `   • **Assessment**: ${formatCurrency(c.amount)} | **Damage**: ${c.damageType}\n\n`;
        });
        reply += `💡 *Type any Claim ID (e.g. \`${claims[0].claimNumber}\`) to view its full report dossier and document verification checklist!*`;
        return res.json({ reply, source: "database_staff_claims_list" });
      }
    }

    // ── 6. POLICYHOLDER: Check for "What are my claims?" ──────────────────────
    const isAskingMyClaims =
      lowerMsg.includes("my claim") ||
      lowerMsg.includes("my claims") ||
      lowerMsg.includes("what are my claim") ||
      lowerMsg.includes("show my claim") ||
      lowerMsg.includes("list my claim") ||
      lowerMsg.includes("all my claim") ||
      lowerMsg.includes("check my claim") ||
      lowerMsg.includes("status of my claim") ||
      lowerMsg.includes("where is my claim") ||
      (lowerMsg.includes("claims") && (lowerMsg.includes("my") || lowerMsg.includes("i have") || lowerMsg.includes("for me")));

    // STRICT POLICYHOLDER IDENTITY: ONLY trust the authenticated session userNic (NEVER an NIC typed in chat!)
    const activeNic = (!isGuest && userRole === "policy_holder") ? (userNic || "").trim().toUpperCase() : "";

    // Block Policyholder from querying ANOTHER person's NIC
    if (!isGuest && userRole === "policy_holder" && nicMatch) {
      const queriedNic = nicMatch[1].trim().toUpperCase();
      if (!activeNic || queriedNic !== activeNic) {
        return res.json({
          reply: `🔒 **Privacy Protection Notice**\n\nFor strict customer data protection, you can only view insurance records linked to **your own verified NIC**.\n\nLooking up another person's NIC (\`${queriedNic}\`) or account details is not permitted.`,
          source: "policyholder_other_nic_guardrail"
        });
      }
    }

    // Block Policyholder from querying ANOTHER person's vehicle plate
    if (!isGuest && userRole === "policy_holder" && plateMatch && activeNic) {
      const queriedPlateClean = plateMatch[1].replace(/[\s-]/g, "").toUpperCase();
      const myUserDoc = await User.findOne({ nic: activeNic }).lean();
      const myPlates = (myUserDoc?.vehicles || []).map((v) =>
        (v.numberPlate || "").replace(/[\s-]/g, "").toUpperCase()
      );
      if (!myPlates.includes(queriedPlateClean)) {
        return res.json({
          reply: `🔒 **Vehicle Privacy Protection Notice**\n\nVehicle **${formatPlate(queriedPlateClean)}** is not registered under your verified policyholder account.\n\nFor data privacy, I can only provide policy, claim, and inspection details for your own registered vehicles.`,
          source: "policyholder_other_vehicle_guardrail"
        });
      }
    }

    if (isAskingMyClaims && !isGuest && userRole === "policy_holder") {
      if (activeNic) {
        const userClaims = await Claim.find({ userNic: activeNic }).sort({ _id: -1 }).limit(10);
        if (userClaims && userClaims.length > 0) {
          const reply = formatUserClaimsList(userClaims, activeNic);
          return res.json({ reply, source: "database_user_claims", count: userClaims.length });
        } else {
          return res.json({
            reply: `📂 I checked our registry for NIC **${activeNic}**, but you currently have **0 active or past claims** on file.\n\nIf you were recently involved in an accident and need to report it, you can tap **"New Claim"** to lodge an official report, or call our 24/7 hotline at **011-2303300**.`,
            source: "database_user_no_claims"
          });
        }
      } else {
        return res.json({
          reply: `To view your registered claims and current claim status, please provide your **National Identity Card (NIC) number** (e.g. \`200012345678\`) or type your **Claim Reference ID** (e.g. \`CLM-0000-0014\`).`,
          source: "nic_prompt"
        });
      }
    }

    // ── 7. POLICYHOLDER: Check for "What are my vehicles?" / "My policies" ───
    const isAskingVehicles =
      lowerMsg.includes("my vehicle") ||
      lowerMsg.includes("my vehicles") ||
      lowerMsg.includes("what vehicles") ||
      lowerMsg.includes("show my vehicle") ||
      lowerMsg.includes("registered vehicle") ||
      lowerMsg.includes("my polic");

    if (isAskingVehicles && !isGuest && userRole === "policy_holder") {
      if (activeNic) {
        const userDoc = await User.findOne({ nic: activeNic });
        if (userDoc && Array.isArray(userDoc.vehicles) && userDoc.vehicles.length > 0) {
          const reply = formatUserVehiclesList(userDoc.vehicles, activeNic);
          return res.json({ reply, source: "database_user_vehicles", count: userDoc.vehicles.length });
        } else {
          return res.json({
            reply: `🚗 No registered insured vehicles were found under NIC **${activeNic}** in our active policyholder database. You can register your vehicles at your local Sanasa branch or contact customer care at 011-2303300.`,
            source: "database_user_no_vehicles"
          });
        }
      } else {
        return res.json({
          reply: `To look up your registered vehicle policies, please provide your **National Identity Card (NIC) number** (e.g. \`200012345678\`).`,
          source: "nic_prompt"
        });
      }
    }

    // ── 8. POLICYHOLDER: Check for Profile & Account Details ───────────────────
    const isAskingUserDetails =
      lowerMsg.includes("my detail") ||
      lowerMsg.includes("user detail") ||
      lowerMsg.includes("my profile") ||
      lowerMsg.includes("my account") ||
      lowerMsg.includes("who am i") ||
      lowerMsg.includes("my info") ||
      lowerMsg.includes("about me");

    if (isAskingUserDetails && !isGuest && userRole === "policy_holder") {
      if (activeNic) {
        const userDoc = await User.findOne({ nic: activeNic });
        if (userDoc) {
          const claimsCount = await Claim.countDocuments({ userNic: activeNic });
          const reply = formatUserDetails(userDoc, claimsCount);
          return res.json({ reply, source: "database_user_details" });
        }
      } else {
        return res.json({
          reply: `To view your registered policyholder profile details, please provide your **NIC number** (e.g. \`200012345678\`).`,
          source: "nic_prompt"
        });
      }
    }

    // ── 9. POLICYHOLDER: Direct NIC Verification ──────────────────────────────
    const isDirectNic =
      nicMatch &&
      !isStaffOrAdmin &&
      (cleanMsg.length < 25 || lowerMsg.startsWith("nic") || lowerMsg.includes("my nic"));

    if (isDirectNic && activeNic && !isGuest) {
      const userClaims = await Claim.find({ userNic: activeNic }).sort({ _id: -1 }).limit(5);
      const userDoc = await User.findOne({ nic: activeNic });

      if (userDoc || (userClaims && userClaims.length > 0)) {
        let reply = `👋 Verified Profile for NIC **${activeNic}**:\n\n`;
        if (userDoc) {
          reply += `• **Policyholder**: **${userDoc.firstName} ${userDoc.lastName}** (${userDoc.branch || "Galle"} Branch)\n`;
          if (userDoc.vehicles && userDoc.vehicles.length > 0) {
            reply += `• **Registered Vehicles**: ${userDoc.vehicles.map(v => `**${formatPlate(v.numberPlate)}** (${v.model || v.company})`).join(", ")}\n`;
          }
        }

        if (userClaims && userClaims.length > 0) {
          reply += `• **Registered Claims**: Found **${userClaims.length}** claim(s):\n`;
          userClaims.forEach(c => {
            const statusEmoji = c.status === "Approved" ? "🟢" : c.status === "Rejected" ? "🔴" : "🔵";
            reply += `   - **${c.claimNumber}** (${formatPlate(c.vehiclePlate)}): ${statusEmoji} **${c.status}** (${formatCurrency(c.amount)})\n`;
          });
          reply += `\n💡 *Type any Claim ID above to see full details or download the PDF report!*`;
        } else {
          reply += `• **Claims**: 0 active or historical claims on record.\n\n💡 *Need to submit an accident claim? Tap **"New Claim"** to lodge an official report.*`;
        }
        return res.json({ reply, source: "database_nic_lookup" });
      }
    }

    // ── 9.1 THIRD-PARTY AUTHORIZED DRIVER INQUIRIES ──────────────────────────
    if (isDriver) {
      const driverNic = (userNic || thirdPartyData?.driverNicRaw || thirdPartyData?.driverNicMasked || "").trim();
      const driverName = (userName || thirdPartyData?.driverName || "").trim();
      const driverRef = (userEmail || thirdPartyData?.reference || "").trim();

      const regDoc = await ThirdPartyRegistration.findOne({
        $or: [
          ...(driverRef ? [{ requestReference: driverRef }] : []),
          ...(driverNic ? [{ "driverDetails.nicNumber": driverNic }] : []),
          ...(driverName ? [{ "driverDetails.fullName": new RegExp(`^${driverName}$`, "i") }] : [])
        ]
      });

      // Compile allowed vehicles list
      const allowedVehicles = (thirdPartyData?.vehicles && thirdPartyData.vehicles.length > 0)
        ? thirdPartyData.vehicles
        : (regDoc?.selectedVehicles || []);
      const allowedPlates = allowedVehicles.map(v => (v.numberPlate || "").trim().toUpperCase()).filter(Boolean);

      // STRICT LIMITATION 1: Querying an unauthorized vehicle plate
      const plateInQuery = cleanMsg.match(/\b([A-Z]{2,3}[-\s]?\d{4}|\d{2,3}[-\s]?\d{4})\b/i);
      if (plateInQuery && allowedPlates.length > 0) {
        const rawQueriedPlate = plateInQuery[1].replace(/[\s-]/g, "").toUpperCase();
        const isAllowedPlate = allowedPlates.some(p => p.replace(/[\s-]/g, "").toUpperCase() === rawQueriedPlate);
        if (!isAllowedPlate) {
          return res.json({
            reply: `🔒 **Driver Access Limitation Notice**\n\nFor security and data privacy, your third-party driver access is strictly limited to your authorized vehicles (${allowedPlates.map(p => `**${formatPlate(p)}**`).join(", ")}).\n\nYou cannot access or query insurance details for vehicle **${formatPlate(rawQueriedPlate)}** as it is not assigned to your driver authorization pass.`,
            source: "driver_unauthorized_vehicle_guardrail"
          });
        }
      }

      // STRICT LIMITATION 2: Querying an external policyholder NIC
      const nicInQuery = cleanMsg.match(/\b(\d{9}[vVxX]|\d{12})\b/);
      if (nicInQuery) {
        const queriedNic = nicInQuery[1].toUpperCase();
        const myNic = (driverNic || "").toUpperCase();
        const myPolicyholderNic = (thirdPartyData?.policyHolderNicMasked || regDoc?.policyHolderNic || "").toUpperCase();
        if (myNic && queriedNic !== myNic && !queriedNic.includes(myPolicyholderNic)) {
          return res.json({
            reply: `🔒 **Driver Access Limitation Notice**\n\nAs an authorized third-party driver, you can only query your own driver pass records and assigned vehicles. Access to external policyholder records or personal details under NIC **${queriedNic}** is strictly restricted under Sanasa data governance policies.`,
            source: "driver_unauthorized_nic_guardrail"
          });
        }
      }

      // A. Driver asks about their claims
      const isAskingDriverClaims =
        lowerMsg.includes("my claim") ||
        lowerMsg.includes("my claims") ||
        lowerMsg.includes("what are my claim") ||
        lowerMsg.includes("show my claim") ||
        lowerMsg.includes("list my claim") ||
        lowerMsg.includes("all my claim") ||
        lowerMsg.includes("check my claim") ||
        lowerMsg.includes("status of my claim") ||
        (lowerMsg.includes("claim") && (lowerMsg.includes("i lodged") || lowerMsg.includes("i submitted") || lowerMsg.includes("for me") || lowerMsg.includes("driver")));

      if (isAskingDriverClaims) {
        let driverClaims = [];
        if (Array.isArray(thirdPartyData?.claims) && thirdPartyData.claims.length > 0) {
          driverClaims = thirdPartyData.claims;
        } else {
          const queryConditions = [];
          if (regDoc) queryConditions.push({ "submittedByDriver.registrationId": regDoc._id });
          if (driverNic) queryConditions.push({ "submittedByDriver.driverNic": driverNic });
          if (driverName) queryConditions.push({ "submittedByDriver.driverName": new RegExp(driverName, "i") });

          driverClaims = queryConditions.length > 0
            ? await Claim.find({ $or: queryConditions }).sort({ _id: -1 }).limit(10)
            : [];
        }

        if (driverClaims && driverClaims.length > 0) {
          const reply = formatDriverClaimsList(driverClaims, driverName || regDoc?.driverDetails?.fullName);
          return res.json({ reply, source: "database_driver_claims", count: driverClaims.length });
        } else {
          return res.json({
            reply: `📂 You currently have **0 active or past claims** lodged under your authorized driver access.\n\nIf you were involved in an accident while operating an authorized vehicle, tap **"New Claim"** on your portal to lodge an official report with damage photos and location coordinates.`,
            source: "database_driver_no_claims"
          });
        }
      }

      // B. Driver asks about authorized vehicles
      const isAskingDriverVehicles =
        lowerMsg.includes("my vehicle") ||
        lowerMsg.includes("my vehicles") ||
        lowerMsg.includes("what vehicle") ||
        lowerMsg.includes("what vehicles") ||
        lowerMsg.includes("show my vehicle") ||
        lowerMsg.includes("authorized vehicle") ||
        lowerMsg.includes("can i drive") ||
        lowerMsg.includes("allowed to drive");

      if (isAskingDriverVehicles) {
        if (allowedVehicles.length > 0) {
          const reply = formatDriverVehiclesList(
            allowedVehicles,
            driverName || regDoc?.driverDetails?.fullName,
            thirdPartyData?.policyHolderName || regDoc?.policyHolderName
          );
          return res.json({ reply, source: "database_driver_vehicles", count: allowedVehicles.length });
        } else {
          return res.json({
            reply: `🚗 No authorized vehicles found for this driver access pass. Please check your digital pass status or contact your sponsoring policyholder.`,
            source: "database_driver_no_vehicles"
          });
        }
      }

      // C. Driver asks about pass / profile / details
      const isAskingDriverPass =
        lowerMsg.includes("my pass") ||
        lowerMsg.includes("my detail") ||
        lowerMsg.includes("my profile") ||
        lowerMsg.includes("who am i") ||
        lowerMsg.includes("my info") ||
        lowerMsg.includes("about me") ||
        lowerMsg.includes("pass detail");

      if (isAskingDriverPass) {
        if (regDoc) {
          const reply = formatDriverPassDetails(regDoc);
          return res.json({ reply, source: "database_driver_pass_details" });
        } else if (thirdPartyData) {
          let reply = `🪪 **Sanasa Authorized Driver Pass Details**\n\n`;
          reply += `• **Authorized Driver**: **${thirdPartyData.driverName || driverName}**\n`;
          reply += `• **NIC Number**: \`${thirdPartyData.driverNicMasked || driverNic || "On File"}\`\n`;
          reply += `• **Contact Phone**: 📞 ${thirdPartyData.driverPhone || "On File"}\n`;
          reply += `• **Residential Address**: ${thirdPartyData.driverAddress || "On File"}\n`;
          reply += `• **Policyholder (Owner)**: **${thirdPartyData.policyHolderName || "Sponsoring Policyholder"}**\n`;
          reply += `• **Sanasa Branch**: ${thirdPartyData.branch || "Head Office"} Branch\n`;
          reply += `• **Pass Reference**: \`${thirdPartyData.reference || driverRef}\`\n`;
          reply += `• **Pass Status**: 🟢 **Active / Verified**\n\n`;
          reply += `🚗 **Authorized Operating Vehicles (${allowedVehicles.length}):**\n`;
          allowedVehicles.forEach((v, i) => {
            reply += `${i + 1}. **${formatPlate(v.numberPlate)}** — ${v.company || ""} ${v.model || ""} (${v.vehicleType || "Vehicle"})\n`;
          });
          return res.json({ reply, source: "database_driver_pass_details" });
        }
      }
    }

    // ── 10. Fallback Knowledge Engine (if Gemini is unavailable) ──────────────
    if (!genAI) {
      console.warn("Gemini API key not configured for chatbot, using built-in Sanasa knowledge engine.");
      const reply = getSmartInsuranceFallback(cleanMsg, userRole);
      return res.json({ reply, source: "knowledge_engine" });
    }

    // ── 11. Build Real-Time Context for Gemini Prompt ─────────────────────────
    let dynamicContext = "";
    if (isGuest) {
      dynamicContext += `\n[ROLE: PUBLIC HOMEPAGE GUEST ASSISTANT]:\n` +
        `You are assisting an anonymous public visitor on the Sanasa General Insurance public website.\n` +
        `- Answer general questions about vehicle insurance policies, comprehensive cover, third-party liability, claim procedures, required documents, and 24/7 accident hotline (011-2303300).\n` +
        `- STRICT PRIVACY RULE: Do NOT disclose or look up any personal customer data, claims, or vehicle records in this public chat. If the user asks for personal records or status, instruct them to log in to the Sanasa Portal.\n`;
    } else if (userRole === "agent") {
      dynamicContext += `\n[ROLE: FIELD AGENT ASSISTANT - ${userName || "Agent"}]:\n` +
        `You are assisting a Sanasa field insurance agent.\n` +
        `- Provide guidance on on-site vehicle inspections, mandatory photo angles, assessing damage severity, checking repair garage quotations, and submitting physical inspection reports.\n`;
    } else if (isStaffOrAdmin) {
      dynamicContext += `\n[ROLE: ${userRole === "admin" ? "ADMINISTRATOR" : "BRANCH STAFF"} OPERATIONS ASSISTANT - ${userName || "Staff"}]:\n` +
        `Branch Jurisdiction: ${staffBranch || "All Branches"}\n` +
        `- You are authorized to provide operational details for policyholders, vehicles, claims, field agents, and document upload statuses.\n` +
        `- STRICT SENSITIVE DATA RULE: Never disclose passwords, password hashes, security OTPs, authentication tokens, or unmasked bank account numbers. Bank account numbers must always be masked to the last 4 digits (••••XXXX).\n`;

      // If query involves a specific user/vehicle/claim, inject sanitized context
      try {
        if (nicMatch) {
          const userDoc = await User.findOne({ nic: nicMatch[1].toUpperCase() });
          if (userDoc) {
            dynamicContext += `\n[POLICYHOLDER RECORD FOR NIC ${userDoc.nic}]:\n`;
            dynamicContext += `Name: ${userDoc.firstName} ${userDoc.lastName} | Phone: ${userDoc.mobile} | Email: ${userDoc.email} | Branch: ${userDoc.branch}\n`;
            dynamicContext += `Status: ${userDoc.status} | Vehicles Count: ${userDoc.vehicles?.length || 0}\n`;
            dynamicContext += `Documents: NIC Front: ${userDoc.documents?.nicFront ? "Yes" : "No"}, NIC Back: ${userDoc.documents?.nicBack ? "Yes" : "No"}, CR: ${userDoc.documents?.vehicleReg ? "Yes" : "No"}, Revenue License: ${userDoc.documents?.revenueLicense ? "Yes" : "No"}\n`;
          }
        }
        if (plateMatch) {
          const rawPlate = plateMatch[1].replace(/[\s-]/g, "").toUpperCase();
          const userWithVeh = await User.findOne({ "vehicles.numberPlate": new RegExp(rawPlate, "i") });
          if (userWithVeh) {
            const v = userWithVeh.vehicles.find(x => x.numberPlate.replace(/[\s-]/g, "").toUpperCase() === rawPlate) || userWithVeh.vehicles[0];
            dynamicContext += `\n[VEHICLE RECORD FOR ${v.numberPlate}]:\n`;
            dynamicContext += `Make/Model: ${v.company} ${v.model} (${v.year}) | Type: ${v.vehicleType} | Policy: ${v.policyNumber} | Status: ${v.status}\n`;
            dynamicContext += `Owner: ${userWithVeh.firstName} ${userWithVeh.lastName} (NIC: ${userWithVeh.nic}, Phone: ${userWithVeh.mobile})\n`;
          }
        }
      } catch (e) {
        console.warn("Staff context fetch error:", e.message);
      }
    } else if (userRole === "policy_holder" && activeNic) {
      try {
        const userClaims = await Claim.find({ userNic: activeNic }).sort({ _id: -1 }).limit(5);
        const userDoc = await User.findOne({ nic: activeNic });
        dynamicContext += `\n[VERIFIED DATABASE CONTEXT FOR LOGGED-IN POLICYHOLDER]:\n`;
        dynamicContext += `User NIC: ${activeNic}\n`;
        dynamicContext += `STRICT ACCOUNT PRIVACY RULE: You may ONLY discuss this logged-in policyholder's own vehicles, claims, and profile shown below. NEVER reveal, guess, or confirm any details about other users, other NICs, other vehicles, or other claim numbers.\n`;
        if (userDoc) {
          dynamicContext += `Name: ${userDoc.firstName || ""} ${userDoc.lastName || ""}\n`;
          if (userDoc.vehicles && userDoc.vehicles.length > 0) {
            dynamicContext += `Insured Vehicles: ${userDoc.vehicles.map(v => `${v.numberPlate} (${v.company} ${v.model}, Policy: ${v.policyNumber})`).join(", ")}\n`;
          }
        }
        if (userClaims && userClaims.length > 0) {
          dynamicContext += `User Registered Claims (${userClaims.length}):\n`;
          userClaims.forEach(c => {
            dynamicContext += `- Claim ${c.claimNumber}: Vehicle Number ${c.vehiclePlate}, Status: ${c.status}, Step: ${c.currentStep}/5, Amount: ${c.amount ? `Rs. ${c.amount}` : "Under review"}, Date: ${c.incidentDate}\n`;
          });
        } else {
          dynamicContext += `User has 0 claims on file.\n`;
        }
      } catch (dbErr) {
        console.warn("Context fetch error:", dbErr.message);
      }
    } else if (isDriver) {
      const allowedPlates = (thirdPartyData?.vehicles || []).map(v => v.numberPlate).filter(Boolean);
      dynamicContext += `\n[ROLE: THIRD-PARTY AUTHORIZED DRIVER ASSISTANT - ${userName || "Driver"}]:\n`;
      dynamicContext += `Driver Name: ${userName || "Authorized Driver"} | Masked NIC: ${userNic || "On File"} | Pass Reference: ${userEmail || "On File"}\n`;
      dynamicContext += `Sponsoring Policyholder: ${thirdPartyData?.policyHolderName || "Vehicle Owner"} | Branch: ${branch || thirdPartyData?.branch || "Head Office"}\n`;
      dynamicContext += `Authorized Operating Vehicles ONLY: ${allowedPlates.length > 0 ? allowedPlates.join(", ") : "Assigned Vehicles"}\n`;
      dynamicContext += `Driver Lodged Claims Count: ${Array.isArray(thirdPartyData?.claims) ? thirdPartyData.claims.length : 0}\n`;
      dynamicContext += `\nCRITICAL SECURITY & DATA SCOPE LIMITATIONS FOR THIRD-PARTY DRIVER:\n`;
      dynamicContext += `1. The user is an authorized third-party driver, NOT a policyholder or staff member.\n`;
      dynamicContext += `2. You may ONLY answer questions regarding this driver's authorized operating vehicles, claims submitted by this driver, digital pass validity, accident reporting steps, and 24/7 Sanasa emergency roadside assistance (011-2303300).\n`;
      dynamicContext += `3. STRICT DATA PRIVACY: Under no circumstance disclose details of unauthorized vehicles, other policyholders' private profiles, or internal records. If asked, politely refuse stating driver authorization scope limitations.\n`;
    }

    if (matchedClaim && !isGuest) {
      dynamicContext += `\n[SPECIFIC CLAIM LOOKUP RECORD FOR ${matchedClaim.claimNumber}]:\n`;
      dynamicContext += `Claim Number: ${matchedClaim.claimNumber}\n`;
      dynamicContext += `Status: ${matchedClaim.status} (Step ${matchedClaim.currentStep || 1} of 5)\n`;
      dynamicContext += `Vehicle Number: ${matchedClaim.vehiclePlate}\n`;
      dynamicContext += `Amount: ${matchedClaim.amount ? `Rs. ${matchedClaim.amount}` : "Under review"}\n`;
      dynamicContext += `Incident Date: ${matchedClaim.incidentDate} ${matchedClaim.incidentTime || ""}\n`;
      dynamicContext += `Location: ${matchedClaim.location || ""}\n`;
      dynamicContext += `Damage Type: ${matchedClaim.damageType || ""}\n`;
      dynamicContext += `Branch: ${matchedClaim.branch || "Galle"}\n`;
      dynamicContext += `Assigned Officer: ${matchedClaim.assignedAgent || "Branch Officer"}\n`;
    }

    const fullSystemInstruction = SYSTEM_INSTRUCTION + dynamicContext;

    // ── 6. Clean and Format History for Gemini Chat ──────────────────────────
    const formattedHistory = [];
    for (const item of (history || []).slice(-10)) {
      const text = item.text || (item.parts && item.parts[0]?.text) || "";
      if (text) {
        const role = item.role === "user" ? "user" : "model";
        if (formattedHistory.length === 0 && role === "model") continue;
        if (formattedHistory.length > 0 && formattedHistory[formattedHistory.length - 1].role === role) continue;
        formattedHistory.push({
          role,
          parts: [{ text: String(text) }]
        });
      }
    }
    if (formattedHistory.length > 0 && formattedHistory[formattedHistory.length - 1].role === "user") {
      formattedHistory.pop();
    }

    const modelCandidates = [
      "gemini-3.5-flash",
      "gemini-3.8-flash",
      "gemini-flash-latest",
      "gemini-3.1-flash-lite"
    ];

    for (const modelName of modelCandidates) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: fullSystemInstruction
        });

        const chat = model.startChat({
          history: formattedHistory,
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 700,
          }
        });

        const result = await chat.sendMessage(cleanMsg);
        const response = await result.response;
        const replyText = response.text();

        if (replyText && replyText.trim()) {
          return res.json({
            reply: replyText.trim(),
            source: "gemini",
            model: modelName
          });
        }
      } catch (err) {
        console.warn(`Gemini Chat model ${modelName} error:`, err.message);
      }
    }

    // Fallback if all models were rate-limited or failed
    const fallbackReply = getSmartInsuranceFallback(cleanMsg, userRole);
    return res.json({ reply: fallbackReply, source: "fallback_engine" });
  } catch (err) {
    console.error("AI Chat message error:", err);
    res.status(500).json({
      error: "Failed to process chat message.",
      reply: "We are currently experiencing a connection issue with Sanasa AI. Please dial 011-2303300 for 24/7 Sanasa Vehicle Insurance customer assistance."
    });
  }
});

export default router;
