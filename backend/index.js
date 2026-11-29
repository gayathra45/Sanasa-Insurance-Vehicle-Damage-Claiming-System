import dotenv from "dotenv";
dotenv.config({ override: true }); // Reloads updated .env with new TextBee API key
import dns from "dns";
dns.setServers(["8.8.8.8", "8.8.4.4"]);

import express from "express";
import compression from "compression";
import mongoose from "mongoose";
import path from "path";
import fs from "fs";
import cors from "cors";
import signupRouter from "./src/routes/signup.routes.js";
import myClaimsRouter from "./src/routes/my_claims.routes.js";
import newClaimRouter, { ensurePhotoHashesIndexed } from "./src/routes/new_claim.routes.js";
import myVehiclesRouter from "./src/routes/my_vehicles.routes.js";
import adminRouter from "./src/routes/admin.routes.js";
import officeStaffRouter from "./src/routes/office_staff.routes.js";
import agentRouter from "./src/routes/agent.routes.js";
import authRouter from "./src/routes/auth.routes.js";
import translateRouter from "./src/routes/translate.routes.js";
import chatRouter from "./src/routes/chat.routes.js";
import claimReportRouter from "./src/routes/claim_report.routes.js";
import renewalRouter from "./src/routes/renewal.routes.js";
import http from "http";
import claimChatRouter from "./src/routes/claim_chat.routes.js";
import notificationsRouter from "./src/routes/notifications.routes.js";
import smsRouter from "./src/routes/sms.routes.js";
import thirdPartyRouter from "./src/routes/third_party.routes.js";
import backupRouter from "./src/routes/backup.routes.js";
import inspectionRouter from "./src/routes/inspection.routes.js";
import nfcCardRouter from "./src/routes/nfc_card.routes.js";
import { initBackupScheduler } from "./src/services/backup.service.js";
import { initSocketServer } from "./src/utils/socket.js";
import { initExpirationWorker } from "./src/services/expirationWorker.js";




const app = express();
const __dirname = path.resolve();

app.use(cors());

// Enable Gzip/Deflate compression for all JSON and API responses (>1KB) to cut payload sizes by ~70-85%
app.use(compression({ threshold: 1024 }));

// Serve local uploads BEFORE no-store middleware so browsers cache uploaded images/files for 7 days
const localUploadsDir = process.env.UPLOADS_DIR || (fs.existsSync("C:\\Users\\oshit\\Downloads\\ui") ? "C:\\Users\\oshit\\Downloads\\ui" : path.join(__dirname, "uploads"));
if (!fs.existsSync(localUploadsDir)) {
  fs.mkdirSync(localUploadsDir, { recursive: true });
}
app.use("/uploads", express.static(localUploadsDir, { maxAge: "7d", etag: true }));

// No-cache middleware for dynamic API routes to prevent stale GET responses
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

// Increase payload size limit to support base64 image uploads and preserve rawBody for webhook HMAC verification
app.use(express.json({
  limit: "50mb",
  verify: (req, res, buf) => {
    if (buf && buf.length > 0) {
      req.rawBody = buf.toString("utf8");
    }
  }
}));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Lightweight server & database health check endpoint for monitoring & uptime pinging
app.get(["/health", "/api/health"], (req, res) => {
  const isDbConnected = mongoose.connection.readyState === 1;
  res.status(isDbConnected ? 200 : 503).json({
    status: isDbConnected ? "ok" : "degraded",
    service: "SANASA General Insurance API",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: isDbConnected ? "connected" : "disconnected",
  });
});

app.use("/api/signup", signupRouter);
app.use("/api/policy-holder", myClaimsRouter);
app.use("/api/policy-holder", newClaimRouter);
app.use("/api/policy-holder", myVehiclesRouter);
app.use("/api/admin", adminRouter);
app.use("/api/office-staff", officeStaffRouter);
app.use("/api/agent", agentRouter);
app.use("/api/auth", authRouter);
app.use("/api/translate", translateRouter);
app.use("/api/chat", chatRouter);
app.use("/api/claims", claimReportRouter);
app.use("/api/renewals", renewalRouter);
app.use("/api/claim-chat", claimChatRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/sms", smsRouter);
app.use("/api/third-party", thirdPartyRouter);
app.use("/api/admin/backups", backupRouter);
app.use("/api/inspection", inspectionRouter);
app.use("/api/nfc-card", nfcCardRouter);



/*  SERVER START */

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    console.log("Connecting to MongoDB...");
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 30000,
      maxPoolSize: 10,
      minPoolSize: 2,
      socketTimeoutMS: 45000
    });
    console.log("✅ MongoDB Connected");

    // Initialize daily auto-backup scheduler
    try {
      initBackupScheduler();
    } catch (schedErr) {
      console.warn("Backup scheduler initialization error:", schedErr.message);
    }

    // Initialize auto-expiration background worker for NFC cards and driver authorizations
    try {
      initExpirationWorker();
    } catch (expErr) {
      console.warn("Expiration worker initialization error:", expErr.message);
    }

    // Index historical photos in background once DB is connected
    ensurePhotoHashesIndexed().catch((err) => {
      console.warn("Photo hash indexing error:", err.message);
    });

    const httpServer = http.createServer(app);
    initSocketServer(httpServer);

    httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`🚀 Server with Socket.IO running on port ${PORT}`);
    });

    httpServer.on("error", (err) => {
      console.error("❌ Server listen error:", err.message);
    });
  } catch (error) {
    console.error("❌ Server error:", error.message);
    process.exit(1);
  }
};

startServer();
// Server initialization active
