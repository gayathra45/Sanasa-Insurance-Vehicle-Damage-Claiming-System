import React, { useEffect, useRef, useState } from "react";
import {
  StyleSheet,
  View,
  Text,
  Animated,
  Easing,
  Image,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import {
  authenticateWithBiometrics,
  getBiometricCapabilities,
  getBiometricCredentials,
  getBiometricPreferences,
  BiometricCredentials,
  BiometricMethod,
  BiometricPreferences,
} from "../utils/biometricAuth";

export default function Index() {
  const logoScale = useRef(new Animated.Value(0.92)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const textOpacity = useRef(new Animated.Value(0)).current;
  const textTranslateY = useRef(new Animated.Value(6)).current;
  const breatheAnim = useRef(new Animated.Value(1)).current;

  const [biometricLockActive, setBiometricLockActive] = useState(false);
  const [savedCreds, setSavedCreds] = useState<BiometricCredentials | null>(null);
  const [bioPrefs, setBioPrefs] = useState<BiometricPreferences>({
    faceEnabled: false,
    fingerprintEnabled: false,
  });
  const [activeAuthMethod, setActiveAuthMethod] = useState<BiometricMethod | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const openPasswordLogin = () => {
    router.replace("/login/page");
  };

  const completeBiometricSession = async (creds: BiometricCredentials) => {
    if (creds.role === "policy_holder") {
      await AsyncStorage.setItem("logged_in_user", JSON.stringify(creds.userData));
      router.replace("/PolicyHolder/page");
      return;
    }
    if (creds.role === "insurance_agent") {
      await AsyncStorage.setItem("logged_in_agent", JSON.stringify(creds.userData));
      router.replace("/Agent/Dashboard/page");
      return;
    }
    router.replace("/login/page");
  };

  /**
   * Run a single biometric method ("face" or "fingerprint")
   */
  const runSingleBiometric = async (
    creds: BiometricCredentials,
    method: BiometricMethod,
    fallbackToFingerprint: boolean = false
  ) => {
    setActiveAuthMethod(method);
    setAuthError(null);

    const promptText =
      method === "face"
        ? Platform.OS === "ios"
          ? "Face ID — Look at camera to unlock SClaim Go"
          : "Face Unlock — Look at camera to unlock SClaim Go"
        : Platform.OS === "ios"
        ? "Touch ID — Scan your fingerprint to unlock SClaim Go"
        : "Fingerprint — Touch sensor to unlock SClaim Go";

    const cancelText =
      method === "face" && fallbackToFingerprint
        ? "Use Fingerprint"
        : "Login with Password";

    try {
      const result = await authenticateWithBiometrics(promptText, cancelText, method);

      if (result.success) {
        await completeBiometricSession(creds);
        return;
      }

      // If both Face Unlock and Fingerprint are enabled, automatically fall back to Fingerprint after Face Unlock
      if (method === "face" && fallbackToFingerprint) {
        setActiveAuthMethod("fingerprint");
        const fingerResult = await authenticateWithBiometrics(
          Platform.OS === "ios"
            ? "Touch ID — Scan your fingerprint to unlock SClaim Go"
            : "Fingerprint — Touch sensor to unlock SClaim Go",
          "Login with Password",
          "fingerprint"
        );
        if (fingerResult.success) {
          await completeBiometricSession(creds);
          return;
        }
        if (fingerResult.error && !fingerResult.canceled) {
          setAuthError(fingerResult.error);
        }
        return;
      }

      if (result.error && !result.canceled) {
        setAuthError(result.error);
      }
    } catch (err: any) {
      setAuthError(
        err?.message || "Biometric verification failed. Please try again or login with password."
      );
    } finally {
      setActiveAuthMethod(null);
    }
  };

  useEffect(() => {
    // 1. Smooth entrance animation (0.92 -> 1.0 with subtle fade-in)
    Animated.parallel([
      Animated.timing(logoOpacity, {
        toValue: 1,
        duration: 700,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.spring(logoScale, {
        toValue: 1,
        friction: 8,
        tension: 40,
        useNativeDriver: true,
      }),
      Animated.timing(textOpacity, {
        toValue: 1,
        duration: 600,
        delay: 300,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(textTranslateY, {
        toValue: 0,
        duration: 600,
        delay: 300,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(() => {
      // 2. Continuous subtle, gentle breathing motion (1.0 -> 1.03)
      Animated.loop(
        Animated.sequence([
          Animated.timing(breatheAnim, {
            toValue: 1.03,
            duration: 1800,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(breatheAnim, {
            toValue: 1,
            duration: 1800,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      ).start();
    });

    // 3. Always require authentication on app open:
    //    - Both enabled: automatically try Face Unlock first, then Fingerprint
    //    - Only Face enabled: Face Unlock + Login with Password
    //    - Only Fingerprint enabled: Fingerprint + Login with Password
    //    - Neither enabled: always open Login screen (username/email + password)
    const timer = setTimeout(async () => {
      try {
        const [prefs, creds, caps] = await Promise.all([
          getBiometricPreferences(),
          getBiometricCredentials(),
          getBiometricCapabilities(),
        ]);

        const anyEnabled = prefs.faceEnabled || prefs.fingerprintEnabled;

        if (anyEnabled && creds && caps.available && caps.enrolled) {
          setSavedCreds(creds);
          setBioPrefs(prefs);
          setBiometricLockActive(true);

          if (prefs.faceEnabled && prefs.fingerprintEnabled) {
            // Both enabled -> Priority 1: Face Unlock, then automatic fallback to Fingerprint
            await runSingleBiometric(creds, "face", true);
          } else if (prefs.faceEnabled) {
            // Only Face Unlock enabled
            await runSingleBiometric(creds, "face", false);
          } else {
            // Only Fingerprint enabled
            await runSingleBiometric(creds, "fingerprint", false);
          }
          return;
        }

        // No biometric method enabled -> always require password login
        router.replace("/login/page");
      } catch {
        router.replace("/login/page");
      }
    }, 1100);

    return () => clearTimeout(timer);
  }, [logoOpacity, logoScale, textOpacity, textTranslateY, breatheAnim]);

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <LinearGradient
        colors={["#051422", "#0A1E2E", "#0D263D"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {/* Main Minimalist Centerpiece */}
      <View style={styles.centerContainer}>
        {/* Animated Sanasa Emblem */}
        <Animated.View
          style={[
            styles.emblemContainer,
            {
              opacity: logoOpacity,
              transform: [{ scale: Animated.multiply(logoScale, breatheAnim) }],
            },
          ]}
        >
          <Image
            source={require("../assets/images/logo icon.png")}
            style={styles.emblemImage}
            resizeMode="contain"
          />
        </Animated.View>

        {/* Minimalist Understated Brand Typography */}
        <Animated.View
          style={[
            styles.textContainer,
            {
              opacity: textOpacity,
              transform: [{ translateY: textTranslateY }],
            },
          ]}
        >
          <Text style={styles.brandTitle}>SANASA INSURANCE</Text>
        </Animated.View>

        {/* Biometric Unlock & Login with Password Controls */}
        {biometricLockActive && savedCreds && (
          <View style={styles.lockSection}>
            <Text style={styles.welcomeBackText}>
              Welcome back, {savedCreds.displayName}
            </Text>
            <Text style={styles.lockHintText}>
              {bioPrefs.faceEnabled && bioPrefs.fingerprintEnabled
                ? "Face Unlock is tried first, followed by Fingerprint"
                : bioPrefs.faceEnabled
                ? "Verify with Face Unlock to continue"
                : "Verify with Fingerprint to continue"}
            </Text>

            {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

            {/* Face Unlock Button (shown only if Face Unlock is enabled) */}
            {bioPrefs.faceEnabled && (
              <TouchableOpacity
                style={styles.biometricBtn}
                activeOpacity={0.85}
                disabled={activeAuthMethod !== null}
                onPress={() => runSingleBiometric(savedCreds, "face", false)}
              >
                {activeAuthMethod === "face" ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="scan-outline" size={21} color="#FFFFFF" />
                )}
                <Text style={styles.biometricBtnText}>
                  {activeAuthMethod === "face"
                    ? "Scanning Face..."
                    : Platform.OS === "ios"
                    ? "Unlock with Face ID"
                    : "Unlock with Face Unlock"}
                </Text>
              </TouchableOpacity>
            )}

            {/* Fingerprint Button (shown only if Fingerprint is enabled) */}
            {bioPrefs.fingerprintEnabled && (
              <TouchableOpacity
                style={[
                  bioPrefs.faceEnabled ? styles.secondaryBioBtn : styles.biometricBtn,
                ]}
                activeOpacity={0.85}
                disabled={activeAuthMethod !== null}
                onPress={() => runSingleBiometric(savedCreds, "fingerprint", false)}
              >
                {activeAuthMethod === "fingerprint" ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="finger-print" size={21} color="#FFFFFF" />
                )}
                <Text style={styles.biometricBtnText}>
                  {activeAuthMethod === "fingerprint"
                    ? "Scanning Fingerprint..."
                    : Platform.OS === "ios"
                    ? "Unlock with Touch ID"
                    : "Unlock with Fingerprint"}
                </Text>
              </TouchableOpacity>
            )}

            {/* Always show Login with Password underneath */}
            <TouchableOpacity
              style={styles.passwordBtn}
              activeOpacity={0.8}
              onPress={openPasswordLogin}
            >
              <Ionicons name="key-outline" size={18} color="#7DD3FC" />
              <Text style={styles.passwordBtnText}>Login with Password</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0A1E2E",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  centerContainer: {
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  emblemContainer: {
    width: 104,
    height: 104,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 24,
    shadowColor: "#00E5FF",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.18,
    shadowRadius: 14,
    elevation: 6,
  },
  emblemImage: {
    width: "100%",
    height: "100%",
  },
  textContainer: {
    alignItems: "center",
    justifyContent: "center",
  },
  brandTitle: {
    color: "#E2E8F0",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 4.5,
    textTransform: "uppercase",
    textAlign: "center",
  },
  lockSection: {
    marginTop: 36,
    width: "100%",
    maxWidth: 320,
    alignItems: "center",
  },
  welcomeBackText: {
    color: "#F8FAFC",
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 4,
  },
  lockHintText: {
    color: "#94A3B8",
    fontSize: 12,
    textAlign: "center",
    marginBottom: 20,
  },
  errorText: {
    color: "#FCA5A5",
    fontSize: 12,
    textAlign: "center",
    marginBottom: 14,
  },
  biometricBtn: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "#0284C7",
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 14,
    shadowColor: "#0284C7",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 4,
  },
  secondaryBioBtn: {
    marginTop: 12,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "#0369A1",
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.35)",
  },
  biometricBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  passwordBtn: {
    marginTop: 14,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(125, 211, 252, 0.35)",
    backgroundColor: "rgba(15, 45, 74, 0.65)",
  },
  passwordBtnText: {
    color: "#E0F2FE",
    fontSize: 14,
    fontWeight: "600",
  },
});
