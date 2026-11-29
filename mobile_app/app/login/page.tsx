import React, { useState, useEffect } from "react";
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ImageBackground,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  useWindowDimensions,
  ActivityIndicator,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { API_BASE_URL } from "../_config";

import { useLanguage } from "../../utils/translations";
import {
  getBiometricCapabilities,
  authenticateWithBiometrics,
  isBiometricLoginEnabled,
  getBiometricCredentials,
  getBiometricPreferences,
  saveBiometricCredentials,
  BiometricCapability,
  BiometricCredentials,
  BiometricMethod,
  BiometricPreferences,
} from "../../utils/biometricAuth";

export default function MobileLogin() {
  const { lang, changeLang, t } = useLanguage();
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [customAlert, setCustomAlert] = useState<{ title: string; message: string } | null>(null);

  const [biometricCap, setBiometricCap] = useState<BiometricCapability | null>(null);
  const [savedBiometricUser, setSavedBiometricUser] = useState<BiometricCredentials | null>(null);
  const [bioPrefs, setBioPrefs] = useState<BiometricPreferences>({
    faceEnabled: false,
    fingerprintEnabled: false,
  });
  const [bioAuthenticating, setBioAuthenticating] = useState(false);

  const showAlert = (title: string, message: string) => {
    setCustomAlert({ title, message });
  };
  const { width, height } = useWindowDimensions();

  const [loggingIn, setLoggingIn] = useState(false);

  // Check biometric capability, preferences, and saved credentials on mount
  useEffect(() => {
    (async () => {
      try {
        const [caps, prefs] = await Promise.all([
          getBiometricCapabilities(),
          getBiometricPreferences(),
        ]);
        setBiometricCap(caps);
        setBioPrefs(prefs);
        if (prefs.faceEnabled || prefs.fingerprintEnabled) {
          const creds = await getBiometricCredentials();
          setSavedBiometricUser(creds);
        }
      } catch (err) {
        console.warn("Error initializing biometrics on login:", err);
      }
    })();
  }, []);

  const handleBiometricLogin = async (preferredMethod?: BiometricMethod) => {
    if (!savedBiometricUser) return;
    setBioAuthenticating(true);
    try {
      // Determine method order: Face Unlock first if both enabled, else whichever is enabled
      const methodToRun: BiometricMethod =
        preferredMethod ||
        (bioPrefs.faceEnabled ? "face" : "fingerprint");

      const promptText =
        methodToRun === "face"
          ? `Face Unlock — Log in as ${savedBiometricUser.displayName}`
          : `Fingerprint — Log in as ${savedBiometricUser.displayName}`;

      const result = await authenticateWithBiometrics(
        promptText,
        "Login with Password",
        methodToRun
      );

      if (result.success) {
        if (savedBiometricUser.role === "policy_holder") {
          await AsyncStorage.setItem("logged_in_user", JSON.stringify(savedBiometricUser.userData));
          router.replace("/PolicyHolder/page");
        } else if (savedBiometricUser.role === "insurance_agent") {
          await AsyncStorage.setItem("logged_in_agent", JSON.stringify(savedBiometricUser.userData));
          router.replace("/Agent/Dashboard/page");
        } else {
          showAlert(t.login.accessDenied, t.login.accessDeniedMsg);
        }
      } else if (
        methodToRun === "face" &&
        !preferredMethod &&
        bioPrefs.fingerprintEnabled &&
        !result.canceled
      ) {
        // Auto-fallback to Fingerprint when both are enabled and Face Unlock fails
        const fingerResult = await authenticateWithBiometrics(
          `Fingerprint — Log in as ${savedBiometricUser.displayName}`,
          "Login with Password",
          "fingerprint"
        );
        if (fingerResult.success) {
          if (savedBiometricUser.role === "policy_holder") {
            await AsyncStorage.setItem("logged_in_user", JSON.stringify(savedBiometricUser.userData));
            router.replace("/PolicyHolder/page");
          } else if (savedBiometricUser.role === "insurance_agent") {
            await AsyncStorage.setItem("logged_in_agent", JSON.stringify(savedBiometricUser.userData));
            router.replace("/Agent/Dashboard/page");
          }
        } else if (fingerResult.error && !fingerResult.canceled) {
          showAlert(t.login.loginFailed, fingerResult.error);
        }
      } else if (result.error && !result.canceled) {
        showAlert(t.login.loginFailed, result.error);
      }
    } catch (err: any) {
      showAlert(t.login.networkError, err?.message || "Biometric authentication failed.");
    } finally {
      setBioAuthenticating(false);
    }
  };

  const handleLogin = async () => {
    if (!loginId.trim() || !password) {
      showAlert(t.login.validationError, t.login.validationMsg);
      return;
    }

    setLoggingIn(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loginId: loginId.trim(), password, device: "Mobile App" }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAlert(t.login.loginFailed, data.error || (lang === "en" ? "Invalid credentials." : lang === "si" ? "වැරදි මුරපදයක් හෝ පරිශීලක නාමයක්." : "தவறான நற்சான்றிதழ்கள்."));
        return;
      }

      if (data.role === "policy_holder") {
        await AsyncStorage.setItem("logged_in_user", JSON.stringify(data.user));
        // Keep biometric credentials fresh if already enabled
        const bioEnabled = await isBiometricLoginEnabled();
        if (bioEnabled) {
          await saveBiometricCredentials({
            role: "policy_holder",
            loginId: loginId.trim(),
            displayName: `${data.user.firstName || ""} ${data.user.lastName || ""}`.trim() || data.user.nic,
            userData: data.user,
            savedAt: new Date().toISOString(),
          });
        }
        router.replace("/PolicyHolder/page");
      } else if (data.role === "insurance_agent") {
        await AsyncStorage.setItem("logged_in_agent", JSON.stringify(data.agent));
        const bioEnabled = await isBiometricLoginEnabled();
        if (bioEnabled) {
          await saveBiometricCredentials({
            role: "insurance_agent",
            loginId: loginId.trim(),
            displayName: data.agent.name || data.agent.email,
            userData: data.agent,
            savedAt: new Date().toISOString(),
          });
        }
        router.replace("/Agent/Dashboard/page");
      } else {
        showAlert(t.login.accessDenied, t.login.accessDeniedMsg);
      }
    } catch (e) {
      showAlert(t.login.networkError, t.login.connMsg);
      console.error("Login error:", e);
    } finally {
      setLoggingIn(false);
    }
  };

  const isSmallScreen = width < 380;

  return (
    <ImageBackground
      source={require("../../assets/images/login_bg.jpg")}
      style={styles.backgroundImage}
      resizeMode="cover"
      blurRadius={10}
    >
      <StatusBar style="light" />
      {/* Immersive Teal Overlay to match Web Gradient */}
      <View style={styles.overlay} />

      {/* Decorative Blur Ambient Lights */}
      <View style={[styles.ambientLightTop, { width: width * 0.7, height: width * 0.7 }]} />
      <View style={[styles.ambientLightBottom, { width: width * 0.6, height: width * 0.6 }]} />

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardContainer}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { minHeight: height }
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Logo Section */}
          <View style={styles.logoSection}>
            <Image
              source={require("../../assets/images/logo.png")}
              style={styles.logoImage}
              resizeMode="contain"
            />
          </View>

          {/* Form Card */}
          <View style={[styles.glassCard, { maxWidth: width > 500 ? 460 : "100%" }]}>
            {/* Language Selector pills */}
            <View style={styles.langSelectorRow}>
              <TouchableOpacity
                onPress={() => changeLang("en")}
                style={[styles.langSelectBtn, lang === "en" && styles.langSelectBtnActive]}
                activeOpacity={0.7}
              >
                <Text style={[styles.langSelectText, lang === "en" && styles.langSelectTextActive]}>English</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => changeLang("si")}
                style={[styles.langSelectBtn, lang === "si" && styles.langSelectBtnActive]}
                activeOpacity={0.7}
              >
                <Text style={[styles.langSelectText, lang === "si" && styles.langSelectTextActive]}>සිංහල</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => changeLang("ta")}
                style={[styles.langSelectBtn, lang === "ta" && styles.langSelectBtnActive]}
                activeOpacity={0.7}
              >
                <Text style={[styles.langSelectText, lang === "ta" && styles.langSelectTextActive]}>தமிழ்</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.cardTitle}>{t.login.title}</Text>

            {/* Inputs Section */}
            <View style={styles.inputsSection}>
              {/* Dynamic Input (NIC / Email) */}
              <View style={styles.inputContainer}>
                <Text style={styles.label}>{t.login.nicOrEmail}</Text>
                <View style={styles.inputWrapper}>
                  <Ionicons
                    name="person-outline"
                    size={20}
                    color="#64748b"
                    style={styles.inputIcon}
                  />
                  <TextInput
                    style={styles.textInput}
                    placeholder={t.login.nicEmailPlaceholder}
                    placeholderTextColor="#94a3b8"
                    value={loginId}
                    onChangeText={setLoginId}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
              </View>

              {/* Password input */}
              <View style={styles.inputContainer}>
                <Text style={styles.label}>{t.login.password}</Text>
                <View style={styles.inputWrapper}>
                  <Ionicons name="lock-closed-outline" size={20} color="#64748b" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder={t.login.passwordPlaceholder}
                    placeholderTextColor="#94a3b8"
                    secureTextEntry={!showPassword}
                    value={password}
                    onChangeText={setPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TouchableOpacity
                    style={styles.eyeIcon}
                    onPress={() => setShowPassword(!showPassword)}
                    activeOpacity={0.7}
                  >
                    <Ionicons
                      name={showPassword ? "eye-off-outline" : "eye-outline"}
                      size={20}
                      color="#64748b"
                    />
                  </TouchableOpacity>
                </View>
              </View>
            </View>

            {/* Submit Button */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={handleLogin}
              style={[styles.submitButton, loggingIn && { opacity: 0.7 }]}
              disabled={loggingIn || bioAuthenticating}
            >
              {loggingIn ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.submitButtonText}>{t.login.loginBtn}</Text>
              )}
            </TouchableOpacity>

            {/* Biometric Instant Login Options (respects Face Unlock & Fingerprint preferences) */}
            {savedBiometricUser && (bioPrefs.faceEnabled || bioPrefs.fingerprintEnabled) && (
              <View style={styles.biometricSection}>
                <View style={styles.biometricDividerRow}>
                  <View style={styles.biometricDividerLine} />
                  <Text style={styles.biometricDividerText}>
                    {t.login.orBiometric || "OR INSTANT LOGIN"}
                  </Text>
                  <View style={styles.biometricDividerLine} />
                </View>

                {bioPrefs.faceEnabled && (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={() => handleBiometricLogin("face")}
                    disabled={loggingIn || bioAuthenticating}
                    style={styles.biometricLoginBtn}
                  >
                    <View style={styles.biometricIconBadge}>
                      {bioAuthenticating ? (
                        <ActivityIndicator size="small" color="#00f2fe" />
                      ) : (
                        <Ionicons name="scan-outline" size={22} color="#00f2fe" />
                      )}
                    </View>
                    <View style={styles.biometricInfoCol}>
                      <Text style={styles.biometricActionText}>
                        {Platform.OS === "ios" ? "Face ID Unlock" : "Face Unlock"}
                      </Text>
                      <Text style={styles.biometricUserText} numberOfLines={1}>
                        {savedBiometricUser.displayName} ({savedBiometricUser.role === "policy_holder" ? "Policyholder" : "Agent"})
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color="rgba(255,255,255,0.6)" />
                  </TouchableOpacity>
                )}

                {bioPrefs.fingerprintEnabled && (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={() => handleBiometricLogin("fingerprint")}
                    disabled={loggingIn || bioAuthenticating}
                    style={[
                      styles.biometricLoginBtn,
                      bioPrefs.faceEnabled ? { marginTop: 10 } : undefined,
                    ]}
                  >
                    <View style={styles.biometricIconBadge}>
                      {bioAuthenticating ? (
                        <ActivityIndicator size="small" color="#00f2fe" />
                      ) : (
                        <Ionicons name="finger-print-outline" size={22} color="#00f2fe" />
                      )}
                    </View>
                    <View style={styles.biometricInfoCol}>
                      <Text style={styles.biometricActionText}>
                        {Platform.OS === "ios" ? "Touch ID Unlock" : "Fingerprint Unlock"}
                      </Text>
                      <Text style={styles.biometricUserText} numberOfLines={1}>
                        {savedBiometricUser.displayName} ({savedBiometricUser.role === "policy_holder" ? "Policyholder" : "Agent"})
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color="rgba(255,255,255,0.6)" />
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* Hardware supported tip when not enabled */}
            {!savedBiometricUser && biometricCap?.available && biometricCap?.enrolled && (
              <View style={styles.biometricTipWrap}>
                <Ionicons name={biometricCap.iconName} size={15} color="#38bdf8" />
                <Text style={styles.biometricTipText}>
                  {biometricCap.label} supported. Turn it on in App Settings after login.
                </Text>
              </View>
            )}

            {/* Bottom Navigation Links */}
            <View style={styles.footerLinks}>
              <TouchableOpacity activeOpacity={0.7} onPress={() => router.push("/Signup/page")}>
                <Text style={styles.linkText}>{t.login.createAccount}</Text>
              </TouchableOpacity>
              <TouchableOpacity activeOpacity={0.7} onPress={() => router.push("/Reset_password/page")}>
                <Text style={styles.linkText}>{t.login.resetPassword}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      {customAlert && (
        <View style={styles.alertOverlay}>
          <View style={styles.alertCard}>
            <View style={styles.alertIconCircle}>
              <Ionicons name="warning-outline" size={38} color="#ff9800" />
            </View>
            <Text style={styles.alertTitle}>{customAlert.title}</Text>
            <Text style={styles.alertMsg}>{customAlert.message}</Text>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setCustomAlert(null)}
              style={styles.alertButton}
            >
              <Text style={styles.alertButtonText}>OK</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  backgroundImage: {
    flex: 1,
    width: "100%",
    height: "100%",
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(4, 18, 21, 0.88)",
  },
  ambientLightTop: {
    position: "absolute",
    top: "-10%",
    left: "-10%",
    borderRadius: 9999,
    backgroundColor: "rgba(34, 211, 238, 0.16)",
    transform: [{ scale: 1.2 }],
  },
  ambientLightBottom: {
    position: "absolute",
    bottom: "-10%",
    right: "-10%",
    borderRadius: 9999,
    backgroundColor: "rgba(20, 184, 166, 0.12)",
  },
  keyboardContainer: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: Platform.OS === "ios" ? 50 : 30,
    paddingBottom: 40,
  },
  logoSection: {
    marginBottom: 25,
    alignItems: "center",
  },
  logoImage: {
    width: 130,
    height: 55,
  },
  glassCard: {
    width: "100%",
    backgroundColor: "rgba(15, 45, 53, 0.75)",
    borderRadius: 36,
    borderWidth: 1.2,
    borderColor: "rgba(255, 255, 255, 0.18)",
    padding: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.3,
    shadowRadius: 16,
    elevation: 8,
  },
  cardTitle: {
    fontSize: 32,
    fontWeight: "bold",
    color: "#ffffff",
    textAlign: "center",
    marginBottom: 24,
    letterSpacing: 0.5,
  },
  rolesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 24,
  },
  roleButton: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 16,
    backgroundColor: "rgba(255, 255, 255, 0.04)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  roleButtonActive: {
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    borderColor: "#ffffff",
    shadowColor: "#ffffff",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  roleButtonText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: "rgba(255, 255, 255, 0.8)",
    textAlign: "center",
  },
  roleButtonTextActive: {
    color: "#ffffff",
    fontWeight: "800",
  },
  inputsSection: {
    gap: 16,
    marginBottom: 28,
  },
  inputContainer: {
    gap: 8,
  },
  label: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
    marginLeft: 4,
    letterSpacing: 0.3,
  },
  subtext: {
    color: "rgba(255, 255, 255, 0.6)",
    fontSize: 11,
    fontWeight: "400",
    marginLeft: 4,
    marginTop: -4,
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderRadius: 18,
    height: 52,
    paddingHorizontal: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  inputIcon: {
    marginRight: 12,
  },
  textInput: {
    flex: 1,
    color: "#1e293b",
    fontSize: 15.5,
    fontWeight: "500",
    height: "100%",
  },
  eyeIcon: {
    padding: 4,
  },
  submitButton: {
    backgroundColor: "#ff9800",
    borderRadius: 26,
    height: 50,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#ff9800",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 6,
    marginBottom: 24,
  },
  submitButtonText: {
    color: "#ffffff",
    fontSize: 17,
    fontWeight: "bold",
    letterSpacing: 0.5,
  },
  footerLinks: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "rgba(255, 255, 255, 0.08)",
    paddingTop: 18,
  },
  linkText: {
    color: "rgba(255, 255, 255, 0.78)",
    fontSize: 13.5,
    fontWeight: "500",
    textDecorationLine: "underline",
  },
  alertOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(2, 11, 13, 0.95)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 9999,
  },
  alertCard: {
    width: "85%",
    maxWidth: 340,
    backgroundColor: "rgba(10, 34, 40, 0.95)",
    borderRadius: 32,
    borderWidth: 1.5,
    borderColor: "rgba(255, 255, 255, 0.15)",
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 10,
  },
  alertIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "rgba(255, 152, 0, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(255, 152, 0, 0.3)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  alertTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#fff",
    marginBottom: 8,
    textAlign: "center",
  },
  alertMsg: {
    fontSize: 13.5,
    color: "rgba(255,255,255,0.75)",
    textAlign: "center",
    lineHeight: 18,
    marginBottom: 20,
  },
  alertButton: {
    backgroundColor: "#ff9800",
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 32,
    shadowColor: "#ff9800",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  alertButtonText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "bold",
  },
  langSelectorRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    marginBottom: 20,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.08)",
    paddingBottom: 16,
  },
  langSelectBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 16,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1.2,
    borderColor: "rgba(255, 255, 255, 0.18)",
  },
  langSelectBtnActive: {
    backgroundColor: "#ff9800",
    borderColor: "#ff9800",
  },
  langSelectText: {
    fontSize: 12,
    fontWeight: "600",
    color: "rgba(255, 255, 255, 0.7)",
  },
  langSelectTextActive: {
    color: "#ffffff",
    fontWeight: "bold",
  },
  biometricSection: {
    marginTop: 18,
    width: "100%",
  },
  biometricDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 14,
  },
  biometricDividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.15)",
  },
  biometricDividerText: {
    paddingHorizontal: 10,
    fontSize: 10.5,
    fontWeight: "700",
    color: "rgba(255, 255, 255, 0.55)",
    letterSpacing: 0.8,
  },
  biometricLoginBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    borderWidth: 1.2,
    borderColor: "rgba(0, 242, 254, 0.35)",
    borderRadius: 20,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 12,
  },
  biometricIconBadge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "rgba(0, 242, 254, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(0, 242, 254, 0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  biometricInfoCol: {
    flex: 1,
  },
  biometricActionText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: "#ffffff",
  },
  biometricUserText: {
    fontSize: 11.5,
    color: "#94a3b8",
    marginTop: 2,
  },
  biometricTipWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(56, 189, 248, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.2)",
    borderRadius: 14,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 16,
  },
  biometricTipText: {
    fontSize: 11,
    color: "#bae6fd",
    fontWeight: "500",
    flex: 1,
  },
});
