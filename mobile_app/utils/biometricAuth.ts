import * as LocalAuthentication from "expo-local-authentication";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

export const BIOMETRIC_ENABLED_KEY = "@sanasa_biometric_enabled";
export const BIOMETRIC_FACE_ENABLED_KEY = "@sanasa_biometric_face_enabled";
export const BIOMETRIC_FINGERPRINT_ENABLED_KEY = "@sanasa_biometric_fingerprint_enabled";
export const BIOMETRIC_CREDENTIALS_KEY = "@sanasa_biometric_credentials";

export type BiometricMethod = "face" | "fingerprint";

export interface BiometricPreferences {
  faceEnabled: boolean;
  fingerprintEnabled: boolean;
}

export interface BiometricCredentials {
  role: "policy_holder" | "insurance_agent";
  loginId: string; // NIC or Email
  password?: string;
  displayName: string;
  userData: any;
  savedAt: string;
}

export interface BiometricCapability {
  available: boolean;
  enrolled: boolean;
  hasFace: boolean;
  hasFingerprint: boolean;
  type: "face" | "fingerprint" | "iris" | "multiple" | "none";
  label: string;
  iconName: "finger-print-outline" | "scan-outline" | "shield-checkmark-outline";
  details: string;
}

/**
 * Detect device biometric hardware capabilities (Face Unlock vs Fingerprint)
 */
export async function getBiometricCapabilities(): Promise<BiometricCapability> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    if (!hasHardware) {
      return {
        available: false,
        enrolled: false,
        hasFace: false,
        hasFingerprint: false,
        type: "none",
        label: "Biometrics Not Supported",
        iconName: "finger-print-outline",
        details: "This device does not have biometric hardware sensors.",
      };
    }

    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    const supportedTypes = await LocalAuthentication.supportedAuthenticationTypesAsync();

    const hasFace = supportedTypes.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    const hasFingerprint = supportedTypes.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const hasIris = supportedTypes.includes(LocalAuthentication.AuthenticationType.IRIS);

    let type: "face" | "fingerprint" | "iris" | "multiple" | "none" = "none";
    let label = "Biometric Unlock";
    let iconName: "finger-print-outline" | "scan-outline" | "shield-checkmark-outline" = "finger-print-outline";

    if (hasFace && hasFingerprint) {
      type = "multiple";
      label = Platform.OS === "ios" ? "Face ID & Touch ID" : "Face & Fingerprint Unlock";
      iconName = "scan-outline";
    } else if (hasFace) {
      type = "face";
      label = Platform.OS === "ios" ? "Face ID" : "Face Unlock";
      iconName = "scan-outline";
    } else if (hasFingerprint) {
      type = "fingerprint";
      label = Platform.OS === "ios" ? "Touch ID" : "Fingerprint Unlock";
      iconName = "finger-print-outline";
    } else if (hasIris) {
      type = "iris";
      label = "Iris Scanner";
      iconName = "scan-outline";
    } else {
      type = "multiple";
      label = "Device Biometrics";
      iconName = "shield-checkmark-outline";
    }

    return {
      available: true,
      enrolled: isEnrolled,
      hasFace,
      hasFingerprint,
      type,
      label,
      iconName,
      details: isEnrolled
        ? `Device supports ${label}. Ready for secure instant login.`
        : `Biometrics hardware found, but no fingerprints or face profiles enrolled on device.`,
    };
  } catch (err) {
    console.warn("Error checking biometric capabilities:", err);
    return {
      available: false,
      enrolled: false,
      hasFace: false,
      hasFingerprint: false,
      type: "none",
      label: "Biometric Authentication",
      iconName: "finger-print-outline",
      details: "Could not inspect biometric hardware.",
    };
  }
}

/**
 * Prompt OS biometric dialog (Face Unlock / Fingerprint)
 * - "fingerprint": uses Class 3 strong biometrics on Android so weak 2D face unlock is bypassed
 * - "face": uses weak/standard biometrics so Android Face Unlock & iOS Face ID activate automatically
 */
export async function authenticateWithBiometrics(
  promptMessage: string = "Verify your identity to log in to SANASA",
  cancelLabel: string = "Login with Password",
  preferredMethod: BiometricMethod | "auto" = "auto"
): Promise<{ success: boolean; error?: string; canceled?: boolean; method?: BiometricMethod | "auto" }> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    if (!hasHardware) {
      return { success: false, error: "Biometric hardware is not available on this device.", method: preferredMethod };
    }

    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    if (!isEnrolled) {
      return {
        success: false,
        error: "No biometrics (fingerprints or face data) enrolled in device settings.",
        method: preferredMethod,
      };
    }

    const authOptions: LocalAuthentication.LocalAuthenticationOptions = {
      promptMessage,
      fallbackLabel: cancelLabel,
      cancelLabel,
      disableDeviceFallback: true,
      ...(Platform.OS === "android"
        ? {
            biometricsSecurityLevel: preferredMethod === "fingerprint" ? "strong" : "weak",
          }
        : {}),
    };

    const result = await LocalAuthentication.authenticateAsync(authOptions);

    if (result.success) {
      return { success: true, method: preferredMethod };
    } else {
      const isCanceled =
        result.error === "user_cancel" ||
        result.error === "user_fallback" ||
        result.error === "system_cancel";
      return {
        success: false,
        canceled: isCanceled,
        error: isCanceled ? "Authentication canceled" : result.warning || "Biometric check failed",
        method: preferredMethod,
      };
    }
  } catch (err: any) {
    console.error("Biometric prompt error:", err);
    return { success: false, error: err?.message || "Biometric verification error", method: preferredMethod };
  }
}

