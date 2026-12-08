import React, { useState, useRef, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Modal,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  ActivityIndicator,
  Animated,
  Dimensions,
  TouchableWithoutFeedback,
  Linking,
  Image,
  Alert,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as ImagePicker from "expo-image-picker";
import { API_BASE_URL } from "../_config";
import MobileClaimChatModal from "./ClaimChat/MobileClaimChatModal";

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get("window");

interface ChatInstance {
  openSupport: () => void;
  closeSupport: () => void;
  openAI: () => void;
  closeAI: () => void;
}

const activeInstances: ChatInstance[] = [];

export const openMobileSupportChat = () => {
  // Close any open chat across all mounted screen instances first to prevent stacking
  activeInstances.forEach((inst) => {
    inst.closeSupport();
    inst.closeAI();
  });
  // Open ONLY on the active (latest mounted) screen instance
  const activeInstance = activeInstances[activeInstances.length - 1];
  if (activeInstance) {
    activeInstance.openSupport();
  }
};

export const closeMobileSupportChat = () => {
  // Instantly closes support chat across ALL mounted screen instances in a single tap
  activeInstances.forEach((inst) => inst.closeSupport());
};

export const openMobileAIChat = () => {
  activeInstances.forEach((inst) => {
    inst.closeSupport();
    inst.closeAI();
  });
  const activeInstance = activeInstances[activeInstances.length - 1];
  if (activeInstance) {
    activeInstance.openAI();
  }
};

export const closeMobileAIChat = () => {
  // Instantly closes AI chat across ALL mounted screen instances in a single tap
  activeInstances.forEach((inst) => inst.closeAI());
};

interface ChatMessage {
  id: string;
  sender: "user" | "ai";
  text: string;
  senderName?: string;
  senderPhoto?: string;
  attachments?: { name: string; url: string; fileType: string; size?: number }[];
  timestamp: string;
}

interface AIChatBotProps {
  userRole?: "policy_holder" | "agent" | "third_party";
  bottomOffset?: number;
  thirdPartyProfile?: any;
  thirdPartyVehicles?: any[];
  thirdPartyClaims?: any[];
}

const POLICYHOLDER_PROMPTS = [
  {
    label: "📋 What are my claims?",
    text: "What are my registered claims?",
    bgColor: "#f0f9ff",
    borderColor: "#bae6fd",
    textColor: "#0369a1",
  },
  {
    label: "🚗 My Vehicles",
    text: "What are my registered vehicles?",
    bgColor: "#ecfdf5",
    borderColor: "#a7f3d0",
    textColor: "#047857",
  },
  {
    label: "👤 My Profile",
    text: "What are my registered profile details?",
    bgColor: "#f5f3ff",
    borderColor: "#ddd6fe",
    textColor: "#6d28d9",
  },
  {
    label: "🚗 File Accident Claim",
    text: "How do I file a vehicle accident claim step-by-step?",
    bgColor: "#fff1f2",
    borderColor: "#fecdd3",
    textColor: "#be123c",
  },
  {
    label: "🛡️ Comprehensive Cover",
    text: "What does Sanasa Comprehensive Motor Insurance cover?",
    bgColor: "#eef2ff",
    borderColor: "#c7d2fe",
    textColor: "#4338ca",
  },
  {
    label: "🚨 24/7 Hotline",
    text: "What is the 24/7 Sanasa emergency accident hotline?",
    bgColor: "#f0fdfa",
    borderColor: "#99f6e4",
    textColor: "#0f766e",
  },
];

const AGENT_PROMPTS = [
  {
    label: "📋 Inspection Checklist",
    text: "What is the on-site physical inspection checklist and procedure?",
    bgColor: "#f0f9ff",
    borderColor: "#bae6fd",
    textColor: "#0369a1",
  },
  {
    label: "📸 Mandatory Photos",
    text: "What photos must an agent take during accident damage inspection?",
    bgColor: "#ecfdf5",
    borderColor: "#a7f3d0",
    textColor: "#047857",
  },
  {
    label: "🛠️ Garage Estimate Check",
    text: "How do I cross-check garage repair estimate quotations?",
    bgColor: "#fff7ed",
    borderColor: "#fed7aa",
    textColor: "#c2410c",
  },
  {
    label: "📝 Inspection Report",
    text: "What remarks and component damage details are needed in the inspection report?",
    bgColor: "#eef2ff",
    borderColor: "#c7d2fe",
    textColor: "#4338ca",
  },
  {
    label: "🚨 Emergency Desk",
    text: "How do I contact the head office emergency claims desk?",
    bgColor: "#fff1f2",
    borderColor: "#fecdd3",
    textColor: "#be123c",
  },
];

const THIRDPARTY_PROMPTS = [
  {
    label: "📋 My Lodged Claims",
    text: "What claims have I submitted as an authorized driver?",
    bgColor: "#f0f9ff",
    borderColor: "#bae6fd",
    textColor: "#0369a1",
  },
  {
    label: "🚗 My Authorized Vehicles",
    text: "What vehicles am I authorized to drive?",
    bgColor: "#ecfdf5",
    borderColor: "#a7f3d0",
    textColor: "#047857",
  },
  {
    label: "🛡️ Digital Driver Pass",
    text: "What are my driver pass credentials and verification status?",
    bgColor: "#f5f3ff",
    borderColor: "#ddd6fe",
    textColor: "#6d28d9",
  },
  {
    label: "🚨 Emergency Towing Hotline",
    text: "What is the 24/7 Sanasa emergency accident assistance hotline?",
    bgColor: "#fff1f2",
    borderColor: "#fecdd3",
    textColor: "#be123c",
  },
  {
    label: "📝 How to Report Accident",
    text: "How do I file an accident claim for an authorized vehicle?",
    bgColor: "#fff7ed",
    borderColor: "#fed7aa",
    textColor: "#c2410c",
  },
];

export default function AIChatBot({
  userRole = "policy_holder",
  bottomOffset = 90,
  thirdPartyProfile,
  thirdPartyVehicles = [],
  thirdPartyClaims = [],
}: AIChatBotProps) {
  const quickPrompts =
    userRole === "agent"
      ? AGENT_PROMPTS
      : userRole === "third_party"
      ? THIRDPARTY_PROMPTS
      : POLICYHOLDER_PROMPTS;
  const [modalVisible, setModalVisible] = useState(false);
  const [supportModalVisible, setSupportModalVisible] = useState(false);
  const [inputText, setInputText] = useState("");
  const [supportInputText, setSupportInputText] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSupportSending, setIsSupportSending] = useState(false);
  const [currentUserSession, setCurrentUserSession] = useState<{
    userId: string;
    userType: string;
    name: string;
    email: string;
    branch: string;
    profilePhoto?: string;
  }>({
    userId: "",
    userType: userRole === "agent" ? "Agent" : userRole === "third_party" ? "ThirdParty" : "PolicyHolder",
    name: "",
    email: "",
    branch: "",
    profilePhoto: "",
  });
  const [supportConversationId, setSupportConversationId] = useState<string | null>(null);
  const [userConversations, setUserConversations] = useState<any[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);
  const [selectedPhoto, setSelectedPhoto] = useState<{ uri: string; base64?: string; name: string; type: string } | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome-1",
      sender: "ai",
      text: userRole === "agent"
        ? "Hello! I am **Sanasa Field AI**, your dedicated Agent Inspection Assistant.\n\nI can assist you with:\n• On-site physical vehicle inspection checklist\n• Required photo evidence standards\n• Reviewing repair garage quotations\n• Emergency claims desk contact\n\nHow can I help you today?"
        : userRole === "third_party"
        ? `Hello ${thirdPartyProfile?.driverName ? thirdPartyProfile.driverName.split(" ")[0] : "Driver"}! I am **Sanasa Driver AI**, your authorized third-party driver assistant.\n\nI can help you with:\n• Checking your authorized operating vehicles\n• Checking claims you have lodged\n• Digital driver pass credentials & verification\n• Step-by-step accident claim guidance & 24/7 emergency hotline\n\n*Note: Your access is strictly limited to your authorized vehicles and personal driver records.*\n\nHow can I help you today?`
        : "Hello! I am **Sanasa AI**, your vehicle insurance assistant.\n\nI can help you with:\n• Claim details (enter your Claim ID like `CLM-0000-0014`)\n• Checking your registered claims & vehicles\n• Step-by-step accident claims & required documents\n• 24/7 emergency roadside assistance across Sri Lanka\n\nHow can I help you today?",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);
  const [supportMessages, setSupportMessages] = useState<ChatMessage[]>([
    {
      id: "supp-welcome",
      sender: "ai",
      text: "👋 Welcome to Sanasa General Insurance Customer Care & Helpdesk.\n\nOur live support officers are available to assist with policy renewals, active claim inquiries, and 24/7 emergency towing across Sri Lanka.\n\nHow can we help you right now?",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);

  const scrollViewRef = useRef<any>(null);
  const supportScrollRef = useRef<any>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  // Track Android soft keyboard height so the AI chat input bar stays visible above the keyboard
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates?.height || 0);
      setTimeout(() => {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }, 100);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Register instance in activeInstances on mount
  useEffect(() => {
    const instance: ChatInstance = {
      openSupport: () => setSupportModalVisible(true),
      closeSupport: () => setSupportModalVisible(false),
      openAI: () => {
        setModalVisible(true);
        scrollToBottom();
      },
      closeAI: () => setModalVisible(false),
    };
    activeInstances.push(instance);
    return () => {
      const idx = activeInstances.indexOf(instance);
      if (idx !== -1) {
        activeInstances.splice(idx, 1);
      }
    };
  }, []);

  // Fetch active user session
  useEffect(() => {
    const fetchSession = async () => {
      try {
        if (userRole === "third_party") {
          setCurrentUserSession({
            userId: String(thirdPartyProfile?.driverNicRaw || thirdPartyProfile?.driverNicMasked || thirdPartyProfile?.reference || "driver"),
            userType: "ThirdParty",
            name: thirdPartyProfile?.driverName || "Authorized Driver",
            email: thirdPartyProfile?.driverPhone || "",
            branch: thirdPartyProfile?.branch || "Head Office",
            profilePhoto: "",
          });
          return;
        }

        const userStr = await AsyncStorage.getItem("logged_in_user");
        const agentStr = await AsyncStorage.getItem("logged_in_agent");
        if (userRole === "agent" && agentStr) {
          const a = JSON.parse(agentStr);
          setCurrentUserSession({
            userId: String(a.agentId || a._id || a.id || "AGENT"),
            userType: "Agent",
            name: a.name || "Field Agent",
            email: a.email || "",
            branch: a.branch || "Head Office",
            profilePhoto: a.profilePhoto || "",
          });
        } else if (userStr) {
          const u = JSON.parse(userStr);
          setCurrentUserSession({
            userId: String(u.nic || u._id || "PH-USER"),
            userType: "PolicyHolder",
            name: `${u.firstName || ""} ${u.lastName || ""}`.trim() || "Policyholder",
            email: u.email || "",
            branch: u.branch || "Head Office",
            profilePhoto: u.profilePhoto || "",
          });
        }
      } catch (err) {
        console.warn("Error fetching chat session:", err);
      }
    };
    fetchSession();
  }, [userRole, thirdPartyProfile]);

  // Periodic unread count check
  useEffect(() => {
    if (!currentUserSession.userId) return;
    let isSubscribed = true;
    const checkUnread = async () => {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/claim-chat/unread-counts?userId=${encodeURIComponent(currentUserSession.userId)}&userType=${currentUserSession.userType}`
        );
        if (res.ok) {
          const d = await res.json();
          if (isSubscribed && typeof d.chatUnreadCount === "number") {
            setUnreadChatCount(d.chatUnreadCount);
          }
        }
      } catch {}
    };
    checkUnread();
    const interval = setInterval(checkUnread, 8000);
    return () => {
      isSubscribed = false;
      clearInterval(interval);
    };
  }, [currentUserSession.userId, currentUserSession.userType]);

  // Memoized unread chat count handler to avoid re-render loops
  const handleUnreadCountChange = React.useCallback((count: number) => {
    setUnreadChatCount((prev) => (prev !== count ? count : prev));
  }, []);

  // Pulse animation for online indicator
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.25, duration: 900, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
      ])
    ).start();
  }, [pulseAnim]);

  const scrollToBottom = () => {
    setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 120);
  };

  const handleSend = async (manualText?: string) => {
    const textToSend = (manualText || inputText).trim();
    if (!textToSend || isLoading) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: "user",
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!manualText) setInputText("");
    setIsLoading(true);
    scrollToBottom();

    // Retrieve logged in user info
    let userNic = "";
    let userEmail = "";
    let userName = "";

    if (userRole === "third_party") {
      userNic = thirdPartyProfile?.driverNicRaw || thirdPartyProfile?.driverNicMasked || "";
      userEmail = thirdPartyProfile?.reference || "";
      userName = thirdPartyProfile?.driverName || "";
    } else {
      try {
        const userStr = await AsyncStorage.getItem("logged_in_user");
        if (userStr) {
          const u = JSON.parse(userStr);
          userNic = u.nic || "";
          userEmail = u.email || "";
          userName = u.firstName ? `${u.firstName} ${u.lastName || ""}`.trim() : "";
        }
      } catch (e) {
        console.warn("Could not read logged_in_user from AsyncStorage", e);
      }
    }

    try {
      const history = messages.slice(-8).map((m) => ({
        role: m.sender === "user" ? "user" : "model",
        parts: [{ text: m.text }],
      }));

      const res = await fetch(`${API_BASE_URL}/api/chat/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: textToSend,
          history,
          userRole,
          userNic,
          userEmail,
          userName,
          branch: userRole === "third_party" ? (thirdPartyProfile?.branch || "") : "",
          thirdPartyData: userRole === "third_party" ? {
            driverName: thirdPartyProfile?.driverName,
            driverNicMasked: thirdPartyProfile?.driverNicMasked,
            driverPhone: thirdPartyProfile?.driverPhone,
            driverAddress: thirdPartyProfile?.driverAddress,
            reference: thirdPartyProfile?.reference,
            verificationToken: thirdPartyProfile?.verificationToken,
            branch: thirdPartyProfile?.branch,
            policyHolderName: thirdPartyProfile?.policyHolderName,
            vehicles: thirdPartyVehicles,
            claims: thirdPartyClaims
          } : undefined
        }),
      });

      const data = await res.json();
      const replyText =
        data.reply ||
        "I am currently unable to fetch an answer. Please dial 011-2303300 for 24/7 Sanasa Vehicle Assistance.";

      const aiMsg: ChatMessage = {
        id: `ai-${Date.now()}`,
        sender: "ai",
        text: replyText,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };

      setMessages((prev) => [...prev, aiMsg]);
    } catch (err) {
      console.warn("AI Chat send error:", err);
      const errorMsg: ChatMessage = {
        id: `err-${Date.now()}`,
        sender: "ai",
        text: "⚠️ Connection to Sanasa AI failed. Please check your network or call the Sanasa 24/7 Accident Hotline at **011-2303300**.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsLoading(false);
      scrollToBottom();
    }
  };

  const clearChat = () => {
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        sender: "ai",
        text: "Conversation cleared. How can I assist you with your vehicle insurance or claim?",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      },
    ]);
  };

  // Helper to render bold text, bullet points, clickable links, and code pills
  const renderFormattedText = (text: string, isUser: boolean) => {
    const lines = text.split("\n");
    return lines.map((line, lIdx) => {
      // Check for markdown link: [label](url)
      const linkMatch = line.match(/\[(.*?)\]\((.*?)\)/);
      if (linkMatch && !isUser) {
        const label = linkMatch[1];
        const rawUrl = linkMatch[2];
        const serverRoot = API_BASE_URL.replace(/\/api\/?$/, "").replace(/\/$/, "");
        const targetUrl = rawUrl.startsWith("http")
          ? rawUrl
          : `${serverRoot}/${rawUrl.replace(/^\//, "")}`;

        const displayLabel = label.startsWith("/")
          ? "Download Official Claim Dossier"
          : label;

        return (
          <TouchableOpacity
            key={lIdx}
            activeOpacity={0.8}
            style={styles.linkBadge}
            onPress={() => {
              Linking.openURL(targetUrl).catch((err) =>
                console.warn("Could not open link:", err)
              );
            }}
          >
            <Ionicons name="document-text-outline" size={14} color="#0284c7" />
            <Text style={styles.linkBadgeText}>
              {displayLabel}
            </Text>
            <Ionicons name="open-outline" size={12} color="#0284c7" style={{ marginLeft: 3 }} />
          </TouchableOpacity>
        );
      }

      const parts = line.split(/(\*\*.*?\*\*|`.*?`)/g);
      const isBullet = line.trim().startsWith("•") || line.trim().startsWith("-");

      return (
        <View key={lIdx} style={[styles.textLineWrap, isBullet ? styles.bulletLineWrap : null]}>
          <Text
            style={[
              styles.messageText,
              isUser ? styles.userMessageText : styles.aiMessageText,
            ]}
          >
            {parts.map((part, pIdx) => {
              if (part.startsWith("**") && part.endsWith("**")) {
                return (
                  <Text key={pIdx} style={styles.boldText}>
                    {part.slice(2, -2)}
                  </Text>
                );
              }
              if (part.startsWith("`") && part.endsWith("`") && !isUser) {
                const codeVal = part.slice(1, -1);
                return (
                  <Text
                    key={pIdx}
                    onPress={() => handleSend(codeVal)}
                    style={styles.codeTextPressable}
                  >
                    {" "}{codeVal}{" "}
                  </Text>
                );
              }
              return part;
            })}
          </Text>
        </View>
      );
    });
  };

  const handlePickPhoto = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Permission Required", "Please allow photo library access to attach pictures to your claim chat.");
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.7,
        base64: true,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        setSelectedPhoto({
          uri: asset.uri,
          base64: asset.base64 ? `data:image/jpeg;base64,${asset.base64}` : undefined,
          name: asset.fileName || `claim_photo_${Date.now()}.jpg`,
          type: "image/jpeg",
        });
      }
    } catch (err) {
      console.warn("handlePickPhoto error:", err);
    }
  };

  const handleSupportSend = async () => {
    const text = supportInputText.trim();
    if ((!text && !selectedPhoto) || isSupportSending) return;

    setIsSupportSending(true);
    const photoToUpload = selectedPhoto;
    setSelectedPhoto(null);
    setSupportInputText("");

    const tempId = `temp-${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      id: tempId,
      sender: "user",
      text: text,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      attachments: photoToUpload ? [{ name: photoToUpload.name, url: photoToUpload.uri, fileType: "image/jpeg" }] : undefined,
    };

    setSupportMessages((prev) => [...prev, optimisticMsg]);
    setTimeout(() => supportScrollRef.current?.scrollToEnd({ animated: true }), 100);

    try {
      let convId = supportConversationId;

      if (!convId) {
        const listRes = await fetch(
          `${API_BASE_URL}/api/claim-chat/conversations?userId=${encodeURIComponent(currentUserSession.userId)}&userType=${currentUserSession.userType}`
        );
        if (listRes.ok) {
          const d = await listRes.json();
          if (d.conversations && d.conversations.length > 0) {
            convId = d.conversations[0]._id;
            setSupportConversationId(convId);
          }
        }

        if (!convId) {
          const createRes = await fetch(`${API_BASE_URL}/api/claim-chat/conversations`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              claimNumber: "DIRECT-SUPPORT",
              sender: {
                userId: currentUserSession.userId || "MOBILE_USER",
                userType: currentUserSession.userType,
                name: currentUserSession.name || "Customer",
                email: currentUserSession.email || "",
                branch: currentUserSession.branch || "Head Office",
                profilePhoto: currentUserSession.profilePhoto || "",
              },
              recipient: {
                userId: currentUserSession.branch ? currentUserSession.branch : "Head Office",
                userType: "OfficeStaff",
                name: currentUserSession.branch ? `${currentUserSession.branch} Branch Office` : "Customer Support Desk",
                email: "support@sanasa.lk",
                role: "Support Officer",
                branch: currentUserSession.branch || "Head Office",
              },
              type: "direct",
            }),
          });
          if (createRes.ok) {
            const created = await createRes.json();
            if (created?.conversation?._id) {
              convId = created.conversation._id;
              setSupportConversationId(convId);
            }
          }
        }
      }

      if (convId) {
        const payload: any = {
          senderId: currentUserSession.userId || "MOBILE_USER",
          senderType: currentUserSession.userType,
          senderName: currentUserSession.name || "Mobile User",
          senderEmail: currentUserSession.email || "",
          senderRole: currentUserSession.userType === "Agent" ? "Assigned Agent" : "Policyholder",
          senderPhoto: currentUserSession.profilePhoto || "",
          text: text,
        };

        if (photoToUpload?.base64) {
          payload.attachments = [
            {
              data: photoToUpload.base64,
              name: photoToUpload.name,
              fileType: photoToUpload.type,
            },
          ];
        }

        const sendRes = await fetch(`${API_BASE_URL}/api/claim-chat/conversations/${convId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (sendRes.ok) {
          const sendData = await sendRes.json();
          if (sendData.message) {
            setSupportMessages((prev) =>
              prev.map((m) =>
                m.id === tempId
                  ? {
                      id: sendData.message._id,
                      sender: "user",
                      text: sendData.message.text || "",
                      senderName: sendData.message.senderName,
                      senderPhoto: sendData.message.senderPhoto,
                      attachments: sendData.message.attachments,
                      timestamp: new Date(sendData.message.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    }
                  : m
              )
            );
          }
        }
      }
    } catch (err) {
      console.warn("Support send error:", err);
    } finally {
      setIsSupportSending(false);
      setTimeout(() => supportScrollRef.current?.scrollToEnd({ animated: true }), 150);
    }
  };

  const activeConv = userConversations.find((c) => c._id === supportConversationId) || userConversations[0];
  const activeRecipient = activeConv?.otherParticipant;

  return (
    <>
      {/* ─── Floating Action Buttons: Support Chat & AI Chat ─── */}
      <View style={[styles.fabContainer, { bottom: bottomOffset }]} pointerEvents="box-none">
        {/* Support Chat Button (Cyan - matching Web) */}
        <TouchableOpacity
          activeOpacity={0.88}
          style={styles.supportFabTouch}
          onPress={openMobileSupportChat}
        >
          <View style={styles.supportFabCircle}>
            <Ionicons name="chatbubble-ellipses" size={24} color="#ffffff" />
            {unreadChatCount > 0 && (
              <View style={styles.unreadBadge}>
                <Text style={styles.unreadBadgeText}>
                  {unreadChatCount > 9 ? "9+" : unreadChatCount}
                </Text>
              </View>
            )}
          </View>
        </TouchableOpacity>

        {/* AI Chat Button (Navy/Sky Gradient with Robot) */}
        <TouchableOpacity
          activeOpacity={0.88}
          style={styles.fabTouch}
          onPress={openMobileAIChat}
        >
          <LinearGradient
            colors={["#0a192f", "#0f2d4a", "#0284c7"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.fabCircle}
          >
            <MaterialCommunityIcons name="robot" size={24} color="#ffffff" />
            <Animated.View style={[styles.onlineDot, { transform: [{ scale: pulseAnim }] }]} />
          </LinearGradient>
        </TouchableOpacity>
      </View>

      {/* ─── Colorful Popup Modal ─── */}
      <Modal
        visible={modalVisible}
        animationType="slide"
        transparent={true}
        statusBarTranslucent={true}
        onRequestClose={closeMobileAIChat}
      >
        <View style={styles.popupOverlay}>
          {/* Dimmed backdrop - tap to close */}
          <TouchableWithoutFeedback onPress={closeMobileAIChat}>
            <View style={styles.backdropDismiss} />
          </TouchableWithoutFeedback>

          {/* Elevated Popup Card Sheet (dynamically lifts above Android & iOS keyboard) */}
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={[
              styles.popupSheet,
              Platform.OS === "android" && keyboardHeight > 0
                ? {
                    height: Math.max(300, SCREEN_H - keyboardHeight - 44),
                    marginBottom: keyboardHeight,
                  }
                : null,
            ]}
          >
            {/* Top Drag Handle Notch */}
            <View style={styles.notchContainer}>
              <View style={styles.notchPill} />
            </View>

            {/* Vibrant Gradient Header */}
            <LinearGradient
              colors={["#0a192f", "#0f2d4a", "#0284c7"]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.popupHeader}
            >
              <View style={styles.headerLeft}>
                <View style={styles.headerAvatar}>
                  <MaterialCommunityIcons name="robot" size={20} color="#00ddff" />
                  <View style={styles.avatarOnlineDot} />
                </View>
                <View>
                  <View style={styles.headerTitleRow}>
                    <Text style={styles.headerTitle}>
                      {userRole === "agent" ? "Sanasa Field AI" : userRole === "third_party" ? "Sanasa Driver AI" : "Sanasa AI Assistant"}
                    </Text>
                    <Ionicons name="checkmark-circle" size={13} color="#00ddff" style={styles.verifiedBadge} />
                  </View>
                  <Text style={styles.headerSubtitle}>
                    {userRole === "agent" ? "Agent Field Assistant • Online" : userRole === "third_party" ? "Driver Authorized Assistant • Online" : "Vehicle Insurance Specialist • Online"}
                  </Text>
                </View>
              </View>

              <View style={styles.headerActions}>
                <TouchableOpacity
                  onPress={clearChat}
                  style={styles.headerActionBtn}
                  activeOpacity={0.7}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="refresh-outline" size={17} color="#93c5fd" />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={closeMobileAIChat}
                  style={styles.headerActionBtn}
                  activeOpacity={0.7}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="close" size={18} color="#ffffff" />
                </TouchableOpacity>
              </View>
            </LinearGradient>

            {/* Colorful Quick Prompts Bar */}
            <View style={styles.quickPromptsBar}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.quickPromptsScroll}
                keyboardShouldPersistTaps="handled"
              >
                {quickPrompts.map((prompt, index) => (
                  <TouchableOpacity
                    key={index}
                    activeOpacity={0.75}
                    style={[
                      styles.quickPromptChip,
                      { backgroundColor: prompt.bgColor, borderColor: prompt.borderColor },
                    ]}
                    onPress={() => handleSend(prompt.text)}
                    disabled={isLoading}
                  >
                    <Text style={[styles.quickPromptText, { color: prompt.textColor }]}>
                      {prompt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            {/* Message Stream */}
            <View style={styles.messagesWrapper}>
              <ScrollView
                ref={scrollViewRef}
                style={styles.messagesScroll}
                contentContainerStyle={styles.messagesContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {messages.map((msg) => {
                  const isUser = msg.sender === "user";
                  return (
                    <View
                      key={msg.id}
                      style={[
                        styles.messageRow,
                        isUser ? styles.userMessageRow : styles.aiMessageRow,
                      ]}
                    >
                      {!isUser && (
                        <View style={styles.aiBubbleAvatar}>
                          <MaterialCommunityIcons name="robot" size={14} color="#ffffff" />
                        </View>
                      )}
                      <View
                        style={[
                          styles.messageBubble,
                          isUser ? styles.userBubble : styles.aiBubble,
                        ]}
                      >
                        {renderFormattedText(msg.text, isUser)}
                        <Text
                          style={[
                            styles.timestampText,
                            isUser ? styles.userTimestamp : styles.aiTimestamp,
                          ]}
                        >
                          {msg.timestamp}
                        </Text>
                      </View>
                    </View>
                  );
                })}

                {/* Typing status */}
                {isLoading && (
                  <View style={[styles.messageRow, styles.aiMessageRow]}>
                    <View style={styles.aiBubbleAvatar}>
                      <ActivityIndicator size="small" color="#ffffff" />
                    </View>
                    <View style={[styles.messageBubble, styles.aiBubble, styles.typingBubble]}>
                      <Text style={styles.typingText}>Sanasa AI is analyzing...</Text>
                    </View>
                  </View>
                )}
              </ScrollView>
            </View>

            {/* Clean Colorful Input Bar */}
            <View style={styles.inputContainer}>
              <View style={styles.inputWrap}>
                <TextInput
                  style={styles.textInput}
                  placeholder="Ask about vehicle claims, coverages..."
                  placeholderTextColor="#94a3b8"
                  value={inputText}
                  onChangeText={setInputText}
                  multiline
                  maxLength={300}
                  editable={!isLoading}
                />
                <TouchableOpacity
                  style={[
                    styles.sendButton,
                    (!inputText.trim() || isLoading) && styles.sendButtonDisabled,
                  ]}
                  onPress={() => handleSend()}
                  disabled={!inputText.trim() || isLoading}
                  activeOpacity={0.8}
                >
                  {isLoading ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Ionicons name="arrow-up" size={18} color="#ffffff" />
                  )}
                </TouchableOpacity>
              </View>
              <Text style={styles.disclaimerText}>
                Sanasa General Insurance • <Text style={styles.disclaimerAccent}>Motor AI Assistant</Text>
              </Text>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      {/* ─── Full-Screen Normal Live Claim Messenger with Categories ─── */}
      <MobileClaimChatModal
        visible={supportModalVisible}
        onClose={closeMobileSupportChat}
        userRole={userRole}
        onUnreadCountChange={handleUnreadCountChange}
        thirdPartyProfile={thirdPartyProfile}
        thirdPartyVehicles={thirdPartyVehicles}
        thirdPartyClaims={thirdPartyClaims}
      />
    </>
  );
}

const styles = StyleSheet.create({
  /* Floating Action Button */
  fabContainer: {
    position: "absolute",
    right: 18,
    zIndex: 9999,
    alignItems: "center",
  },
  supportFabTouch: {
    borderRadius: 25,
    shadowColor: "#00ddff",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 8,
    elevation: 8,
    marginBottom: 10,
  },
  supportFabCircle: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: "#00ddff",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(255, 255, 255, 0.4)",
  },
  fabTouch: {
    borderRadius: 25,
    shadowColor: "#0284c7",
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.45,
    shadowRadius: 10,
    elevation: 10,
  },
  fabCircle: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    borderWidth: 1.5,
    borderColor: "rgba(255, 255, 255, 0.25)",
  },
  onlineDot: {
    position: "absolute",
    top: 3,
    right: 4,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#10b981",
    borderWidth: 2,
    borderColor: "#0a192f",
  },

  /* Popup Overlay & Sheet */
  popupOverlay: {
    flex: 1,
    backgroundColor: "rgba(10, 25, 47, 0.6)",
    justifyContent: "flex-end",
  },
  backdropDismiss: {
    flex: 1,
  },
  popupSheet: {
    height: SCREEN_H * 0.82,
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 25,
  },

  /* Drag Notch */
  notchContainer: {
    alignItems: "center",
    paddingTop: 8,
    paddingBottom: 4,
    backgroundColor: "#0a192f",
  },
  notchPill: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: "rgba(56, 189, 248, 0.4)",
  },

  /* Gradient Header */
  popupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    paddingTop: 4,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.1)",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  headerAvatar: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    borderWidth: 1.5,
    borderColor: "#00ddff",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  avatarOnlineDot: {
    position: "absolute",
    bottom: -1,
    right: -1,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#10b981",
    borderWidth: 1.5,
    borderColor: "#0f2d4a",
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  headerTitle: {
    color: "#ffffff",
    fontSize: 14.5,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  verifiedBadge: {
    marginTop: 1,
  },
  headerSubtitle: {
    color: "#93c5fd",
    fontSize: 10.5,
    fontWeight: "500",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerActionBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    alignItems: "center",
    justifyContent: "center",
  },

  /* Quick Prompts Bar */
  quickPromptsBar: {
    backgroundColor: "#f8fafc",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    paddingVertical: 7,
  },
  quickPromptsScroll: {
    paddingHorizontal: 14,
    gap: 7,
  },
  quickPromptChip: {
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 2,
    elevation: 1,
  },
  quickPromptText: {
    fontSize: 11,
    fontWeight: "700",
  },

  /* Messages Area */
  messagesWrapper: {
    flex: 1,
    backgroundColor: "#f8fafc",
  },
  messagesScroll: {
    flex: 1,
  },
  messagesContent: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 10,
  },
  messageRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 7,
    marginVertical: 2,
  },
  userMessageRow: {
    justifyContent: "flex-end",
  },
  aiMessageRow: {
    justifyContent: "flex-start",
  },
  aiBubbleAvatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "#0284c7",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 3,
  },
  messageBubble: {
    maxWidth: SCREEN_W * 0.78,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 16,
  },
  userBubble: {
    backgroundColor: "#0f2d4a",
    borderBottomRightRadius: 2,
    shadowColor: "#0f2d4a",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 2,
  },
  aiBubble: {
    backgroundColor: "#ffffff",
    borderBottomLeftRadius: 2,
    borderWidth: 1,
    borderColor: "#e0f2fe",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  typingBubble: {
    backgroundColor: "#ffffff",
    borderStyle: "dashed",
    borderColor: "#bae6fd",
  },
  typingText: {
    fontSize: 11.5,
    color: "#0284c7",
    fontStyle: "italic",
    fontWeight: "500",
  },
  messageText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  userMessageText: {
    color: "#ffffff",
  },
  aiMessageText: {
    color: "#0f172a",
  },
  textLineWrap: {
    marginVertical: 1,
  },
  bulletLineWrap: {
    paddingLeft: 4,
  },
  bulletLine: {
    marginVertical: 1,
  },
  boldText: {
    fontWeight: "800",
  },
  linkBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f0f9ff",
    borderColor: "#bae6fd",
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    marginVertical: 4,
    alignSelf: "flex-start",
  },
  linkBadgeText: {
    fontSize: 11.5,
    color: "#0284c7",
    fontWeight: "700",
    marginLeft: 4,
    textDecorationLine: "underline",
  },
  codeTextPressable: {
    backgroundColor: "#e0f2fe",
    color: "#0369a1",
    fontWeight: "700",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 11.5,
    textDecorationLine: "underline",
  },
  timestampText: {
    fontSize: 9,
    marginTop: 3,
    textAlign: "right",
  },
  userTimestamp: {
    color: "#7dd3fc",
  },
  aiTimestamp: {
    color: "#94a3b8",
  },

  /* Compact Rounded Input Bar */
  inputContainer: {
    backgroundColor: "#ffffff",
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: Platform.OS === "ios" ? 22 : 12,
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "flex-end",
    backgroundColor: "#f8fafc",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    paddingHorizontal: 12,
    paddingVertical: 5,
    gap: 8,
  },
  textInput: {
    flex: 1,
    maxHeight: 80,
    minHeight: 34,
    fontSize: 12.5,
    color: "#0f172a",
    paddingTop: 7,
    paddingBottom: 7,
  },
  sendButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#0284c7",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 1,
  },
  sendButtonDisabled: {
    backgroundColor: "#cbd5e1",
    opacity: 0.6,
  },
  disclaimerText: {
    textAlign: "center",
    fontSize: 9.5,
    color: "#94a3b8",
    marginTop: 5,
    fontWeight: "500",
  },
  disclaimerAccent: {
    color: "#0284c7",
    fontWeight: "700",
  },
  unreadBadge: {
    position: "absolute",
    top: -2,
    right: -2,
    backgroundColor: "#ef4444",
    borderRadius: 10,
    minWidth: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: 1.5,
    borderColor: "#ffffff",
  },
  unreadBadgeText: {
    color: "#ffffff",
    fontSize: 9,
    fontWeight: "800",
  },
  attachButton: {
    padding: 6,
    justifyContent: "center",
    alignItems: "center",
  },
  photoPreviewBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#f1f5f9",
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
  },
  photoThumb: {
    width: 44,
    height: 44,
    borderRadius: 8,
    backgroundColor: "#cbd5e1",
  },
  photoThumbName: {
    fontSize: 12,
    fontWeight: "600",
    color: "#0f172a",
  },
  photoThumbSub: {
    fontSize: 10,
    color: "#64748b",
  },
  removePhotoBtn: {
    padding: 4,
  },
  senderPhotoAvatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    marginRight: 6,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  senderNameLabel: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#0284c7",
    marginBottom: 4,
  },
  attachmentWrapper: {
    marginBottom: 6,
  },
  attachmentImage: {
    width: 180,
    height: 130,
    borderRadius: 10,
    backgroundColor: "#f1f5f9",
  },
  headerPhotoAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    marginRight: 10,
    borderWidth: 1.5,
    borderColor: "#ffffff",
  },
  convPillBar: {
    backgroundColor: "#f1f5f9",
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  convPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
    gap: 6,
  },
  convPillActive: {
    backgroundColor: "#0284c7",
    borderColor: "#0284c7",
  },
  convPillText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#334155",
  },
  convPillTextActive: {
    color: "#ffffff",
  },
  convPillUnread: {
    backgroundColor: "#ef4444",
    borderRadius: 8,
    minWidth: 15,
    height: 15,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  convPillUnreadText: {
    color: "#ffffff",
    fontSize: 9,
    fontWeight: "800",
  },
});