/**
 * Read separate Face Unlock and Fingerprint Unlock preferences
 */
export async function getBiometricPreferences(): Promise<BiometricPreferences> {
  try {
    const [faceVal, fingerVal, legacyVal] = await Promise.all([
      AsyncStorage.getItem(BIOMETRIC_FACE_ENABLED_KEY),
      AsyncStorage.getItem(BIOMETRIC_FINGERPRINT_ENABLED_KEY),
      AsyncStorage.getItem(BIOMETRIC_ENABLED_KEY),
    ]);

    // If user already set individual preferences, respect them strictly
    if (faceVal !== null || fingerVal !== null) {
      return {
        faceEnabled: faceVal === "true",
        fingerprintEnabled: fingerVal === "true",
      };
    }

    // Backward-compatibility migration for users who enabled the old single switch
    if (legacyVal === "true") {
      const caps = await getBiometricCapabilities();
      return {
        faceEnabled: caps.hasFace,
        fingerprintEnabled: caps.hasFingerprint || !caps.hasFace,
      };
    }

    return { faceEnabled: false, fingerprintEnabled: false };
  } catch {
    return { faceEnabled: false, fingerprintEnabled: false };
  }
}

/**
 * Update an individual biometric preference (Face Unlock or Fingerprint Unlock)
 */
export async function setBiometricPreference(
  method: BiometricMethod,
  enabled: boolean
): Promise<BiometricPreferences> {
  try {
    const current = await getBiometricPreferences();
    const next: BiometricPreferences = {
      faceEnabled: method === "face" ? enabled : current.faceEnabled,
      fingerprintEnabled: method === "fingerprint" ? enabled : current.fingerprintEnabled,
    };

    await Promise.all([
      AsyncStorage.setItem(BIOMETRIC_FACE_ENABLED_KEY, next.faceEnabled ? "true" : "false"),
      AsyncStorage.setItem(BIOMETRIC_FINGERPRINT_ENABLED_KEY, next.fingerprintEnabled ? "true" : "false"),
      AsyncStorage.setItem(
        BIOMETRIC_ENABLED_KEY,
        next.faceEnabled || next.fingerprintEnabled ? "true" : "false"
      ),
    ]);

    // If both are turned off, clear saved biometric credentials
    if (!next.faceEnabled && !next.fingerprintEnabled) {
      await AsyncStorage.removeItem(BIOMETRIC_CREDENTIALS_KEY);
    }

    return next;
  } catch (e) {
    console.warn("Error updating biometric preference:", e);
    return { faceEnabled: false, fingerprintEnabled: false };
  }
}

/**
 * Check if ANY biometric login method (Face OR Fingerprint) is enabled
 */
export async function isBiometricLoginEnabled(): Promise<boolean> {
  const prefs = await getBiometricPreferences();
  return prefs.faceEnabled || prefs.fingerprintEnabled;
}

/**
 * Enable or disable biometric login (legacy helper)
 */
export async function setBiometricLoginEnabled(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(BIOMETRIC_ENABLED_KEY, enabled ? "true" : "false");
    if (!enabled) {
      await AsyncStorage.setItem(BIOMETRIC_FACE_ENABLED_KEY, "false");
      await AsyncStorage.setItem(BIOMETRIC_FINGERPRINT_ENABLED_KEY, "false");
    }
  } catch (e) {
    console.warn("Error setting biometric enabled flag:", e);
  }
}

/**
 * Save user credentials and role for biometric fast-login
 */
export async function saveBiometricCredentials(
  creds: BiometricCredentials,
  method?: BiometricMethod
): Promise<void> {
  try {
    await AsyncStorage.setItem(BIOMETRIC_CREDENTIALS_KEY, JSON.stringify(creds));
    await AsyncStorage.setItem(BIOMETRIC_ENABLED_KEY, "true");
    if (method) {
      await setBiometricPreference(method, true);
    }
  } catch (e) {
    console.warn("Error saving biometric credentials:", e);
  }
}

/**
 * Retrieve saved user credentials for biometric fast-login
 */
export async function getBiometricCredentials(): Promise<BiometricCredentials | null> {
  try {
    const data = await AsyncStorage.getItem(BIOMETRIC_CREDENTIALS_KEY);
    if (!data) return null;
    return JSON.parse(data) as BiometricCredentials;
  } catch (e) {
    console.warn("Error reading biometric credentials:", e);
    return null;
  }
}

/**
 * Clear all saved biometric credentials and preferences
 */
export async function clearBiometricCredentials(): Promise<void> {
  try {
    await Promise.all([
      AsyncStorage.removeItem(BIOMETRIC_CREDENTIALS_KEY),
      AsyncStorage.setItem(BIOMETRIC_ENABLED_KEY, "false"),
      AsyncStorage.setItem(BIOMETRIC_FACE_ENABLED_KEY, "false"),
      AsyncStorage.setItem(BIOMETRIC_FINGERPRINT_ENABLED_KEY, "false"),
    ]);
  } catch (e) {
    console.warn("Error clearing biometric credentials:", e);
  }
}
