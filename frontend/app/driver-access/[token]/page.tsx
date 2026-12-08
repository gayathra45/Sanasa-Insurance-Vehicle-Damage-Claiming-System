"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import { useParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { API_URL } from "../../config";
import SimpleLoader from "@/app/Components/SimpleLoader";
import PolicyHolderFooter from "@/app/Components/Policy_Holder/footer";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Car01Icon,
  ShieldCheckIcon,
  File01Icon,
  Upload01Icon,
  UserCheck01Icon,
  Alert02Icon,
  ViewIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CheckmarkCircle01Icon,
  Cancel01Icon,
  Clock01Icon,
  CreditCardIcon,
  Logout01Icon,
  Camera01Icon,
  Call02Icon,
  Building04Icon,
  UserIcon,
  Analytics01Icon,
  AlertCircleIcon,
  Notification01Icon,
  Globe02Icon,
  ArrowDown01Icon,
  BubbleChatIcon,
  SecurityCheckIcon,
  Location01Icon,
  MapIcon,
  Search01Icon,
  Gps01Icon,
  Calendar03Icon,
  PlayIcon,
  Tick01Icon,
  Loading03Icon,
  Download01Icon,
  Menu01Icon
} from "@hugeicons/core-free-icons";
import { getVehicleIconSvg, getVehicleIconContainer, getVehicleTheme } from "@/app/Components/VehicleIcon";
import DriverClaimChat from "@/app/Components/ClaimChat/DriverClaimChat";
import { compressImage } from "@/app/utils/imageCompressor";

function cleanCountry(country?: string): string {
  if (!country) return "Sri Lanka";
  const c = country.toLowerCase();
  if (c.includes("ශ්‍රී ලංකා") || c.includes("இலங்கை") || c.includes("lanka")) {
    return "Sri Lanka";
  }
  return country;
}

function formatPhotonResult(f: any): any {
  const props = f.properties || {};
  const coords = f.geometry?.coordinates || [0, 0];
  const parts = [];
  if (props.name) parts.push(props.name);
  if (props.housenumber && props.street) {
    parts.push(`${props.housenumber} ${props.street}`);
  } else if (props.street) {
    parts.push(props.street);
  } else if (props.housenumber) {
    parts.push(props.housenumber);
  }
  if (props.locality) {
    const loc = props.locality.split(";")[0].trim();
    if (loc) parts.push(loc);
  }
  if (props.district) parts.push(props.district);
  if (props.city) parts.push(props.city);
  if (props.county) parts.push(props.county);
  if (props.state) parts.push(props.state);
  if (props.postcode) parts.push(props.postcode);
  if (props.country) {
    parts.push(cleanCountry(props.country));
  } else {
    parts.push("Sri Lanka");
  }
  const displayName = parts.filter((v, i, self) => self.indexOf(v) === i).join(", ");
  return formatDisplayNameWithCategory({
    display_name: displayName,
    lat: coords[1].toString(),
    lon: coords[0].toString(),
    category_key: props.osm_key,
    category_value: props.osm_value
  });
}

function formatDisplayNameWithCategory(item: any): any {
  if (!item || !item.display_name) return item;
  const key = (item.category_key || "").toLowerCase();
  const value = (item.category_value || "").toLowerCase();
  const parts = item.display_name.split(",");
  let firstName = parts[0]?.trim() || "";
  const firstNameLower = firstName.toLowerCase();
  let modified = false;

  if (key === "railway" && value === "station") {
    if (!firstNameLower.includes("station") && !firstNameLower.includes("railway")) {
      firstName += " Railway Station";
      modified = true;
    }
  } else if (key === "amenity" && value === "police") {
    if (!firstNameLower.includes("police")) {
      firstName += " Police Station";
      modified = true;
    }
  } else if (key === "amenity" && (value === "bus_station" || value === "bus_stop")) {
    if (!firstNameLower.includes("bus")) {
      firstName += value === "bus_stop" ? " Bus Stop" : " Bus Station";
      modified = true;
    }
  } else if (key === "amenity" && value === "hospital") {
    if (!firstNameLower.includes("hospital")) {
      firstName += " Hospital";
      modified = true;
    }
  }
  if (modified) {
    parts[0] = firstName;
    item.display_name = parts.join(", ");
  }
  return item;
}

function areCoordsClose(lat1: string, lon1: string, lat2: string, lon2: string): boolean {
  const threshold = 0.0005; // approx 50m
  return (
    Math.abs(parseFloat(lat1) - parseFloat(lat2)) < threshold &&
    Math.abs(parseFloat(lon1) - parseFloat(lon2)) < threshold
  );
}

function areNamesSimilar(n1: string, n2: string): boolean {
  const name1 = n1.split(",")[0].toLowerCase().trim();
  const name2 = n2.split(",")[0].toLowerCase().trim();
  if (name1 === name2) return true;
  if (name1.includes(name2) || name2.includes(name1)) return true;
  return false;
}

function getResultScore(item: any, queryWords: string[]): number {
  const key = (item.category_key || "").toLowerCase();
  const value = (item.category_value || "").toLowerCase();
  const firstPart = item.display_name.split(",")[0].toLowerCase();
  const restPart = item.display_name.split(",").slice(1).join(",").toLowerCase();

  let score = 0;
  for (const word of queryWords) {
    if (firstPart.includes(word)) score += 25;
    else if (restPart.includes(word)) score += 5;
  }
  if (queryWords.length > 0 && firstPart.includes(queryWords[0])) score += 30;
  const queryStr = queryWords.join(" ");
  if (firstPart === queryStr) score += 40;
  if (queryWords.includes("railway") || queryWords.includes("train")) {
    if (key === "railway") score += 30;
  }
  return score;
}

function getMinMaxDates() {
  const today = new Date();
  const lastWeek = new Date();
  lastWeek.setDate(today.getDate() - 7);

  const formatDateStr = (date: Date) => {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };

  return {
    max: formatDateStr(today),
    min: formatDateStr(lastWeek)
  };
}

function getVehicleEmoji(type?: string): string {
  if (!type) return "🚗";
  const t = type.toLowerCase().trim();
  if (t.includes("suv")) return "🚙";
  if (t.includes("cab") || t.includes("pickup")) return "🛻";
  if (t.includes("van") || t.includes("minibus")) return "🚐";
  if (t.includes("bike") || t.includes("motorcycle") || t.includes("scooter")) return "🏍️";
  if (t.includes("three") || t.includes("rickshaw") || t.includes("tuk")) return "🛺";
  if (t.includes("lorry") || t.includes("truck")) return "🚛";
  if (t.includes("bus")) return "🚌";
  if (t.includes("tractor")) return "🚜";
  return "🚗";
}

const DAMAGE_TYPES = [
  "Accident with another vehicle",
  "Single vehicle collision (e.g. tree, post)",
  "Natural disaster (flood, tree fall)",
  "Vandalism or theft",
  "Other damage"
];

interface AuthorizedVehicle {
  numberPlate: string;
  vehicleType?: string;
  model?: string;
  company?: string;
  year?: string;
  policyNumber?: string;
  policyExpiryDate?: string;
  coverageStatus?: string;
  authorizedSince?: string;
}

interface DriverProfile {
  driverName: string;
  driverNicMasked: string;
  driverNicRaw?: string;
  driverPhone: string;
  driverAddress: string;
  policyHolderName: string;
  policyHolderNicMasked?: string;
  policyHolderNicRaw?: string;
  policyHolderEmail?: string;
  policyHolderPhone?: string;
  branch: string;
  reference: string;
  approvalDate: string;
  status: string;
  authorizedVehicles: AuthorizedVehicle[];
  verificationToken: string;
}

interface ClaimRecord {
  claimNumber: string;
  vehiclePlate: string;
  incidentDate: string;
  incidentTime?: string;
  damageType: string;
  location: string;
  status: string;
  currentStep: number;
  createdAt: string;
  description?: string;
  documentsCount?: number;
  hasInspectionReport?: boolean;
  documentsRequested?: boolean;
  requestedDocuments?: string[];
  accidentPhotos?: {
    front?: string[];
    rear?: string[];
    side?: string[];
  };
  drivingLicense?: {
    front?: string[];
    rear?: string[];
  };
  additionalDocuments?: {
    name: string;
    url: string;
    uploadedAt: string;
    uploadedBy?: string;
  }[];
  messages?: {
    sender: string;
    message: string;
    sentAt: string;
  }[];
}

interface ClaimDetail extends ClaimRecord {
  branch?: string;
  submittedByDriver?: {
    isThirdParty: boolean;
    driverName: string;
    driverNic: string;
    driverPhone: string;
  };
  accidentPhotos?: {
    front?: string[];
    rear?: string[];
    side?: string[];
  };
  drivingLicense?: {
    front?: string[];
    rear?: string[];
  };
  additionalDocuments?: {
    name: string;
    url: string;
    uploadedAt: string;
    uploadedBy?: string;
  }[];
  requestedDocuments?: string[];
  documentsRequested?: boolean;
  messages?: {
    sender: string;
    message: string;
    sentAt: string;
  }[];
}

export interface DriverNotification {
  id: string;
  type: "authorization" | "claim_status" | "document_request" | "chat_message";
  category: "approved" | "urgent" | "status" | "message";
  title: string;
  message: string;
  subText?: string;
  createdAt: string;
  claimNumber?: string;
  actionType: "pass" | "view_claim" | "upload_doc" | "chat";
  actionLabel: string;
  isUrgent: boolean;
}

type TabType = "home" | "notifications" | "vehicles" | "new_claim" | "my_claims" | "chat" | "documents" | "digital_pass";

function formatPlate(plate: string): string {
  if (!plate) return "";
  const cleaned = plate.trim();
  if (cleaned.includes("-")) return cleaned.toUpperCase();
  const m = cleaned.match(/^(.*[A-Za-z]+)(\d+)$/);
  if (m) return `${m[1].trim().toUpperCase()}-${m[2]}`;
  return cleaned.toUpperCase();
}

function formatDate(dateStr?: string): string {
  if (!dateStr) return "Today";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  } catch {
    return dateStr;
  }
}

const driverAccessTranslations = {
  en: {
    hotline: "24H Customer Hotline: +94 112 003 000",
    branch: "Branch",
    callBranch: "Call Branch",
    branches: "Branches",
    branchDirectoryTitle: "Sanasa Regional Branch Contacts & Hotlines",
    branchTitle: "Sanasa Insurance Branch Network",
    branchSearchPlaceholder: "Search city, branch name or district...",
    branchNumber: "Direct Line",
    accessibility: "Accessibility",
    authorizedDriver: "AUTHORIZED DRIVER",
    home: "Home",
    notifications: "Notifications",
    vehicles: "My Vehicles",
    newClaim: "Apply Claim",
    myClaims: "My Claims",
    liveChat: "Live Support",
    digitalPass: "Digital Pass",
    documents: "Documents",
    close: "Close",
    selectThisBranch: "Set as Active Branch",
    activeBranchBadge: "Designated Branch",
    directLines: "Direct Lines",
    address: "Address",
    hours: "Hours",
    quickCall: "Call Now",
    callHotline: "24/7 Hotline"
  },
  si: {
    hotline: "24 පැය පාරිභෝගික සේවය: +94 112 003 000",
    branch: "ශාඛාව",
    callBranch: "ශාඛාව අමතන්න",
    branches: "ශාඛා",
    branchDirectoryTitle: "සනස රක්ෂණ ශාඛා දුරකථන නාමාවලිය",
    branchTitle: "සනස රක්ෂණ ශාඛා ජාලය",
    branchSearchPlaceholder: "නගරය හෝ ශාඛාවේ නම සොයන්න...",
    branchNumber: "සෘජු අංකය",
    accessibility: "ප්‍රවේශ්‍යතාව",
    authorizedDriver: "බලයලත් රියදුරු",
    home: "මුල් පිටුව",
    notifications: "දැනුම්දීම්",
    vehicles: "මගේ වාහන",
    newClaim: "අලුත් හිමිකම්",
    myClaims: "මගේ හිමිකම්",
    liveChat: "සජීවී සහාය",
    digitalPass: "ඩිජිටල් බලපත්‍රය",
    documents: "ලේඛන",
    close: "වසන්න",
    selectThisBranch: "ක්‍රියාකාරී ශාඛාව ලෙස තෝරන්න",
    activeBranchBadge: "නියමිත ශාඛාව",
    directLines: "සෘජු දුරකථන අංක",
    address: "ලිපිනය",
    hours: "වේලාවන්",
    quickCall: "දැන් අමතන්න",
    callHotline: "24/7 ක්ෂණික ඇමතුම්"
  },
  ta: {
    hotline: "24 மணி நேர வாடிக்கையாளர் சேவை: +94 112 003 000",
    branch: "கிளை",
    callBranch: "கிளையை அழைக்க",
    branches: "கிளைகள்",
    branchDirectoryTitle: "சனச கிளை தொலைபேசி அடைவு மற்றும் எண்கள்",
    branchTitle: "சனச காப்பீட்டுக் கிளைகள்",
    branchSearchPlaceholder: "நகரம் அல்லது கிளைப் பெயரைத் தேடுக...",
    branchNumber: "நேரடி எண்",
    accessibility: "அணுகல்தன்மை",
    authorizedDriver: "அங்கீகரிக்கப்பட்ட ஓட்டுநர்",
    home: "முகப்பு",
    notifications: "அறிவிப்புகள்",
    vehicles: "என் வாகனங்கள்",
    newClaim: "புதிய கோரிக்கை",
    myClaims: "என் கோரிக்கைகள்",
    liveChat: "நேரடி உதவி",
    digitalPass: "டிஜிட்டல் அனுமதி",
    documents: "ஆவணங்கள்",
    close: "மூடு",
    selectThisBranch: "செயலில் உள்ள கிளையாக அமைக்கவும்",
    activeBranchBadge: "நியமிக்கப்பட்ட கிளை",
    directLines: "நேரடி எண்கள்",
    address: "முகவரி",
    hours: "நேரம்",
    quickCall: "இப்போது அழைக்கவும்",
    callHotline: "24/7 அவசர உதவி"
  }
};

const SANASA_BRANCHES = [
  {
    id: "colombo",
    name: { en: "Colombo Head Office", si: "කොළඹ ප්‍රධාන කාර්යාලය", ta: "கொழும்பு தலைமை அலுவலகம்" },
    city: "Colombo",
    phone: "+94 112 003 000",
    directLines: ["+94 112 003 001", "+94 112 003 002"],
    address: "No: 172, Elvitigala Mawatha, Colombo 08",
    email: "colombo@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "galle",
    name: { en: "Galle Branch", si: "ගාල්ල ශාඛාව", ta: "காலி கிளை" },
    city: "Galle",
    phone: "+94 912 245 800",
    directLines: ["+94 912 245 801"],
    address: "No: 48, Galle Road, Galle",
    email: "galle@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "kandy",
    name: { en: "Kandy Branch", si: "මහනුවර ශාඛාව", ta: "கண்டி கிளை" },
    city: "Kandy",
    phone: "+94 812 223 456",
    directLines: ["+94 812 223 457"],
    address: "William Gopallawa Mawatha, Kandy",
    email: "kandy@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "matara",
    name: { en: "Matara Branch", si: "මාතර ශාඛාව", ta: "மாத்தறை கிளை" },
    city: "Matara",
    phone: "+94 412 222 333",
    directLines: ["+94 412 222 334"],
    address: "Anagarika Dharmapala Mawatha, Matara",
    email: "matara@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "kurunegala",
    name: { en: "Kurunegala Branch", si: "කුරුණෑගල ශාඛාව", ta: "குருணாகல் கிளை" },
    city: "Kurunegala",
    phone: "+94 372 222 111",
    directLines: ["+94 372 222 112"],
    address: "Colombo Road, Kurunegala",
    email: "kurunegala@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "jaffna",
    name: { en: "Jaffna Branch", si: "යාපනය ශාඛාව", ta: "யாழ்ப்பாணம் கிளை" },
    city: "Jaffna",
    phone: "+94 212 222 789",
    directLines: ["+94 212 222 790"],
    address: "Hospital Road, Jaffna",
    email: "jaffna@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "gampaha",
    name: { en: "Gampaha Branch", si: "ගම්පහ ශාඛාව", ta: "கம்பஹா கிளை" },
    city: "Gampaha",
    phone: "+94 332 222 000",
    directLines: ["+94 332 222 001"],
    address: "Ja-Ela Road, Gampaha",
    email: "gampaha@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "anuradhapura",
    name: { en: "Anuradhapura Branch", si: "අනුරාධපුර ශාඛාව", ta: "அனுராதபுரம் கிளை" },
    city: "Anuradhapura",
    phone: "+94 252 222 555",
    directLines: ["+94 252 222 556"],
    address: "Maithripala Senanayake Mawatha, Anuradhapura",
    email: "anuradhapura@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "kalutara",
    name: { en: "Kalutara Branch", si: "කළුතර ශාඛාව", ta: "களுத்துறை கிளை" },
    city: "Kalutara",
    phone: "+94 342 222 777",
    directLines: ["+94 342 222 778"],
    address: "Galle Road, Kalutara",
    email: "kalutara@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "badulla",
    name: { en: "Badulla Branch", si: "බදුල්ල ශාඛාව", ta: "பதுளை கிளை" },
    city: "Badulla",
    phone: "+94 552 222 999",
    directLines: ["+94 552 222 998"],
    address: "Bandarawela Road, Badulla",
    email: "badulla@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "ratnapura",
    name: { en: "Ratnapura Branch", si: "රත්නපුර ශාඛාව", ta: "இரத்தினபுரி கிளை" },
    city: "Ratnapura",
    phone: "+94 452 222 444",
    directLines: ["+94 452 222 445"],
    address: "Main Street, Ratnapura",
    email: "ratnapura@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  },
  {
    id: "negombo",
    name: { en: "Negombo Branch", si: "මීගමුව ශාඛාව", ta: "நீர்கொழும்பு கிளை" },
    city: "Negombo",
    phone: "+94 312 222 888",
    directLines: ["+94 312 222 889"],
    address: "Greens Road, Negombo",
    email: "negombo@sanasainsurance.lk",
    hours: "8:30 AM - 5:00 PM (Mon - Fri)"
  }
];

export default function ThirdPartyDriverPortalPage() {
  const params = useParams();
  const token = params?.token as string;

  // Session & Auth
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [unassignedCard, setUnassignedCard] = useState<any | null>(null);
  const [isLoggedOut, setIsLoggedOut] = useState(false);

  // Active Tab
  const [activeTab, setActiveTab] = useState<TabType>("home");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Mobile app vs Web preview detection
  const SCLAIM_GO_APK_URL = "https://github.com/gayathra45/Sanasa-Insurance-Vehicle-Damage-Claiming-System/releases/latest/download/Sanasa-SClaim-Go.apk";
  const [showMobileAppPrompt, setShowMobileAppPrompt] = useState(false);
  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [isAppInstalled, setIsAppInstalled] = useState(false);
  const [downloadPromptVisible, setDownloadPromptVisible] = useState(false);
  const [launchingApp, setLaunchingApp] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ua = navigator.userAgent || "";
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    setIsMobileDevice(isMobile);

    // Initial state: do not assume installed on fresh open
    setIsAppInstalled(false);

    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab") as TabType;
    if (tabParam && ["home", "notifications", "vehicles", "new_claim", "my_claims", "chat", "documents", "digital_pass"].includes(tabParam)) {
      setActiveTab(tabParam);
    }

    const alreadyChosen = sessionStorage.getItem("sanasa_driver_preferred_view");
    // If opened on a mobile device and user hasn't explicitly chosen yet, prompt them
    if (isMobile && !alreadyChosen) {
      setShowMobileAppPrompt(true);
    }
  }, []);

  const handleLaunchMobileApp = () => {
    if (typeof window === "undefined" || !token) return;
    const ua = navigator.userAgent || "";
    const isAndroid = /Android/i.test(ua);
    setLaunchingApp(true);
    setDownloadPromptVisible(false);

    let appLaunched = false;
    const onVisibilityChange = () => {
      if (document.hidden) {
        // Native app successfully launched and took OS focus!
        appLaunched = true;
        setIsAppInstalled(true);
        setLaunchingApp(false);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange, { once: true });

    // Fallback: if browser is still visible after 1400ms, the app is NOT installed
    setTimeout(() => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setLaunchingApp(false);
      if (!appLaunched) {
        // App is NOT installed on this device -> show download state & redirect to Expo APK page
        setIsAppInstalled(false);
        setDownloadPromptVisible(true);
        if (typeof window !== "undefined") {
          window.location.href = SCLAIM_GO_APK_URL;
        }
      }
    }, 1400);

    if (isAndroid) {
      // Android Intent URL: attempts to open SClaim Go
      const intentUrl = `intent://driver-access/${token}#Intent;scheme=mobileapp;package=com.sanasainsurance.mobileapp;end`;
      window.location.href = intentUrl;
    } else {
      // iOS / other: attempt custom deep link scheme
      window.location.href = `mobileapp://driver-access/${token}`;
    }
  };

  const handleDownloadApp = () => {
    setDownloadPromptVisible(true);
    if (typeof window !== "undefined") {
      window.location.href = SCLAIM_GO_APK_URL;
    }
  };

  const handleContinueInWeb = () => {
    setShowMobileAppPrompt(false);
    if (typeof window !== "undefined") {
      sessionStorage.setItem("sanasa_driver_preferred_view", "web");
    }
  };


  // Language, Accessibility & Branch Hotline options
  const [lang, setLang] = useState<"en" | "si" | "ta">("en");
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement>(null);

  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [branchSearchQuery, setBranchSearchQuery] = useState("");
  const [selectedBranchOverride, setSelectedBranchOverride] = useState<string>("");

  useEffect(() => {
    const savedLang = localStorage.getItem("language") as "en" | "si" | "ta";
    if (savedLang && (savedLang === "en" || savedLang === "si" || savedLang === "ta")) {
      setLang(savedLang);
    }
  }, []);

  const changeLanguage = (newLang: "en" | "si" | "ta") => {
    setLang(newLang);
    localStorage.setItem("language", newLang);
    window.dispatchEvent(new CustomEvent("language-changed", { detail: newLang }));
    window.dispatchEvent(new Event("languageChange"));
    setLangMenuOpen(false);
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Portal Data
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [vehicles, setVehicles] = useState<AuthorizedVehicle[]>([]);
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [loadingClaims, setLoadingClaims] = useState(false);

  // Documents Filter Tab & Viewer Modal State
  const [docFilterTab, setDocFilterTab] = useState<"all" | "vehicles" | "claims" | "upload">("all");
  const [viewDocModalOpen, setViewDocModalOpen] = useState(false);
  const [viewDocTitle, setViewDocTitle] = useState("");
  const [viewDocSubtitle, setViewDocSubtitle] = useState("");
  const [viewDocFiles, setViewDocFiles] = useState<string[]>([]);
  const [viewDocIndex, setViewDocIndex] = useState(0);
  const [viewDocUploadedBy, setViewDocUploadedBy] = useState("");
  const [viewDocUploadedAt, setViewDocUploadedAt] = useState("");

  const handleOpenDocViewer = (
    title: string,
    files: string[],
    subtitle?: string,
    uploadedBy?: string,
    uploadedAt?: string
  ) => {
    setViewDocTitle(title);
    setViewDocSubtitle(subtitle || "");
    setViewDocFiles(files);
    setViewDocIndex(0);
    setViewDocUploadedBy(uploadedBy || "");
    setViewDocUploadedAt(uploadedAt || "");
    setViewDocModalOpen(true);
  };

  // Notifications State
  const [notifications, setNotifications] = useState<DriverNotification[]>([]);
  const [readNotifIds, setReadNotifIds] = useState<string[]>([]);
  const [notifFilter, setNotifFilter] = useState<"all" | "unread" | "read" | "urgent" | "approved" | "status">("all");
  const [notifSearchQuery, setNotifSearchQuery] = useState("");
  const [loadingNotifs, setLoadingNotifs] = useState(false);

  // Claim Details Modal
  const [selectedClaim, setSelectedClaim] = useState<ClaimDetail | null>(null);
  const [loadingClaimModal, setLoadingClaimModal] = useState(false);

  // Operations Chat Modal (Direct chat with Policyholder, Branch Office & Field Agents)
  const [chatModalOpen, setChatModalOpen] = useState(false);

  // Synchronize driver claim chat with bottom-right floating chat buttons
  useEffect(() => {
    const handleOpenDriverChat = () => {
      setChatTargetClaim(claims[0]?.claimNumber || profile?.reference || "");
      setChatModalOpen(true);
    };
    window.addEventListener("open-driver-chat", handleOpenDriverChat);
    return () => window.removeEventListener("open-driver-chat", handleOpenDriverChat);
  }, [claims, profile]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("driver-chat-modal-state", { detail: { isOpen: chatModalOpen } }));
  }, [chatModalOpen]);
  const [chatTargetClaim, setChatTargetClaim] = useState<string>("");

  // Claim Submission Form States (Full PolicyHolder New_Claim Parity)
  const [claimStep, setClaimStep] = useState<1 | 2>(1);
  const [claimPlate, setClaimPlate] = useState("");
  const [claimDate, setClaimDate] = useState("");
  const [claimTime, setClaimTime] = useState("");
  const [claimDamageType, setClaimDamageType] = useState("");
  const [claimDesc, setClaimDesc] = useState("");
  const [address, setAddress] = useState("Colombo, Sri Lanka");
  const [isLocating, setIsLocating] = useState(false);
  const [latitude, setLatitude] = useState(6.9271);
  const [longitude, setLongitude] = useState(79.8612);
  const [initialCoords, setInitialCoords] = useState({ latitude: 6.9271, longitude: 79.8612 });
  const [modalInitialCoords, setModalInitialCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [showMapModal, setShowMapModal] = useState(false);
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [showResultsDropdown, setShowResultsDropdown] = useState(false);
  const [isUserTyping, setIsUserTyping] = useState(false);

  // Other Vehicles Involved State
  const [otherVehiclesInvolved, setOtherVehiclesInvolved] = useState<"yes" | "no" | "">("");
  const [otherVehiclesCount, setOtherVehiclesCount] = useState<number>(0);
  const [otherVehicles, setOtherVehicles] = useState<{
    vehiclePlate: string;
    insuranceCompany: string;
    policyNumber: string;
    driverName: string;
    licensePhotosPreviews: string[];
    licensePhotosBase64: string[];
    vehiclePhotosPreviews: string[];
    vehiclePhotosBase64: string[];
  }[]>([]);

  // Step 2 Document Upload States
  interface FileUploadState {
    files: File[];
    previews: string[];
  }
  const [accidentFront, setAccidentFront] = useState<FileUploadState>({ files: [], previews: [] });
  const [accidentRear, setAccidentRear] = useState<FileUploadState>({ files: [], previews: [] });
  const [accidentSide, setAccidentSide] = useState<FileUploadState>({ files: [], previews: [] });
  const [licenseFront, setLicenseFront] = useState<FileUploadState>({ files: [], previews: [] });
  const [licenseRear, setLicenseRear] = useState<FileUploadState>({ files: [], previews: [] });
  const [duplicatesMap, setDuplicatesMap] = useState<Record<string, any>>({});
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);

  const [submittingClaim, setSubmittingClaim] = useState(false);
  const [claimFormError, setClaimFormError] = useState("");
  const [submittedClaimNumber, setSubmittedClaimNumber] = useState<string | null>(null);
  const [showSuccessModal, setShowSuccessModal] = useState(false);

  const { min: minDate, max: maxDate } = getMinMaxDates();

  const accidentFrontRef = React.useRef<HTMLInputElement>(null);
  const accidentRearRef = React.useRef<HTMLInputElement>(null);
  const accidentSideRef = React.useRef<HTMLInputElement>(null);
  const licenseFrontRef = React.useRef<HTMLInputElement>(null);
  const licenseRearRef = React.useRef<HTMLInputElement>(null);

  // Document Upload States
  const [uploadTargetClaim, setUploadTargetClaim] = useState("");
  const [docName, setDocName] = useState("");
  const [docFileBase64, setDocFileBase64] = useState("");
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [docUploadSuccess, setDocUploadSuccess] = useState("");
  const [docUploadError, setDocUploadError] = useState("");

  // Toast
  const [toastMessage, setToastMessage] = useState("");

  const triggerToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(""), 4000);
  };

  // 1. Establish Restricted Driver Session on Mount
  useEffect(() => {
    if (!token) return;

    const initSession = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`${API_URL}/third-party/driver-session`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: token.trim() })
        });

        const data = await res.json();
        if (!res.ok) {
          setErrorCode(data.code || null);
          throw new Error(data.error || "Failed to establish secure driver session.");
        }

        if (data.unassignedCard) {
          setUnassignedCard(data.card || { cardId: "SANASA-NFC", status: "Available" });
          return;
        }

        setSessionToken(data.sessionToken);
        sessionStorage.setItem(`sanasa_tp_session_${token}`, data.sessionToken);

        await loadInitialData(data.sessionToken);
      } catch (err: any) {
        setError(err.message || "An unexpected error occurred while connecting to the portal.");
      } finally {
        setLoading(false);
      }
    };

    initSession();
  }, [token]);

  // Load Driver Data
  const fetchDriverNotifications = async (sToken?: string) => {
    const activeToken = sToken || sessionToken;
    if (!activeToken) return;
    try {
      setLoadingNotifs(true);
      const res = await fetch(`${API_URL}/third-party/portal/notifications`, {
        headers: { Authorization: `Bearer ${activeToken}` }
      });
      if (res.ok) {
        const notifData = await res.json();
        if (Array.isArray(notifData.notifications)) {
          setNotifications(notifData.notifications);
        }
      }
    } catch (e) {
      console.warn("Failed to load driver notifications:", e);
    } finally {
      setLoadingNotifs(false);
    }
  };

  const loadInitialData = async (sToken: string) => {
    try {
      // Load saved read notification IDs
      if (typeof window !== "undefined" && token) {
        try {
          const savedRead = localStorage.getItem(`sanasa_tp_read_notifs_${token}`);
          if (savedRead) {
            setReadNotifIds(JSON.parse(savedRead));
          }
        } catch (_) {}
      }

      const [meRes, vehRes, claimsRes, notifRes] = await Promise.all([
        fetch(`${API_URL}/third-party/portal/me`, {
          headers: { Authorization: `Bearer ${sToken}` }
        }),
        fetch(`${API_URL}/third-party/portal/vehicles`, {
          headers: { Authorization: `Bearer ${sToken}` }
        }),
        fetch(`${API_URL}/third-party/portal/claims`, {
          headers: { Authorization: `Bearer ${sToken}` }
        }),
        fetch(`${API_URL}/third-party/portal/notifications`, {
          headers: { Authorization: `Bearer ${sToken}` }
        })
      ]);

      if (meRes.ok) {
        const meData = await meRes.json();
        setProfile(meData.profile);
        if (typeof window !== "undefined") {
          try {
            sessionStorage.setItem("sanasa_tp_driver_profile", JSON.stringify(meData.profile));
          } catch (_) {}
        }
      }
      if (vehRes.ok) {
        const vehData = await vehRes.json();
        setVehicles(vehData.vehicles || []);
        if (vehData.vehicles?.length > 0 && !claimPlate) {
          setClaimPlate(vehData.vehicles[0].numberPlate);
        }
      }
      if (claimsRes.ok) {
        const claimsData = await claimsRes.json();
        setClaims(claimsData.claims || []);
      }
      if (notifRes.ok) {
        const notifData = await notifRes.json();
        if (Array.isArray(notifData.notifications)) {
          setNotifications(notifData.notifications);
        }
      }
    } catch (e) {
      console.error("Failed to load initial driver data:", e);
    }
  };

  // Periodic notifications, claims & authorized vehicles refresh
  useEffect(() => {
    if (!sessionToken) return;
    const interval = setInterval(() => {
      loadInitialData(sessionToken);
    }, 10000);
    return () => clearInterval(interval);
  }, [sessionToken]);

  const markAsRead = (id: string) => {
    if (readNotifIds.includes(id)) return;
    const updated = [...readNotifIds, id];
    setReadNotifIds(updated);
    if (typeof window !== "undefined" && token) {
      try {
        localStorage.setItem(`sanasa_tp_read_notifs_${token}`, JSON.stringify(updated));
      } catch (_) {}
    }
  };

  const toggleReadStatus = (id: string) => {
    let updatedReadIds = [...readNotifIds];
    if (readNotifIds.includes(id)) {
      updatedReadIds = updatedReadIds.filter((item) => item !== id);
    } else {
      updatedReadIds.push(id);
    }
    setReadNotifIds(updatedReadIds);
    if (typeof window !== "undefined" && token) {
      try {
        localStorage.setItem(`sanasa_tp_read_notifs_${token}`, JSON.stringify(updatedReadIds));
      } catch (_) {}
    }
  };

  const markAllAsRead = () => {
    const allIds = notifications.map((n) => n.id);
    setReadNotifIds(allIds);
    if (typeof window !== "undefined" && token) {
      try {
        localStorage.setItem(`sanasa_tp_read_notifs_${token}`, JSON.stringify(allIds));
      } catch (_) {}
    }
    triggerToast("All notifications marked as read.");
  };

  const handleNotificationAction = (notif: DriverNotification) => {
    markAsRead(notif.id);
    if (notif.actionType === "pass") {
      setActiveTab("digital_pass");
    } else if (notif.actionType === "view_claim") {
      if (notif.claimNumber) {
        handleOpenClaimDetails(notif.claimNumber);
      } else {
        setActiveTab("my_claims");
      }
    } else if (notif.actionType === "upload_doc") {
      if (notif.claimNumber) {
        setUploadTargetClaim(notif.claimNumber);
      }
      setActiveTab("documents");
    } else if (notif.actionType === "chat") {
      if (notif.claimNumber) {
        setChatTargetClaim(notif.claimNumber);
      }
      setChatModalOpen(true);
    }
  };

  const unreadCount = useMemo(() => {
    return notifications.filter((n) => !readNotifIds.includes(n.id)).length;
  }, [notifications, readNotifIds]);

  const urgentCount = useMemo(() => {
    return notifications.filter((n) => n.isUrgent || n.category === "urgent").length;
  }, [notifications]);

  const approvedCount = useMemo(() => {
    return notifications.filter((n) => n.category === "approved").length;
  }, [notifications]);

  const statusCount = useMemo(() => {
    return notifications.filter((n) => n.category === "status" || n.category === "message").length;
  }, [notifications]);

  const readCount = useMemo(() => {
    return notifications.filter((n) => readNotifIds.includes(n.id)).length;
  }, [notifications, readNotifIds]);

  const filteredNotifications = useMemo(() => {
    let result = notifications;

    if (notifFilter === "unread") {
      result = notifications.filter((n) => !readNotifIds.includes(n.id));
    } else if (notifFilter === "read") {
      result = notifications.filter((n) => readNotifIds.includes(n.id));
    } else if (notifFilter === "urgent") {
      result = notifications.filter((n) => n.isUrgent || n.category === "urgent");
    } else if (notifFilter === "approved") {
      result = notifications.filter((n) => n.category === "approved");
    } else if (notifFilter === "status") {
      result = notifications.filter((n) => n.category === "status" || n.category === "message");
    }

    if (notifSearchQuery.trim() !== "") {
      const q = notifSearchQuery.toLowerCase().trim();
      result = result.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.message.toLowerCase().includes(q) ||
          (n.subText && n.subText.toLowerCase().includes(q)) ||
          (n.claimNumber && n.claimNumber.toLowerCase().includes(q))
      );
    }

    return result;
  }, [notifications, readNotifIds, notifFilter, notifSearchQuery]);


  const refreshClaims = async () => {
    if (!sessionToken) return;
    setLoadingClaims(true);
    try {
      const res = await fetch(`${API_URL}/third-party/portal/claims`, {
        headers: { Authorization: `Bearer ${sessionToken}` }
      });
      if (res.ok) {
        const data = await res.json();
        setClaims(data.claims || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingClaims(false);
    }
  };

  const handleOpenClaimDetails = async (claimNum: string) => {
    if (!sessionToken) return;
    setLoadingClaimModal(true);
    try {
      const res = await fetch(`${API_URL}/third-party/portal/claims/${claimNum}`, {
        headers: { Authorization: `Bearer ${sessionToken}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load claim details.");
      setSelectedClaim(data.claim);
      setUploadTargetClaim(claimNum);
    } catch (err: any) {
      triggerToast(err.message || "Failed to open claim details.");
    } finally {
      setLoadingClaimModal(false);
    }
  };

  const handleImageFile = (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (val: string) => void
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      triggerToast("Photo size exceeds 5MB limit. Please upload a smaller image.");
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      setter(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  // Message listener for location select from map iframe
  useEffect(() => {
    const handleMapMessage = (event: MessageEvent) => {
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data.latitude && data.longitude) {
          setLatitude(data.latitude);
          setLongitude(data.longitude);
          reverseGeocode(data.latitude, data.longitude);
        }
      } catch (err) {}
    };

    window.addEventListener("message", handleMapMessage);
    return () => window.removeEventListener("message", handleMapMessage);
  }, []);

  // Autocomplete suggestions debouncer
  useEffect(() => {
    if (!isUserTyping || !address || address.trim() === "" || address === "Colombo, Sri Lanka") {
      return;
    }
    const delayDebounceFn = setTimeout(() => {
      geocodeAddressForSuggestions(address);
    }, 250);
    return () => clearTimeout(delayDebounceFn);
  }, [address, isUserTyping]);

  const reverseGeocode = async (lat: number, lon: number) => {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`,
        {
          headers: {
            "Accept-Language": "en",
            "User-Agent": "SanasaInsuranceWebApp/1.0 (contact: support@sanasainsurance.lk)"
          }
        }
      );
      const data = await res.json();
      if (data && data.display_name) {
        setAddress(data.display_name);
      } else {
        setAddress(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);
      }
    } catch (geocodeError) {
      setAddress(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);
    }
  };

  const geocodeAddressForSuggestions = async (addrStr: string) => {
    if (!addrStr || addrStr.trim() === "") return;
    const bbox = "78.5,5.5,82.5,10.5";
    const headers = {
      "User-Agent": "SanasaInsuranceWebApp/1.0 (contact: support@sanasainsurance.lk)"
    };
    const variations = [addrStr];
    const qLower = addrStr.toLowerCase();
    const queryWords = qLower.split(/\s+/).filter((w) => w.length > 0);
    if ((qLower.includes("railway") || qLower.includes("train") || qLower.includes("police") || qLower.includes("bus")) && !qLower.includes("station") && !qLower.includes("stand")) {
      variations.push(addrStr + " station");
    }

    try {
      const fetchPromises = [];
      for (const qVar of variations) {
        const urlNominatim = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(qVar)}&limit=20&countrycodes=lk`;
        const urlPhoton = `https://photon.komoot.io/api/?q=${encodeURIComponent(qVar)}&limit=20&bbox=${bbox}&lang=en`;
        fetchPromises.push(
          fetch(urlNominatim, { headers }).then((r) => r.json().catch(() => [])),
          fetch(urlPhoton).then((r) => r.json().catch(() => ({ features: [] })))
        );
      }
      const fetchResults = await Promise.all(fetchPromises);
      let combined: any[] = [];
      for (let i = 0; i < fetchResults.length; i++) {
        const isPhotonResult = i % 2 === 1;
        const data = fetchResults[i];
        if (isPhotonResult) {
          combined = [...combined, ...(data.features || []).map(formatPhotonResult)];
        } else {
          combined = [...combined, ...(data || []).map((r: any) => formatDisplayNameWithCategory({
            display_name: r.display_name,
            lat: r.lat,
            lon: r.lon,
            category_key: r.class,
            category_value: r.type
          }))];
        }
      }
      combined.sort((a, b) => getResultScore(b, queryWords) - getResultScore(a, queryWords));
      const deduplicated: any[] = [];
      for (const item of combined) {
        const exists = deduplicated.some((d) =>
          (areCoordsClose(d.lat, d.lon, item.lat, item.lon) && areNamesSimilar(d.display_name, item.display_name)) ||
          d.display_name.toLowerCase() === item.display_name.toLowerCase()
        );
        if (!exists) deduplicated.push(item);
      }
      if (deduplicated.length > 0) {
        setSearchResults(deduplicated);
        setShowResultsDropdown(true);
      } else {
        setSearchResults([]);
        setShowResultsDropdown(false);
      }
    } catch (err) {
      console.warn("Suggestions geocoding failed:", err);
    }
  };

  const geocodeAddress = async (addrStr: string) => {
    if (!addrStr || addrStr.trim() === "") return;
    setIsUserTyping(false);
    setShowResultsDropdown(false);
    const bbox = "78.5,5.5,82.5,10.5";
    const headers = {
      "User-Agent": "SanasaInsuranceWebApp/1.0 (contact: support@sanasainsurance.lk)"
    };
    const variations = [addrStr];
    const qLower = addrStr.toLowerCase();
    const queryWords = qLower.split(/\s+/).filter((w) => w.length > 0);
    if ((qLower.includes("railway") || qLower.includes("train") || qLower.includes("police") || qLower.includes("bus")) && !qLower.includes("station") && !qLower.includes("stand")) {
      variations.push(addrStr + " station");
    }

    try {
      const fetchPromises = [];
      for (const qVar of variations) {
        const urlNominatim = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(qVar)}&limit=20&countrycodes=lk`;
        const urlPhoton = `https://photon.komoot.io/api/?q=${encodeURIComponent(qVar)}&limit=20&bbox=${bbox}&lang=en`;
        fetchPromises.push(
          fetch(urlNominatim, { headers }).then((r) => r.json().catch(() => [])),
          fetch(urlPhoton).then((r) => r.json().catch(() => ({ features: [] })))
        );
      }
      const fetchResults = await Promise.all(fetchPromises);
      let combined: any[] = [];
      for (let i = 0; i < fetchResults.length; i++) {
        const isPhotonResult = i % 2 === 1;
        const data = fetchResults[i];
        if (isPhotonResult) {
          combined = [...combined, ...(data.features || []).map(formatPhotonResult)];
        } else {
          combined = [...combined, ...(data || []).map((r: any) => formatDisplayNameWithCategory({
            display_name: r.display_name,
            lat: r.lat,
            lon: r.lon,
            category_key: r.class,
            category_value: r.type
          }))];
        }
      }
      combined.sort((a, b) => getResultScore(b, queryWords) - getResultScore(a, queryWords));
      const deduplicated: any[] = [];
      for (const item of combined) {
        const exists = deduplicated.some((d) =>
          (areCoordsClose(d.lat, d.lon, item.lat, item.lon) && areNamesSimilar(d.display_name, item.display_name)) ||
          d.display_name.toLowerCase() === item.display_name.toLowerCase()
        );
        if (!exists) deduplicated.push(item);
      }

      if (deduplicated.length > 0) {
        setSearchResults(deduplicated);
        setShowResultsDropdown(true);
        const lat = parseFloat(deduplicated[0].lat);
        const lon = parseFloat(deduplicated[0].lon);
        setLatitude(lat);
        setLongitude(lon);
        setInitialCoords({ latitude: lat, longitude: lon });
        setAddress(deduplicated[0].display_name);

        const iframe = document.getElementById("map-iframe") as HTMLIFrameElement;
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage(JSON.stringify({ latitude: lat, longitude: lon }), "*");
        }
        const modalIframe = document.getElementById("modal-map-iframe") as HTMLIFrameElement;
        if (modalIframe && modalIframe.contentWindow) {
          modalIframe.contentWindow.postMessage(JSON.stringify({ latitude: lat, longitude: lon }), "*");
        }
      }
    } catch (err) {
      console.error("Geocoding address failed:", err);
    }
  };

  const handleGPSLocation = () => {
    if (!navigator.geolocation) {
      alert("Geolocation is not supported by your browser.");
      setAddress("123 Galle Road, Colombo, Sri Lanka");
      return;
    }
    setIsLocating(true);

    const getPosition = (options: PositionOptions): Promise<GeolocationPosition> => {
      return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, options);
      });
    };

    const tryGetLocation = async () => {
      try {
        let position;
        try {
          position = await getPosition({ enableHighAccuracy: true, timeout: 5000 });
        } catch (highAccError) {
          position = await getPosition({ enableHighAccuracy: false, timeout: 10000 });
        }
        const { latitude: lat, longitude: lon } = position.coords;
        setLatitude(lat);
        setLongitude(lon);
        setInitialCoords({ latitude: lat, longitude: lon });

        const iframe = document.getElementById("map-iframe") as HTMLIFrameElement;
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage(JSON.stringify({ latitude: lat, longitude: lon }), "*");
        }
        const modalIframe = document.getElementById("modal-map-iframe") as HTMLIFrameElement;
        if (modalIframe && modalIframe.contentWindow) {
          modalIframe.contentWindow.postMessage(JSON.stringify({ latitude: lat, longitude: lon }), "*");
        }
        await reverseGeocode(lat, lon);
      } catch (err: any) {
        alert("Could not retrieve your location. Please check your browser permissions.");
      } finally {
        setIsLocating(false);
      }
    };

    tryGetLocation();
  };

  const checkDuplicateFiles = async (files: File[], previews: string[], typeLabel: string) => {
    if (files.length === 0) return;
    setIsCheckingDuplicates(true);
    try {
      const photosPayload = await Promise.all(
        files.map(async (file, i) => ({
          id: previews[i],
          type: typeLabel,
          base64: await compressImage(file)
        }))
      );
      const res = await fetch(`${API_URL}/policy-holder/check-duplicate-photos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photos: photosPayload })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.hasDuplicate && Array.isArray(data.duplicates)) {
          const newDups: Record<string, any> = {};
          data.duplicates.forEach((d: any) => {
            if (d.id) newDups[d.id] = d;
          });
          setDuplicatesMap((prev) => ({ ...prev, ...newDups }));
        }
      }
    } catch (err) {
      console.warn("Duplicate check error:", err);
    } finally {
      setIsCheckingDuplicates(false);
    }
  };

  const handleStep2FileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: React.Dispatch<React.SetStateAction<FileUploadState>>,
    typeLabel: string,
    isLicense: boolean = false
  ) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (selectedFiles.length === 0) return;
    const newPreviews = selectedFiles.map((file) => URL.createObjectURL(file));

    setter((prev) => ({
      files: [...prev.files, ...selectedFiles],
      previews: [...prev.previews, ...newPreviews]
    }));

    if (!isLicense) {
      await checkDuplicateFiles(selectedFiles, newPreviews, typeLabel);
    }
    e.target.value = "";
  };

  const handleStep2RemoveFile = (
    setter: React.Dispatch<React.SetStateAction<FileUploadState>>,
    index: number
  ) => {
    setter((prev) => {
      const previews = [...prev.previews];
      const removedPreview = previews[index];
      URL.revokeObjectURL(removedPreview);
      previews.splice(index, 1);
      const files = [...prev.files];
      files.splice(index, 1);

      setDuplicatesMap((dMap) => {
        const nextMap = { ...dMap };
        delete nextMap[removedPreview];
        return nextMap;
      });

      return { files, previews };
    });
  };

  const handleCountChange = (count: number) => {
    setOtherVehiclesCount(count);
    setOtherVehicles((prev) => {
      if (count > prev.length) {
        const toAdd = count - prev.length;
        const newItems = Array.from({ length: toAdd }, () => ({
          vehiclePlate: "",
          insuranceCompany: "",
          policyNumber: "",
          driverName: "",
          licensePhotosPreviews: [],
          licensePhotosBase64: [],
          vehiclePhotosPreviews: [],
          vehiclePhotosBase64: []
        }));
        return [...prev, ...newItems];
      } else {
        return prev.slice(0, count);
      }
    });
  };

  const updateOtherVehicleField = (index: number, field: string, val: string) => {
    setOtherVehicles((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: val };
      return next;
    });
  };

  const handleOtherVehiclePhotoUpload = async (
    index: number,
    fieldPrefix: "licensePhotos" | "vehiclePhotos",
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const base64s = await Promise.all(files.map((file) => compressImage(file)));
    const previews = files.map((file) => URL.createObjectURL(file));

    setOtherVehicles((prev) => {
      const next = [...prev];
      const prevPreviews = (next[index] as any)[`${fieldPrefix}Previews`] || [];
      const prevBase64s = (next[index] as any)[`${fieldPrefix}Base64`] || [];

      next[index] = {
        ...next[index],
        [`${fieldPrefix}Previews`]: [...prevPreviews, ...previews],
        [`${fieldPrefix}Base64`]: [...prevBase64s, ...base64s]
      };
      return next;
    });
  };

  const handleOtherVehiclePhotoRemove = (
    index: number,
    fieldPrefix: "licensePhotos" | "vehiclePhotos",
    photoIdx: number
  ) => {
    setOtherVehicles((prev) => {
      const next = [...prev];
      const previews = [...((next[index] as any)[`${fieldPrefix}Previews`] || [])];
      URL.revokeObjectURL(previews[photoIdx]);
      previews.splice(photoIdx, 1);
      const base64s = [...((next[index] as any)[`${fieldPrefix}Base64`] || [])];
      base64s.splice(photoIdx, 1);

      next[index] = {
        ...next[index],
        [`${fieldPrefix}Previews`]: previews,
        [`${fieldPrefix}Base64`]: base64s
      };
      return next;
    });
  };

  // Render Helper for upload cards matching PolicyHolder New_Claim/page1 100%
  const renderUploadCard = (
    label: string,
    state: { files: File[]; previews: string[] },
    stateSetter: React.Dispatch<React.SetStateAction<{ files: File[]; previews: string[] }>>,
    inputRef: React.RefObject<HTMLInputElement | null>,
    isLicense: boolean = false
  ) => {
    const cardText = isLicense ? "Click to upload License Photos" : "Click to upload accident Photos";
    const typeLabel = isLicense ? `License ${label}` : `Accident ${label}`;
    const cardHasDuplicate = !isLicense && state.previews.some((p) => !!duplicatesMap[p]);

    return (
      <div className="flex flex-col flex-1">
        {/* Hidden File Input */}
        <input
          type="file"
          ref={inputRef}
          multiple
          accept="image/*,video/*,application/pdf"
          onChange={(e) => handleStep2FileChange(e, stateSetter, typeLabel, isLicense)}
          className="hidden"
        />

        {state.files.length === 0 ? (
          /* Empty Card State */
          <div
            onClick={() => inputRef.current?.click()}
            className="w-full h-[170px] bg-[#e2e8f0]/60 hover:bg-slate-200/60 border border-slate-300 rounded-3xl flex flex-col items-center justify-center p-4 text-center cursor-pointer transition-all duration-150 active:scale-[0.97] select-none shadow-sm"
          >
            <HugeiconsIcon icon={Camera01Icon} className="w-10 h-10 text-slate-500 mb-2" strokeWidth={1.8} />
            <span className="text-slate-800 text-[14px] font-medium block leading-tight">
              {label}
            </span>
            <span className="text-slate-600 text-[10px] mt-1.5 font-normal leading-tight">
              {cardText}
            </span>
            <span className="text-slate-400 text-[8px] mt-0.5 font-normal leading-tight select-none">
              JPG, PNG, PDF, Video - max 10MB each. Multiple Files Allowed
            </span>
          </div>
        ) : (
          /* Active Card State with Thumbnail Previews */
          <div className={`w-full h-[170px] bg-[#e2e8f0]/40 border ${cardHasDuplicate ? 'border-red-400 ring-2 ring-red-300/50' : 'border-slate-300'} rounded-3xl p-3 flex flex-col justify-between shadow-inner`}>
            <div className="grid grid-cols-3 gap-2 overflow-y-auto h-[95px] pr-1">
              {state.previews.map((preview, idx) => {
                const file = state.files[idx];
                const isVideo = file && file.type.startsWith("video/");
                const dup = !isLicense && duplicatesMap[preview];

                return (
                  <div
                    key={idx}
                    className={`relative aspect-square rounded-xl overflow-hidden bg-slate-200 border ${
                      dup ? "border-2 border-red-500 ring-2 ring-red-400/50" : "border-slate-300"
                    } group`}
                  >
                    {isVideo ? (
                      <div className="w-full h-full flex items-center justify-center bg-slate-800 text-white">
                        <HugeiconsIcon icon={PlayIcon} className="w-6 h-6" strokeWidth={2} />
                      </div>
                    ) : (
                      <img src={preview} alt="upload preview" className="w-full h-full object-cover" />
                    )}

                    {/* Duplicate photo warning banner overlay */}
                    {dup && (
                      <div
                        title={dup.message}
                        className="absolute inset-x-0 bottom-0 bg-red-600/95 text-white text-[8px] font-bold px-1 py-0.5 text-center leading-tight truncate select-none"
                      >
                        ⚠️ #{dup.matchedClaimNumber}
                      </div>
                    )}

                    {/* Delete item overlay */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStep2RemoveFile(stateSetter, idx);
                      }}
                      className="absolute top-1 right-1 bg-red-600 hover:bg-red-700 text-white rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-semibold cursor-pointer border-none shadow"
                    >
                      &times;
                    </button>
                  </div>
                );
              })}
            </div>
            
            {/* Action Bar */}
            <div className="flex items-center justify-between border-t border-slate-300/60 pt-2 mt-2">
              <span className={`text-[11px] font-medium ${cardHasDuplicate ? 'text-red-600 font-bold' : 'text-slate-800'}`}>
                {cardHasDuplicate ? `⚠️ Duplicate Photo Detected` : `${label} (${state.files.length} selected)`}
              </span>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="bg-[#00ddff] hover:bg-[#00c8e6] text-white text-[10px] font-medium py-1 px-3 rounded-full cursor-pointer border-none shadow-sm transition-all"
              >
                Add More
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const handleStep1Next = (e: React.FormEvent) => {
    e.preventDefault();
    setClaimFormError("");
    if (!claimPlate) {
      setClaimFormError("Please select an authorized operating vehicle.");
      return;
    }
    if (!claimDate) {
      setClaimFormError("Please select the incident date.");
      return;
    }
    if (!claimTime) {
      setClaimFormError("Please specify the incident time.");
      return;
    }
    if (!claimDamageType) {
      setClaimFormError("Please select the damage category.");
      return;
    }
    if (!claimDesc.trim() || claimDesc.trim().length < 10) {
      setClaimFormError("Please provide an incident description (minimum 10 characters).");
      return;
    }
    if (!address.trim()) {
      setClaimFormError("Please specify or search the incident location.");
      return;
    }
    if (otherVehiclesInvolved === "yes") {
      for (let i = 0; i < otherVehicles.length; i++) {
        if (!otherVehicles[i].vehiclePlate.trim()) {
          setClaimFormError(`Please enter the vehicle number for Other Vehicle #${i + 1}.`);
          return;
        }
      }
    }
    setClaimStep(2);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleStep2Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingClaim) return;
    setClaimFormError("");

    const dupKeys = Object.keys(duplicatesMap);
    if (dupKeys.length > 0) {
      setClaimFormError("One or more photos were flagged as duplicate. Please remove or replace flagged photos before submitting.");
      return;
    }

    const totalAccidentPhotos =
      accidentFront.files.length + accidentRear.files.length + accidentSide.files.length;
    const totalLicensePhotos =
      licenseFront.files.length + licenseRear.files.length;

    if (totalAccidentPhotos === 0) {
      setClaimFormError("Please upload at least one accident damage photo (Front, Rear, or Side) before submitting.");
      return;
    }
    if (totalLicensePhotos === 0) {
      setClaimFormError("Please upload at least one driving license photo (Front or Rear) before submitting.");
      return;
    }

    setSubmittingClaim(true);
    try {
      const convertFiles = (files: File[]) => Promise.all(files.map((f) => compressImage(f)));
      const [frontB64, rearB64, sideB64, licFrontB64, licRearB64] = await Promise.all([
        convertFiles(accidentFront.files),
        convertFiles(accidentRear.files),
        convertFiles(accidentSide.files),
        convertFiles(licenseFront.files),
        convertFiles(licenseRear.files)
      ]);

      const payload = {
        vehiclePlate: claimPlate,
        incidentDate: claimDate,
        incidentTime: claimTime,
        damageType: claimDamageType,
        description: claimDesc,
        location: address,
        otherVehicleDetails: otherVehiclesInvolved === "yes"
          ? otherVehicles.map((v) => ({
              vehiclePlate: v.vehiclePlate.trim(),
              insuranceCompany: v.insuranceCompany.trim(),
              policyNumber: v.policyNumber.trim(),
              driverName: v.driverName.trim(),
              licensePhotos: v.licensePhotosBase64,
              vehiclePhotos: v.vehiclePhotosBase64
            }))
          : [],
        accidentPhotos: {
          front: frontB64,
          rear: rearB64,
          side: sideB64
        },
        drivingLicense: {
          front: licFrontB64,
          rear: licRearB64
        }
      };

      const res = await fetch(`${API_URL}/third-party/portal/submit-claim`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit claim.");
      }

      setSubmittedClaimNumber(data.claimNumber);
      setShowSuccessModal(true);
      triggerToast(`Claim ${data.claimNumber} successfully lodged!`);
      refreshClaims();
    } catch (err: any) {
      setClaimFormError(err.message || "An unexpected error occurred while submitting claim.");
    } finally {
      setSubmittingClaim(false);
    }
  };

  const handleUploadDocument = async () => {
    setDocUploadError("");
    setDocUploadSuccess("");
    if (!uploadTargetClaim) {
      setDocUploadError("Please specify which claim to attach this document to.");
      return;
    }
    if (!docName.trim() || !docFileBase64) {
      setDocUploadError("Please provide a document title and select a file.");
      return;
    }

    setUploadingDoc(true);
    try {
      const res = await fetch(`${API_URL}/third-party/portal/claims/${uploadTargetClaim}/upload-doc`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`
        },
        body: JSON.stringify({
          documentName: docName.trim(),
          fileBase64: docFileBase64
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to upload document.");

      setDocUploadSuccess(`Document "${docName}" attached to claim ${uploadTargetClaim}.`);
      setDocName("");
      setDocFileBase64("");

      if (selectedClaim && selectedClaim.claimNumber === uploadTargetClaim) {
        setSelectedClaim((prev) =>
          prev ? { ...prev, additionalDocuments: data.additionalDocuments } : null
        );
      }
      refreshClaims();
    } catch (err: any) {
      setDocUploadError(err.message || "Failed to upload document.");
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleLogout = async () => {
    if (sessionToken) {
      try {
        await fetch(`${API_URL}/third-party/portal/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${sessionToken}` }
        });
      } catch (e) {
        console.warn("Logout notify error:", e);
      }
    }
    sessionStorage.removeItem(`sanasa_tp_session_${token}`);
    setSessionToken(null);
    setIsLoggedOut(true);
  };

  const pendingClaimsCount = useMemo(() => {
    return claims.filter((c) => c.status !== "Approved" && c.status !== "Settled" && c.status !== "Rejected").length;
  }, [claims]);

  const approvedClaimsCount = useMemo(() => {
    return claims.filter((c) => c.status === "Approved" || c.status === "Settled").length;
  }, [claims]);

  const t = driverAccessTranslations[lang] || driverAccessTranslations.en;

  const currentBranchName = selectedBranchOverride || profile?.branch || "Galle";
  const matchedBranch = useMemo(() => {
    const cleanCurrent = currentBranchName.toLowerCase().replace(/\s+branch$/i, "").trim();
    return (
      SANASA_BRANCHES.find(
        (b) =>
          b.city.toLowerCase() === cleanCurrent ||
          b.name.en.toLowerCase().includes(cleanCurrent) ||
          cleanCurrent.includes(b.city.toLowerCase())
      ) || SANASA_BRANCHES[1]
    );
  }, [currentBranchName]);

  const filteredBranches = useMemo(() => {
    const q = branchSearchQuery.toLowerCase().trim();
    if (!q) return SANASA_BRANCHES;
    return SANASA_BRANCHES.filter(
      (b) =>
        b.city.toLowerCase().includes(q) ||
        b.name.en.toLowerCase().includes(q) ||
        b.name.si.toLowerCase().includes(q) ||
        b.name.ta.toLowerCase().includes(q) ||
        b.phone.includes(q) ||
        b.address.toLowerCase().includes(q)
    );
  }, [branchSearchQuery]);

  const navLinks: { id: string; label: string; count?: number }[] = [
    { id: "home", label: "Home" },
    { id: "my_claims", label: "My Claims" },
    { id: "vehicles", label: "My Vehicles" },
    { id: "documents", label: "Documents" },
    { id: "digital_pass", label: "Digital Pass" },
  ];

  // Loading Screen
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-slate-800 select-none">
        <SimpleLoader message="Verifying Authorized Driver Pass..." theme="blue" />
      </div>
    );
  }

  // Verified Unassigned Optional NFC Card Screen (before Policyholder assigns a temporary driver)
  if (unassignedCard) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-between font-sans select-none">
        <div className="bg-[#0B1E32] text-white text-xs px-6 py-2.5 flex justify-between items-center">
          <div className="flex items-center gap-2">
            <HugeiconsIcon icon={Call02Icon} className="w-3.5 h-3.5 text-cyan-400" />
            <span>24H Customer Hotline: +94 112 003 000</span>
          </div>
          <span>Sanasa General Insurance</span>
        </div>

        <div className="max-w-md w-full mx-auto my-auto p-6">
          <div className="bg-white border border-emerald-200 rounded-3xl p-8 text-center shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto mb-4">
              <HugeiconsIcon icon={ShieldCheckIcon} className="w-8 h-8" />
            </div>
            <span className="inline-block px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold uppercase tracking-wider mb-3">
              Verified SANASA NFC Card
            </span>
            <h2 className="text-xl font-bold text-slate-900 mb-2">Ready for Driver Assignment</h2>
            <p className="text-slate-500 text-xs leading-relaxed mb-6">
              This reusable SANASA Optional NFC Card is genuine and active, but no temporary driver is currently assigned. Once the policyholder assigns a driver from the SANASA Portal, tapping this card will display the active driver &amp; vehicle insurance pass.
            </p>
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-left text-xs space-y-2.5">
              <div className="flex justify-between text-slate-500">
                <span>Card ID:</span>
                <span className="font-mono text-slate-900 font-bold">{unassignedCard.cardId || "N/A"}</span>
              </div>
              {unassignedCard.policyHolderName && (
                <div className="flex justify-between text-slate-500">
                  <span>Policyholder:</span>
                  <span className="text-slate-800 font-semibold">{unassignedCard.policyHolderName}</span>
                </div>
              )}
              {unassignedCard.branch && (
                <div className="flex justify-between text-slate-500">
                  <span>Issuing Branch:</span>
                  <span className="text-slate-800 font-semibold">{unassignedCard.branch} Branch</span>
                </div>
              )}
              <div className="flex justify-between text-slate-500">
                <span>Card Status:</span>
                <span className="text-emerald-700 font-bold">{unassignedCard.status || "Available"}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Security Reference:</span>
                <span className="font-mono text-slate-800 font-semibold">
                  {unassignedCard.verificationToken || (token ? token.substring(0, 12).toUpperCase() : "N/A")}
                </span>
              </div>
            </div>
          </div>
        </div>

        <PolicyHolderFooter />
      </div>
    );
  }

  /**
   * Blocked / Inactive / Expired NFC Card Guard Screen
   * -------------------------------------------------------------------------
   * Shown whenever backend `/api/third-party/driver-session` rejects the token.
   * Deliberately displays ZERO protected vehicle, policy, or claim details:
   *   - CARD_NOT_ACTIVATED -> "Access Not Activated" (amber shield banner)
   *   - ACCESS_EXPIRED     -> "Access Expired" (orange banner)
   *   - CARD_BLOCKED       -> "Access Temporarily Blocked"
   *   - CARD_REVOKED       -> "Access Link Inactive or Revoked"
   */
  if (error || !sessionToken) {
    const isNotActivated =
      errorCode === "CARD_NOT_ACTIVATED" ||
      (error || "").toLowerCase().includes("not activated");
    const isExpired =
      errorCode === "ACCESS_EXPIRED" ||
      (error || "").toLowerCase().includes("expired");
    const isBlocked =
      errorCode === "CARD_BLOCKED" ||
      (error || "").toLowerCase().includes("blocked");

    const statusBadge = isNotActivated
      ? "INACTIVE – NOT ACTIVATED"
      : isExpired
      ? "ACCESS EXPIRED"
      : isBlocked
      ? "TEMPORARILY BLOCKED"
      : "ACCESS DENIED";

    const headingTitle = isNotActivated
      ? "Access Not Activated"
      : isExpired
      ? "Access Expired"
      : isBlocked
      ? "Access Temporarily Blocked"
      : "Access Link Inactive or Revoked";

    const displayMessage = isNotActivated
      ? "Access Not Activated. This NFC card has not been activated yet. Please contact your Policy Holder or the relevant Branch to activate access."
      : error ||
        "This driver authorization token is no longer active, has expired, or was revoked by the vehicle owner or regional branch.";

    const accentCardBorder = isNotActivated
      ? "border-amber-200"
      : isExpired
      ? "border-orange-200"
      : "border-rose-200";
    const accentIconBox = isNotActivated
      ? "bg-amber-50 border-amber-200 text-amber-600"
      : isExpired
      ? "bg-orange-50 border-orange-200 text-orange-600"
      : "bg-rose-50 border-rose-200 text-rose-600";
    const accentPill = isNotActivated
      ? "bg-amber-100 text-amber-800 border-amber-200"
      : isExpired
      ? "bg-orange-100 text-orange-800 border-orange-200"
      : "bg-rose-100 text-rose-800 border-rose-200";

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-between font-sans select-none">
        <div className="bg-[#0B1E32] text-white text-xs px-6 py-2.5 flex justify-between items-center">
          <div className="flex items-center gap-2">
            <HugeiconsIcon icon={Call02Icon} className="w-3.5 h-3.5 text-cyan-400" />
            <span>24H Customer Hotline: +94 112 003 000</span>
          </div>
          <span>Sanasa General Insurance</span>
        </div>

        <div className="max-w-md w-full mx-auto my-auto p-6">
          <div className={`bg-white border ${accentCardBorder} rounded-3xl p-8 text-center shadow-sm`}>
            <div className={`w-16 h-16 rounded-2xl border ${accentIconBox} flex items-center justify-center mx-auto mb-4`}>
              <HugeiconsIcon icon={Alert02Icon} className="w-8 h-8" />
            </div>
            <span className={`inline-block px-3 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider border mb-3 ${accentPill}`}>
              {statusBadge}
            </span>
            <h2 className="text-xl font-bold text-slate-900 mb-2">{headingTitle}</h2>
            <p className="text-slate-600 text-xs leading-relaxed mb-6">
              {displayMessage}
            </p>
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-left text-xs space-y-2 mb-6">
              <div className="flex justify-between text-slate-500">
                <span>Security Reference:</span>
                <span className="font-mono text-slate-800 font-semibold">{token ? token.substring(0, 12).toUpperCase() : "N/A"}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Hotline Support:</span>
                <span className="text-[#102A43] font-bold">1331 / +94 112 003 000</span>
              </div>
            </div>
          </div>
        </div>

        <PolicyHolderFooter />
      </div>
    );
  }

  // Safe Logout Screen
  if (isLoggedOut) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-between select-none font-sans">
        <div className="bg-[#0B1E32] text-white text-xs px-6 py-2.5 flex justify-between items-center">
          <span>Sanasa General Insurance</span>
          <span>Session Closed</span>
        </div>

        <div className="max-w-md w-full mx-auto my-auto p-6">
          <div className="bg-white border border-slate-200 rounded-3xl p-8 text-center shadow-sm">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto mb-4">
              <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-7 h-7" />
            </div>
            <h2 className="text-lg font-bold text-slate-900 mb-1">Session Closed</h2>
            <p className="text-slate-500 text-xs mb-6">
              You have safely logged out of the Third-Party Driver Portal. To re-access, reopen your secure invitation link.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="w-full py-3 bg-[#102A43] hover:bg-[#163e63] text-white rounded-xl text-xs font-bold transition-all border-none cursor-pointer"
            >
              Re-open Portal
            </button>
          </div>
        </div>

        <PolicyHolderFooter />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans relative select-none">
      
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-20 right-8 z-50 bg-[#00ddff] text-black font-semibold px-6 py-4 rounded-2xl shadow-xl animate-bounce flex items-center gap-3 border-2 border-black">
          <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-6 h-6" strokeWidth={2.5} />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* Smart Mobile Launch / Web Preview Choice Modal (Clean Minimalist Sanasa Design) */}
      {/* ========================================================================= */}
      {showMobileAppPrompt && (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-md rounded-[28px] shadow-2xl border border-slate-100 overflow-hidden animate-in slide-in-from-bottom duration-200">
            {/* Modal Header — System Primary Navy Background */}
            <div className="bg-[#0d2a3a] px-6 py-5 text-white flex items-center justify-between border-b border-white/10">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-white/10 p-2 flex items-center justify-center shrink-0 border border-white/15 shadow-inner">
                  <Image
                    src="/logo.png"
                    alt="Sanasa SClaim Go App"
                    width={32}
                    height={32}
                    className="object-contain w-full h-full"
                  />
                </div>
                <div>
                  <h3 className="font-bold text-sm sm:text-base text-white leading-tight">Sanasa SClaim Go</h3>
                  <p className="text-sky-200/80 text-xs font-medium mt-0.5">Driver Authorization & Claims</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleContinueInWeb}
                className="text-slate-400 hover:text-white bg-white/10 hover:bg-white/20 rounded-full w-8 h-8 flex items-center justify-center border-none cursor-pointer transition-colors"
                title="Continue in browser"
              >
                <HugeiconsIcon icon={Cancel01Icon} className="w-4 h-4" strokeWidth={2.5} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 sm:p-6 space-y-3.5">
              <p className="text-slate-600 text-xs sm:text-[13px] leading-relaxed">
                Choose how you would like to open your authorized vehicle access pass and claim services:
              </p>

              {/* Option 1: Mobile App Selection */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleLaunchMobileApp}
                  disabled={launchingApp}
                  className="w-full text-left p-4 rounded-2xl border-2 border-[#0284c7] bg-sky-50/50 hover:bg-sky-50 active:scale-[0.99] transition-all flex items-start gap-3.5 cursor-pointer group shadow-xs"
                >
                  <div className="w-11 h-11 rounded-2xl bg-white p-1.5 flex items-center justify-center shrink-0 border border-sky-200 shadow-sm group-hover:scale-105 transition-transform">
                    {launchingApp ? (
                      <HugeiconsIcon icon={Loading03Icon} className="animate-spin text-[#0284c7] w-6 h-6" />
                    ) : (
                      <Image
                        src="/logo.png"
                        alt="Mobile App"
                        width={30}
                        height={30}
                        className="object-contain"
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 text-xs sm:text-sm">
                        {isAppInstalled ? "Open in SClaim Go App" : "SClaim Go Mobile App"}
                      </span>
                      <span className="bg-[#0284c7] text-white text-[9px] sm:text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">
                        {isAppInstalled ? "Installed" : "Recommended"}
                      </span>
                    </div>
                    <p className="text-slate-500 text-[11px] sm:text-xs mt-0.5 leading-relaxed">
                      {launchingApp
                        ? "Opening app or checking installation..."
                        : "Fast mobile pass with live GPS tracking, instant camera capture & push alerts."}
                    </p>
                  </div>
                </button>

                {/* If app is not installed, show clean Expo APK downloading alert */}
                {downloadPromptVisible && (
                  <div className="p-3.5 bg-sky-50 border border-sky-200 rounded-2xl text-left space-y-2 animate-in fade-in duration-200">
                    <div className="flex items-center gap-2 text-[#0284c7] text-xs font-bold">
                      <HugeiconsIcon icon={Download01Icon} className="w-4 h-4 shrink-0" strokeWidth={2.2} />
                      <span>Opening SClaim Go APK Download...</span>
                    </div>
                    <p className="text-slate-600 text-[11px] leading-relaxed">
                      App not detected on your device. We are directing you to the official Sanasa SClaim Go APK download page.
                    </p>
                    <a
                      href={SCLAIM_GO_APK_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 w-full py-2 px-3 rounded-xl bg-[#0284c7] hover:bg-sky-700 text-white font-bold text-xs no-underline shadow-xs transition-colors"
                    >
                      <HugeiconsIcon icon={Download01Icon} className="w-3.5 h-3.5" />
                      <span>Download SClaim Go APK</span>
                    </a>
                  </div>
                )}
              </div>

              {/* Option 2: Web Preview */}
              <button
                type="button"
                onClick={handleContinueInWeb}
                className="w-full text-left p-4 rounded-2xl border border-slate-200/90 bg-white hover:bg-slate-50 active:scale-[0.99] transition-all flex items-start gap-3.5 cursor-pointer group shadow-2xs"
              >
                <div className="w-11 h-11 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <HugeiconsIcon icon={Globe02Icon} className="w-5 h-5 text-slate-700" strokeWidth={2} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 text-xs sm:text-sm">Continue in Web Browser</span>
                    <span className="bg-slate-100 text-slate-600 text-[9px] sm:text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0">
                      Web Preview
                    </span>
                  </div>
                  <p className="text-slate-500 text-[11px] sm:text-xs mt-0.5 leading-relaxed">
                    No installation needed. View passes, vehicles and submit claims directly in your browser.
                  </p>
                </div>
              </button>

              <div className="pt-1 text-center">
                <p className="text-[10px] sm:text-[11px] text-slate-400">
                  Prefer not to install? Use <button onClick={handleContinueInWeb} className="font-bold text-slate-600 underline border-none bg-transparent cursor-pointer p-0">Web Preview</button> to access services online.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}


      {/* 1. EXACT POLICYHOLDER NAVBAR (Matching PolicyHolderNavbar component 100%) */}
      {/* ========================================================================= */}
      <nav className="sticky top-0 z-50 w-full bg-white shadow-[0_4px_20px_rgba(0,0,0,0.06)] border-b border-slate-100 transition-all duration-300">
        
        {/* Top Utility Bar (Exact same Vibrant Sky Blue background as Policyholder Navbar) */}
        <div className="bg-[#0284c7] border-b border-sky-600/30 text-white py-1.5 px-3 sm:px-6 md:px-16 flex items-center justify-between text-[11px] sm:text-xs select-none w-full font-medium shadow-inner">
          <div className="flex items-center gap-1 sm:gap-1.5 truncate mr-2">
            <HugeiconsIcon icon={Call02Icon} className="w-3.5 h-3.5 text-sky-100 shrink-0" strokeWidth={2} />
            <span className="text-white truncate">
              <span className="hidden sm:inline">{t.hotline}</span>
              <span className="inline sm:hidden">+94 112 003 000</span>
            </span>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-4 shrink-0">
            {/* Branch Button */}
            <button
              type="button"
              onClick={() => {
                setBranchSearchQuery("");
                setBranchModalOpen(true);
              }}
              className="flex items-center gap-1 text-white hover:text-sky-100 transition-colors border-none bg-transparent cursor-pointer focus:outline-none select-none text-[11px] sm:text-xs font-medium"
            >
              <HugeiconsIcon icon={Building04Icon} className="w-3.5 h-3.5 text-sky-100" strokeWidth={2} />
              <span>{t.branches}</span>
            </button>

            {/* Divider */}
            <span className="h-3 w-px bg-white/25" />

            {/* Language Selector */}
            <div className="relative" ref={langMenuRef}>
              <button
                type="button"
                onClick={() => setLangMenuOpen((prev) => !prev)}
                className="flex items-center gap-1 text-white hover:text-sky-100 transition-colors border-none bg-transparent cursor-pointer focus:outline-none select-none text-[11px] sm:text-xs font-medium"
              >
                <HugeiconsIcon icon={Globe02Icon} className="w-3.5 h-3.5 text-sky-100" strokeWidth={2} />
                <span className="uppercase">{lang === "si" ? "සිං" : lang === "ta" ? "தமி" : "EN"}</span>
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className={`w-3 h-3 text-sky-100 transition-transform duration-200 ${langMenuOpen ? 'rotate-180' : ''}`}
                  strokeWidth={2.5}
                />
              </button>

              {langMenuOpen && (
                <div className="absolute right-0 mt-2 w-32 bg-white rounded-2xl shadow-[0_8px_30px_rgba(0,0,0,0.15)] border border-slate-100 py-1.5 z-50 text-slate-800 animate-in fade-in slide-in-from-top-2 duration-150">
                  <button
                    type="button"
                    onClick={() => changeLanguage("en")}
                    className={`flex items-center justify-between w-full px-4 py-2 hover:bg-slate-50 hover:text-cyan-600 font-semibold text-xs transition-colors cursor-pointer border-none bg-transparent ${lang === "en" ? "text-cyan-600" : ""}`}
                  >
                    <span>English</span>
                    {lang === "en" && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => changeLanguage("si")}
                    className={`flex items-center justify-between w-full px-4 py-2 hover:bg-slate-50 hover:text-cyan-600 font-semibold text-xs transition-colors cursor-pointer border-none bg-transparent ${lang === "si" ? "text-cyan-600" : ""}`}
                  >
                    <span>සිංහල</span>
                    {lang === "si" && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => changeLanguage("ta")}
                    className={`flex items-center justify-between w-full px-4 py-2 hover:bg-slate-50 hover:text-cyan-600 font-semibold text-xs transition-colors cursor-pointer border-none bg-transparent ${lang === "ta" ? "text-cyan-600" : ""}`}
                  >
                    <span>தமிழ்</span>
                    {lang === "ta" && <span>✓</span>}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Main Navbar Row (Logo, Navigation Links with Underline, Orange New Claim Button, Profile) */}
        <div className="py-2.5 px-3 sm:px-6 md:px-16 flex items-center justify-between w-full">
          {/* Logo */}
          <div className="flex items-center">
            <button
              onClick={() => setActiveTab("home")}
              className="bg-transparent border-none p-0 cursor-pointer"
            >
              <Image
                src="/logo.png"
                alt="Sanasa General Insurance"
                width={100}
                height={40}
                className="object-contain h-auto max-w-[85px] sm:max-w-[100px]"
                priority
              />
            </button>
          </div>

          {/* Desktop Navigation Links — Exact Homepage/PolicyHolder Style */}
          <div className="hidden md:flex items-center gap-4 lg:gap-6 text-sm lg:text-base">
            {navLinks.map((link) => {
              const active = activeTab === link.id;
              const hasBadge = !!link.count && link.count > 0;
              return (
                <button
                  key={link.id}
                  onClick={() => setActiveTab(link.id as TabType)}
                  className={`relative py-2 font-semibold whitespace-nowrap transition-colors duration-200 border-none bg-transparent cursor-pointer flex items-center gap-1.5 ${
                    active ? "text-[#0d2a3a]" : "text-slate-600 hover:text-[#0284c7]"
                  }`}
                >
                  <span>{link.label}</span>
                  {hasBadge && (
                    <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-500 text-white leading-none flex items-center justify-center animate-pulse shadow-xs">
                      {link.count}
                    </span>
                  )}
                  {active && (
                    <span className="absolute bottom-0 left-0 w-full h-[3px] rounded-full bg-[#0d2a3a] transition-all duration-200" />
                  )}
                </button>
              );
            })}

            {/* Orange New Claim Pill Button (Signature Policyholder Navbar Element) */}
            <button
              onClick={() => setActiveTab("new_claim")}
              className="inline-flex items-center justify-center font-semibold bg-[#ff9800] hover:bg-[#ff8f00] text-white shadow-sm hover:shadow transition-all duration-200 border-none cursor-pointer rounded-full hover:-translate-y-0.5 active:translate-y-0 active:scale-95 ml-2 px-5 py-1.5 text-sm md:text-[15px]"
            >
              New Claim
            </button>
          </div>

          {/* Right Action Icons & Driver Profile */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            {/* Direct Notification Bell Quick Access */}
            <button
              onClick={() => setActiveTab("notifications")}
              className={`relative p-2 rounded-xl transition-all border cursor-pointer ${
                activeTab === "notifications"
                  ? "bg-sky-50 border-sky-300 text-sky-700 shadow-xs"
                  : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-600 hover:text-slate-900"
              }`}
              title="Driver Notifications"
            >
              <HugeiconsIcon icon={Notification01Icon} className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-rose-600 text-white text-[10px] font-black rounded-full flex items-center justify-center animate-pulse shadow-sm">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-100 border border-slate-200 text-[#0d2a3a] flex items-center justify-center font-bold text-xs shrink-0">
                {profile?.driverName ? profile.driverName.charAt(0).toUpperCase() : "D"}
              </div>
              <div className="hidden sm:block text-left">
                <span className="text-xs font-bold text-slate-800 block leading-tight">
                  {profile?.driverName}
                </span>
                <span className="text-[10px] text-emerald-600 font-semibold block leading-tight">
                  Authorized Driver
                </span>
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-semibold transition-all cursor-pointer"
              title="Logout"
            >
              <HugeiconsIcon icon={Logout01Icon} className="w-3.5 h-3.5 text-rose-600" />
              <span className="hidden sm:inline">Logout</span>
            </button>

            {/* Hamburger Menu Icon for Mobile View (Matching Policyholder Navbar 3 Slide Icon) */}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="md:hidden flex items-center justify-center p-1.5 sm:p-2 rounded-xl text-slate-700 hover:bg-slate-100 hover:text-black focus:outline-none transition-all duration-200 cursor-pointer border-none bg-transparent"
              aria-label="Toggle Navigation Menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? (
                <HugeiconsIcon icon={Cancel01Icon} className="w-6 h-6 sm:w-7 sm:h-7" strokeWidth={2} />
              ) : (
                <HugeiconsIcon icon={Menu01Icon} className="w-6 h-6 sm:w-7 sm:h-7" strokeWidth={2} />
              )}
            </button>
          </div>
        </div>

        {/* Mobile Dropdown Navigation Menu — Exact Policyholder Navbar Content Design */}
        {mobileMenuOpen && (
          <div className="md:hidden absolute top-full left-0 w-full bg-white/95 backdrop-blur-md border-b border-gray-200 py-4 px-6 flex flex-col gap-2.5 shadow-[0_10px_20px_rgba(0,0,0,0.08)] z-50 transition-all duration-300">
            {navLinks.map((link) => {
              const active = activeTab === link.id;
              return (
                <button
                  key={link.id}
                  onClick={() => {
                    setActiveTab(link.id as TabType);
                    setMobileMenuOpen(false);
                  }}
                  className={`font-semibold text-base py-2.5 px-4 rounded-xl transition-all duration-200 text-left flex items-center justify-between border-none cursor-pointer w-full ${
                    active
                      ? "bg-slate-100/90 text-[#0d2a3a] border-l-4 border-[#0d2a3a]"
                      : "text-slate-600 hover:text-[#0284c7] hover:bg-slate-50 bg-transparent"
                  }`}
                >
                  <span>{link.label}</span>
                  {!!link.count && link.count > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-500 text-white">
                      {link.count}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Mobile Actions: Live Support & New Claim matching Policyholder */}
            <div className="pt-2 border-t border-slate-100 flex flex-col gap-2.5">
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setChatModalOpen(true);
                }}
                className="w-full text-center font-bold text-sm py-2.5 px-4 rounded-2xl bg-sky-50 hover:bg-sky-100 text-[#0284c7] border border-sky-200 flex items-center justify-center gap-2 cursor-pointer transition-all duration-150"
              >
                <HugeiconsIcon icon={BubbleChatIcon} className="w-4 h-4 text-[#0284c7]" strokeWidth={2.4} />
                <span>Live Support Chat</span>
              </button>

              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveTab("new_claim");
                }}
                className="w-full text-center font-semibold text-base py-2.5 px-4 rounded-2xl bg-[#ff9800] hover:bg-[#ff8f00] text-white shadow-sm transition-all duration-200 border-none cursor-pointer"
              >
                New Claim
              </button>
            </div>
          </div>
        )}

        {/* Mobile Tab Row */}
        <div className="md:hidden flex items-center gap-1.5 px-3 py-2 border-t border-slate-100 overflow-x-auto no-scrollbar scroll-smooth">
          {navLinks.map((link) => (
            <button
              key={link.id}
              onClick={() => setActiveTab(link.id as TabType)}
              className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap border-none flex items-center gap-1.5 ${
                activeTab === link.id ? "bg-[#0d2a3a] text-white" : "bg-slate-100 text-slate-600"
              }`}
            >
              <span>{link.label}</span>
              {!!link.count && link.count > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-rose-500 text-white leading-none">
                  {link.count}
                </span>
              )}
            </button>
          ))}
          <button
            onClick={() => setActiveTab("new_claim")}
            className="px-3 py-1 rounded-full text-xs font-semibold bg-[#ff9800] text-white whitespace-nowrap border-none"
          >
            New Claim
          </button>
        </div>
      </nav>

      {/* ========================================================================= */}
      {/* 2. SIGNATURE CURVED HEADER BANNER (Policyholder Signature Design for Third-Party User) */}
      {/* ========================================================================= */}
      {/* ========================================================================= */}
      {/* 2. TAB-SPECIFIC SIGNATURE HEADERS (Each Tab Matches Its Policy Holder Screen) */}
      {/* ========================================================================= */}
      
      {/* HOME TAB: Full Hero Banner with Policyholder Association */}
      {activeTab === "home" && (
        <header className="relative w-full h-auto min-h-[380px] md:h-[420px] rounded-b-[40px] md:rounded-b-[90px] overflow-hidden shadow-[0_15px_30px_rgba(0,0,0,0.08)] bg-[url('/policy1.jpg')] bg-cover bg-center">
          <div className="absolute inset-0 bg-gradient-to-r from-slate-950/95 via-slate-950/80 to-transparent" />
          <div className="relative z-10 max-w-7xl mx-auto h-full px-4 sm:px-6 md:px-16 pt-6 sm:pt-10 pb-8 sm:pb-12 flex flex-col justify-between">
            <div>
              <div className="inline-block border-b-3 border-[#00ddff] pb-1.5 mb-2">
                <h2 className="text-white text-xl md:text-2xl font-bold tracking-tight">
                  Welcome back, {profile?.driverName} !
                </h2>
              </div>
              <p className="text-slate-200 text-[13px] md:text-sm font-normal tracking-wide mt-1">
                Your driver authorization is active under policyholder{" "}
                <strong className="text-white">{profile?.policyHolderName}</strong> for Sanasa{" "}
                <strong className="text-white">{profile?.branch}</strong> Branch.
              </p>
            </div>

            <div className="my-auto max-w-4xl mx-auto text-center px-2 sm:px-4 py-4 sm:py-0">
              <h1 className="text-sm sm:text-base md:text-xl font-medium text-slate-100/90 leading-relaxed tracking-normal">
                An authorized third-party driver claim with Sanasa General Insurance Company Limited enables fast-track vehicle inspection and settlement for authorized vehicles.
              </h1>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap justify-center gap-3 sm:gap-6 mt-2 w-full max-w-md mx-auto">
              <button
                onClick={() => setActiveTab("new_claim")}
                className="bg-red-600 hover:bg-red-700 text-white font-bold text-sm sm:text-base md:text-lg px-6 sm:px-10 py-3.5 sm:py-5 rounded-full transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.97] border-none flex-1 sm:flex-none text-center cursor-pointer"
                style={{ boxShadow: "0 8px 25px rgba(220, 38, 38, 0.65)" }}
              >
                New Claim
              </button>
              <button
                onClick={() => setActiveTab("digital_pass")}
                className="bg-[#1fcbf2] hover:bg-[#00b2d6] text-white font-bold text-sm sm:text-base md:text-lg px-6 sm:px-10 py-3.5 sm:py-5 rounded-full transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.97] border-none flex-1 sm:flex-none text-center cursor-pointer"
                style={{ boxShadow: "0 8px 25px rgba(31, 203, 242, 0.65)" }}
              >
                Digital Pass
              </button>
            </div>
          </div>
        </header>
      )}

      {/* MY VEHICLES TAB: Policy Holder MyVehicles Authentic Header */}
      {activeTab === "vehicles" && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
          <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/policy1.jpg')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
            <div className="absolute inset-0 bg-slate-900/35" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
          </div>
          <header className="relative z-10 h-auto min-h-[170px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
            <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-tight">
              My Vehicles
            </h1>
            <p className="text-slate-200 text-xs md:text-sm font-semibold mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
              Authorized vehicles under policyholder {profile?.policyHolderName || "Policy Holder"}
            </p>
          </header>
        </div>
      )}

      {/* MY CLAIMS TAB: Policy Holder My_claims Authentic Header */}
      {activeTab === "my_claims" && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
          <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/myclaim.png')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
            <div className="absolute inset-0 bg-slate-900/35" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
          </div>
          <header className="relative z-10 h-auto min-h-[170px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
            <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-tight">
              My Claims
            </h1>
            <p className="text-slate-200 text-xs md:text-sm font-normal mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
              Track and manage all third-party insurance claims in one place
            </p>
          </header>
        </div>
      )}

      {/* DIGITAL PASS TAB: Policy Holder Style Digital Pass Header */}
      {activeTab === "digital_pass" && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
          <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/policy1.jpg')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
            <div className="absolute inset-0 bg-slate-900/35" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
          </div>
          <header className="relative z-10 h-auto min-h-[170px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
            <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-tight">
              Official Digital Driver Pass
            </h1>
            <p className="text-slate-200 text-xs md:text-sm font-semibold mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
              Authorized credentials verified by Sanasa General Insurance ({profile?.branch} Branch)
            </p>
          </header>
        </div>
      )}

      {/* DOCUMENTS TAB: Policy Holder Style Curved Header */}
      {activeTab === "documents" && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
          <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/policy1.jpg')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
            <div className="absolute inset-0 bg-slate-900/35" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
          </div>
          <header className="relative z-10 h-auto min-h-[170px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
            <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-tight">
              My Documents
            </h1>
            <p className="text-slate-200 text-xs md:text-sm font-semibold mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
              Assigned vehicles insurance policies and claim verification evidence
            </p>
          </header>
        </div>
      )}

      {/* NOTIFICATIONS TAB: Authentic Policy Holder Styled Curved Header */}
      {activeTab === "notifications" && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
          <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/contact_border.jpeg')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
            <div className="absolute inset-0 bg-slate-900/35" />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
          </div>

          <header className="relative z-10 h-auto min-h-[170px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
            <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-tight">
              Notifications
            </h1>
            <p className="text-slate-200 text-xs md:text-sm font-normal mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
              {loadingNotifs
                ? "Loading updates..."
                : notifications.length > 0
                ? `You have ${unreadCount} unread update${unreadCount === 1 ? "" : "s"}`
                : "All caught up with claim and authorization updates"}
            </p>
          </header>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 3. MAIN CONTAINER & HOME STAT CARDS */}
      {/* ========================================================================= */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 md:px-16 py-6 sm:py-8 md:py-10 pb-28 md:pb-12 relative z-20">
        
        {/* Three Stat Cards - ONLY DISPLAYED ON HOME TAB */}
        {activeTab === "home" && (
          <section className="-mt-[60px] md:-mt-[50px] grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
            <button
              onClick={() => setActiveTab("my_claims")}
              className="bg-white px-5 py-6 rounded-[24px] border border-slate-100 shadow-[0_12px_32px_rgba(0,0,0,0.06)] flex items-center justify-start gap-4 hover:shadow-[0_12px_32px_rgba(0,0,0,0.1)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 text-left border-none cursor-pointer"
            >
              <div className="text-slate-400 flex-shrink-0">
                <HugeiconsIcon icon={Analytics01Icon} className="w-11 h-11 text-orange-500" strokeWidth={2} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-3xl font-bold text-slate-800 tracking-tight leading-none mb-1">{claims.length}</h3>
                <p className="text-slate-500 font-semibold text-[10px] md:text-xs uppercase tracking-wider leading-tight">Total Claims</p>
              </div>
            </button>

            {/* In Progress */}
            <button
              onClick={() => setActiveTab("my_claims")}
              className="bg-white px-5 py-6 rounded-[24px] border border-slate-100 shadow-[0_12px_32px_rgba(0,0,0,0.06)] flex items-center justify-start gap-4 hover:shadow-[0_12px_32px_rgba(0,0,0,0.1)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 text-left border-none cursor-pointer"
            >
              <div className="text-slate-400 flex-shrink-0">
                <HugeiconsIcon icon={Clock01Icon} className="w-11 h-11 text-cyan-500" strokeWidth={2} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-3xl font-bold text-slate-800 tracking-tight leading-none mb-1">{pendingClaimsCount}</h3>
                <p className="text-slate-500 font-semibold text-[10px] md:text-xs uppercase tracking-wider leading-tight">In Progress</p>
              </div>
            </button>

            {/* Approved */}
            <button
              onClick={() => setActiveTab("my_claims")}
              className="bg-white px-5 py-6 rounded-[24px] border border-slate-100 shadow-[0_12px_32px_rgba(0,0,0,0.06)] flex items-center justify-start gap-4 hover:shadow-[0_12px_32px_rgba(0,0,0,0.1)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 text-left border-none cursor-pointer"
            >
              <div className="text-slate-400 flex-shrink-0">
                <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-11 h-11 text-emerald-500" strokeWidth={2} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-3xl font-bold text-slate-800 tracking-tight leading-none mb-1">{approvedClaimsCount}</h3>
                <p className="text-slate-500 font-semibold text-[10px] md:text-xs uppercase tracking-wider leading-tight">Approved Claims</p>
              </div>
            </button>
          </section>
        )}

        {/* ========================================================================= */}
        {/* TAB 1: HOME (Exact Policyholder Home Grid: Notifications + Registered Vehicles) */}
        {/* ========================================================================= */}
        {activeTab === "home" && (
          <div className="space-y-10">
            {/* Top Row: Recent Notifications (7 cols) & Authorized Vehicles (5 cols) */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
              
              {/* Left Column (7 cols): Notifications & Claim Updates */}
              <div className="lg:col-span-7">
                <div className="flex items-center justify-between mb-6 select-none">
                  <div className="flex items-center gap-2.5">
                    <HugeiconsIcon icon={Notification01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.5} />
                    <h2 className="text-xl md:text-2xl font-bold text-slate-800 tracking-tight">
                      Recent Notifications & Requests
                    </h2>
                  </div>
                  <button
                    onClick={() => setActiveTab("notifications")}
                    className="text-xs font-semibold text-sky-600 hover:text-sky-800 flex items-center gap-1 border-none bg-transparent cursor-pointer"
                  >
                    View All ({notifications.length}) &rarr;
                  </button>
                </div>

                <div className="flex flex-col gap-6">
                  {claims.length > 0 ? (
                    claims.slice(0, 3).map((claim) => (
                      <div
                        key={claim.claimNumber}
                        className="bg-white border-2 border-slate-100 rounded-[24px] p-6 shadow-[0_8px_30px_rgba(0,0,0,0.02)] flex flex-col justify-between min-h-[140px]"
                      >
                        <div className="flex items-start gap-3.5">
                          <div className="p-2 bg-blue-100 rounded-xl text-blue-600 flex-shrink-0 mt-0.5">
                            <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-6 h-6" strokeWidth={2} />
                          </div>
                          <div className="flex-1">
                            <div className="flex items-center justify-between">
                              <h4 className="text-slate-900 font-semibold text-base leading-none">
                                Claim {claim.claimNumber} Status: {claim.status}
                              </h4>
                              <span className="text-[11px] text-slate-400 font-medium">
                                {claim.incidentDate}
                              </span>
                            </div>
                            <p className="text-slate-600 text-xs md:text-sm mt-2 leading-relaxed">
                              Vehicle {claim.vehiclePlate} • {claim.damageType} lodged for {claim.location}. Branch reviewing inspection details.
                            </p>
                          </div>
                        </div>

                        <div className="flex justify-end gap-3 mt-4 pt-3 border-t border-slate-100">
                          <button
                            onClick={() => handleOpenClaimDetails(claim.claimNumber)}
                            className="px-4 py-1.5 bg-[#0d2a3a] text-white text-xs font-semibold rounded-xl hover:bg-slate-800 transition-all cursor-pointer border-none"
                          >
                            View Details
                          </button>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="bg-white border border-slate-100 rounded-[24px] p-8 text-center text-slate-400 shadow-sm">
                      <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-8 h-8 mx-auto mb-2 text-emerald-500" />
                      <p className="text-sm font-semibold text-slate-700">No pending notifications</p>
                      <p className="text-xs text-slate-400 mt-1">All authorized vehicle claims are up to date.</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column (5 cols): Permitted Registered Vehicles */}
              <div className="lg:col-span-5">
                <div className="flex items-center justify-between mb-6 select-none">
                  <div className="flex items-center gap-2.5">
                    <HugeiconsIcon icon={Car01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.5} />
                    <h2 className="text-xl md:text-2xl font-bold text-slate-800 tracking-tight">
                      Authorized Vehicles
                    </h2>
                  </div>
                  <button
                    onClick={() => setActiveTab("vehicles")}
                    className="text-xs font-semibold text-[#0284c7] hover:underline bg-transparent border-none cursor-pointer"
                  >
                    View All ({vehicles.length})
                  </button>
                </div>

                <div className="flex flex-col gap-4">
                  {vehicles.map((v) => {
                    const theme = getVehicleTheme(v.vehicleType || "Car");
                    return (
                      <div
                        key={v.numberPlate}
                        className="bg-white rounded-[24px] border border-slate-100 p-5 shadow-[0_8px_30px_rgba(0,0,0,0.02)] flex items-center justify-between gap-4 hover:shadow-md transition-all duration-200"
                      >
                        <div className="flex items-center gap-4">
                          <div className={`w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 ${theme.bg} ${theme.border} border`}>
                            {getVehicleIconSvg(v.vehicleType || "Car", `w-6 h-6 ${theme.text}`)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-xs bg-slate-900 text-white px-2 py-0.5 rounded-md">
                                {formatPlate(v.numberPlate)}
                              </span>
                              <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                Active
                              </span>
                            </div>
                            <h4 className="font-bold text-slate-800 text-sm mt-1">{v.company} {v.model}</h4>
                            <p className="text-[11px] text-slate-400">{v.vehicleType} • {v.year}</p>
                          </div>
                        </div>

                        <button
                          onClick={() => {
                            setClaimPlate(v.numberPlate);
                            setActiveTab("new_claim");
                          }}
                          className="px-3.5 py-2 bg-[#ff9800] hover:bg-[#ff8f00] text-white text-xs font-bold rounded-xl border-none cursor-pointer shadow-sm hover:scale-105 active:scale-95 transition-all"
                        >
                          Claim
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

            </section>

            {/* Full-Width Redesigned Driver Authorization Scope & Limitations Section */}
            <section className="w-full">
              <div className="bg-white border border-slate-200/90 rounded-2xl sm:rounded-[32px] p-4 sm:p-6 md:p-8 shadow-[0_12px_40px_rgba(0,0,0,0.03)] relative overflow-hidden select-none">
                {/* Ambient Decorative Backdrops */}
                <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-bl from-sky-100/40 via-indigo-50/20 to-transparent rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
                <div className="absolute bottom-0 left-0 w-96 h-96 bg-gradient-to-tr from-emerald-100/30 via-slate-50/20 to-transparent rounded-full blur-3xl pointer-events-none -ml-20 -mb-20" />

                {/* Card Header (Full Width) */}
                <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-5 pb-5 sm:pb-6 border-b border-slate-100">
                  <div className="flex items-start sm:items-center gap-3.5 sm:gap-4">
                    <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-br from-[#0d2a3a] via-[#103a52] to-[#0284c7] text-white flex items-center justify-center flex-shrink-0 shadow-lg shadow-sky-900/20">
                      <HugeiconsIcon icon={SecurityCheckIcon} className="w-5 h-5 sm:w-6 sm:h-6 text-cyan-300" strokeWidth={2.2} />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
                        <h3 className="text-base sm:text-lg md:text-xl font-bold text-slate-900 tracking-tight leading-snug">
                          Driver Authorization Scope & Limitations
                        </h3>
                        <span className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold bg-slate-900 text-white shadow-2xs whitespace-nowrap">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          <span>Underwriter Verified</span>
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200 whitespace-nowrap">
                          Authorized Third-Party Driver
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-slate-500 mt-1">
                        Established under Policyholder <strong className="text-slate-800 font-semibold">{profile?.policyHolderName}</strong> • {profile?.branch} Branch
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
                    <div className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] sm:text-xs text-slate-700 font-medium">
                      <HugeiconsIcon icon={ShieldCheckIcon} className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-600 shrink-0" />
                      <span>Sri Lanka Motor Traffic Act Compliant</span>
                    </div>
                    <div className="flex items-center gap-1.5 px-3 py-1.5 sm:py-2 rounded-xl bg-emerald-50 border border-emerald-200/80 text-[11px] sm:text-xs text-emerald-700 font-semibold">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                      <span>Live Pass Active</span>
                    </div>
                  </div>
                </div>

                {/* Scope & Limitations 2-Column Grid (Now with full width and generous space) */}
                <div className="relative z-10 grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 lg:gap-8 mt-5 sm:mt-7">
                  
                  {/* Left Column: Authorized Scope (Allowed) */}
                  <div className="bg-gradient-to-b from-emerald-50/70 via-emerald-50/25 to-white border border-emerald-200/90 rounded-2xl sm:rounded-[26px] p-3.5 sm:p-5 md:p-7 shadow-xs flex flex-col justify-between">
                    <div>
                      {/* Section Title */}
                      <div className="flex items-center justify-between gap-2 pb-3.5 sm:pb-4 mb-4 sm:mb-5 border-b border-emerald-200/70">
                        <div className="inline-flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-full bg-emerald-600 text-white text-[11px] sm:text-xs font-bold tracking-wide uppercase shadow-sm shadow-emerald-600/30 shrink-0 whitespace-nowrap">
                          <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" strokeWidth={2.5} />
                          <span>Authorized Scope (Allowed)</span>
                        </div>
                        <span className="text-[11px] sm:text-xs font-bold text-emerald-800 bg-emerald-100/90 px-2.5 sm:px-3 py-1 rounded-full border border-emerald-300/60 shrink-0 whitespace-nowrap">
                          5 Active Rights
                        </span>
                      </div>

                      {/* Items List */}
                      <div className="space-y-2.5 sm:space-y-3.5">
                        {[
                          {
                            title: "Drive Assigned Vehicles Legally",
                            desc: "Authorized to operate assigned vehicle(s) on public highways and roads across Sri Lanka."
                          },
                          {
                            title: "Instant Accident & Damage Reporting",
                            desc: "Direct authority to lodge motor accident claims and upload physical damage photos immediately."
                          },
                          {
                            title: "Cryptographic QR Digital Pass",
                            desc: "Present live encrypted QR credential to police and road safety officials for proof of authorization."
                          },
                          {
                            title: "Multi-Party Claim Chat Access",
                            desc: "Direct communication with Vehicle Owner (Policyholder), Branch Underwriters & Field Claims Officers."
                          },
                          {
                            title: "24/7 Sanasa Emergency Assistance",
                            desc: "Priority access to 24/7 roadside assistance, towing hotline (+94 112 003 000), and branch desks."
                          }
                        ].map((item, idx) => (
                          <div
                            key={idx}
                            className="flex items-start gap-2.5 sm:gap-3.5 p-2.5 sm:p-3 rounded-xl sm:rounded-2xl bg-white/70 border border-emerald-100 hover:bg-emerald-100/40 hover:border-emerald-200 transition-all shadow-2xs"
                          >
                            <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs shadow-emerald-500/30">
                              <HugeiconsIcon icon={Tick01Icon} className="w-3 h-3 sm:w-3.5 sm:h-3.5" strokeWidth={3} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h5 className="text-slate-900 text-xs sm:text-[13px] md:text-sm font-bold leading-snug">
                                {item.title}
                              </h5>
                              <p className="text-slate-600 text-[11px] sm:text-xs md:text-[12.5px] font-normal leading-relaxed mt-0.5">
                                {item.desc}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4 sm:mt-5 pt-3 sm:pt-3.5 border-t border-emerald-100 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs text-emerald-800 font-semibold">
                      <div className="flex items-center gap-1.5 sm:gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                        <span className="leading-tight">Comprehensive underwritten third-party coverage active</span>
                      </div>
                      <span className="hidden sm:inline text-emerald-600 text-[11px] font-normal shrink-0">Section 99 MTR Act</span>
                    </div>
                  </div>

                  {/* Right Column: Access Limitations (Restricted) */}
                  <div className="bg-gradient-to-b from-rose-50/70 via-rose-50/25 to-white border border-rose-200/90 rounded-2xl sm:rounded-[26px] p-3.5 sm:p-5 md:p-7 shadow-xs flex flex-col justify-between">
                    <div>
                      {/* Section Title */}
                      <div className="flex items-center justify-between gap-2 pb-3.5 sm:pb-4 mb-4 sm:mb-5 border-b border-rose-200/70">
                        <div className="inline-flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-full bg-rose-500 text-white text-[11px] sm:text-xs font-bold tracking-wide uppercase shadow-sm shadow-rose-500/30 shrink-0 whitespace-nowrap">
                          <HugeiconsIcon icon={Cancel01Icon} className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" strokeWidth={2.5} />
                          <span>Access Limitations (Restricted)</span>
                        </div>
                        <span className="text-[11px] sm:text-xs font-bold text-rose-800 bg-rose-100/90 px-2.5 sm:px-3 py-1 rounded-full border border-rose-300/60 shrink-0 whitespace-nowrap">
                          4 Restrictions
                        </span>
                      </div>

                      {/* Items List */}
                      <div className="space-y-2.5 sm:space-y-3.5">
                        {[
                          {
                            title: "No Policy Term Alterations",
                            desc: "Cannot modify insurance terms, policy endorsement conditions, coverage tiers, or deductibles."
                          },
                          {
                            title: "No Policy Renewal or Transfer",
                            desc: "Only the verified vehicle owner / policyholder holds authority to renew, cancel, or transfer policies."
                          },
                          {
                            title: "No Driver Delegation Rights",
                            desc: "Cannot delegate vehicle driving permission to unauthorized third parties or revoke driver passes."
                          },
                          {
                            title: "Restricted Financial & Account Privacy",
                            desc: "Personal bank details, settlement payouts, and owner billing data are strictly isolated."
                          }
                        ].map((item, idx) => (
                          <div
                            key={idx}
                            className="flex items-start gap-2.5 sm:gap-3.5 p-2.5 sm:p-3 rounded-xl sm:rounded-2xl bg-white/70 border border-rose-100 hover:bg-rose-100/40 hover:border-rose-200 transition-all shadow-2xs"
                          >
                            <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-rose-100 text-rose-600 border border-rose-300 flex items-center justify-center shrink-0 mt-0.5">
                              <HugeiconsIcon icon={Cancel01Icon} className="w-3 h-3 sm:w-3.5 sm:h-3.5" strokeWidth={2.5} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h5 className="text-slate-900 text-xs sm:text-[13px] md:text-sm font-bold leading-snug">
                                {item.title}
                              </h5>
                              <p className="text-slate-600 text-[11px] sm:text-xs md:text-[12.5px] font-normal leading-relaxed mt-0.5">
                                {item.desc}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4 sm:mt-5 pt-3 sm:pt-3.5 border-t border-rose-100 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs text-rose-700 font-semibold">
                      <div className="flex items-center gap-1.5 sm:gap-2">
                        <span className="w-2 h-2 rounded-full bg-rose-400 shrink-0" />
                        <span className="leading-tight">Cryptographic sandbox guards owner privacy and financial records</span>
                      </div>
                      <span className="hidden sm:inline text-rose-500 text-[11px] font-normal shrink-0">ISO 27001 Compliant</span>
                    </div>
                  </div>

                </div>

                {/* Bottom Trust Seal Footer */}
                <div className="relative z-10 mt-5 sm:mt-6 pt-4 sm:pt-5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 text-[11px] sm:text-xs text-slate-500">
                  <div className="flex items-center gap-2">
                    <HugeiconsIcon icon={ShieldCheckIcon} className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-cyan-600 shrink-0" />
                    <span>Verified under Sanasa General Insurance Company Limited Policy Framework</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                    <div className="flex items-center gap-1.5 sm:gap-2">
                      <HugeiconsIcon icon={Call02Icon} className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 shrink-0" />
                      <span className="font-mono text-slate-700 font-bold">24/7 Hotline: +94 112 003 000</span>
                    </div>
                    <span className="text-slate-300 hidden sm:inline">•</span>
                    <span className="text-slate-400">Driver Reference: {profile?.driverNicMasked || profile?.reference || "VERIFIED"}</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB: NOTIFICATIONS (Full Policy Holder Notifications Parity Design) */}
        {/* ========================================================================= */}
        {activeTab === "notifications" && (
          <section className="space-y-8 select-none">
            {/* Top Controls Row */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
              
              {/* Search Input matching Policyholder design */}
              <div className="relative w-full max-w-[420px] bg-slate-50 hover:bg-white focus-within:bg-white border border-slate-200 rounded-full pl-5 pr-2.5 py-2 flex items-center gap-3 transition-all duration-200 shadow-2xs focus-within:shadow-md focus-within:border-[#0284c7] focus-within:ring-4 focus-within:ring-[#0284c7]/10">
                <span className="text-slate-400 flex items-center justify-center">
                  <HugeiconsIcon icon={Search01Icon} className="w-5 h-5" strokeWidth={2.5} />
                </span>
                <input
                  type="text"
                  placeholder="Search notifications, claims, or plates..."
                  value={notifSearchQuery}
                  onChange={(e) => setNotifSearchQuery(e.target.value)}
                  className="flex-1 bg-transparent text-slate-800 text-[15px] placeholder-slate-400 focus:outline-none font-normal"
                />
                {notifSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setNotifSearchQuery("")}
                    className="text-slate-400 hover:text-slate-600 border-none bg-transparent cursor-pointer p-1"
                    title="Clear search"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="w-4 h-4" strokeWidth={2.5} />
                  </button>
                )}
                <button
                  type="button"
                  className="bg-[#0284c7] hover:bg-[#0275a1] active:scale-95 text-white py-2 px-5 rounded-full text-xs font-semibold transition-all duration-150 border-none cursor-pointer flex items-center justify-center shadow-md shadow-[#0284c7]/20"
                >
                  Search
                </button>
              </div>

              {/* Mark All As Read Button */}
              {notifications.some((n) => !readNotifIds.includes(n.id)) && (
                <button
                  onClick={markAllAsRead}
                  className="bg-slate-100 hover:bg-slate-200 border-none text-slate-700 font-semibold text-xs px-6 py-3 rounded-full transition-all cursor-pointer flex items-center gap-1.5 self-start md:self-center active:scale-95"
                >
                  <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-5 h-5 text-slate-600" strokeWidth={2.5} />
                  Mark All as Read
                </button>
              )}
            </div>

            {/* Tab Filters row matching Policy Holder */}
            <div className="flex flex-wrap gap-2.5 border-b border-slate-100 pb-5">
              <button
                onClick={() => setNotifFilter("all")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer ${
                  notifFilter === "all"
                    ? "bg-[#000080] border-[#000080] text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                All Alerts ({notifications.length})
              </button>

              <button
                onClick={() => setNotifFilter("unread")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer flex items-center gap-1.5 ${
                  notifFilter === "unread"
                    ? "bg-sky-500 border-sky-500 text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                Unread
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    notifFilter === "unread" ? "bg-white/20 text-white" : "bg-red-500 text-white"
                  }`}
                >
                  {unreadCount}
                </span>
              </button>

              <button
                onClick={() => setNotifFilter("read")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer flex items-center gap-1.5 ${
                  notifFilter === "read"
                    ? "bg-slate-600 border-slate-600 text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                Read
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    notifFilter === "read" ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {readCount}
                </span>
              </button>

              <button
                onClick={() => setNotifFilter("urgent")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer ${
                  notifFilter === "urgent"
                    ? "bg-red-500 border-red-500 text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                Urgent ({urgentCount})
              </button>

              <button
                onClick={() => setNotifFilter("approved")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer ${
                  notifFilter === "approved"
                    ? "bg-emerald-600 border-emerald-600 text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                Approvals ({approvedCount})
              </button>

              <button
                onClick={() => setNotifFilter("status")}
                className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer ${
                  notifFilter === "status"
                    ? "bg-amber-500 border-amber-500 text-white shadow-xs font-semibold"
                    : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                Status Updates ({statusCount})
              </button>
            </div>

            {/* Notifications List Container */}
            <div className="flex flex-col gap-3.5 mb-10">
              {loadingNotifs ? (
                <div className="py-16 text-center">
                  <SimpleLoader message="Fetching notifications..." theme="blue" />
                </div>
              ) : filteredNotifications.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {filteredNotifications.map((n) => {
                    const isUrgent = n.isUrgent || n.category === "urgent";
                    const isApproved = n.category === "approved";
                    const isChat = n.type === "chat_message";
                    const isRead = readNotifIds.includes(n.id);

                    let borderLeft = "border-l-4 border-l-sky-400";
                    let iconStyle = "bg-sky-50 text-sky-600";
                    let iconSvg = <HugeiconsIcon icon={Clock01Icon} className="w-5 h-5" strokeWidth={2} />;

                    if (isUrgent) {
                      borderLeft = "border-l-4 border-l-rose-500";
                      iconStyle = "bg-rose-50 text-rose-600";
                      iconSvg = <HugeiconsIcon icon={Alert02Icon} className="w-5 h-5" strokeWidth={2} />;
                    } else if (isApproved) {
                      borderLeft = "border-l-4 border-l-emerald-500";
                      iconStyle = "bg-emerald-50 text-emerald-600";
                      iconSvg = <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-5 h-5" strokeWidth={2} />;
                    } else if (isChat) {
                      borderLeft = "border-l-4 border-l-cyan-400";
                      iconStyle = "bg-cyan-50 text-cyan-600";
                      iconSvg = <HugeiconsIcon icon={BubbleChatIcon} className="w-5 h-5" strokeWidth={2} />;
                    }

                    if (isRead) {
                      borderLeft = "border-l-4 border-l-slate-200";
                    }

                    return (
                      <div
                        key={n.id}
                        onClick={() => handleNotificationAction(n)}
                        className={`rounded-2xl border border-slate-200/80 p-3.5 md:py-3.5 md:px-5 shadow-2xs hover:shadow-md transition-all duration-200 cursor-pointer ${borderLeft} ${
                          isRead ? "bg-slate-50/50 hover:bg-slate-100/60" : "bg-white hover:bg-slate-50/50"
                        }`}
                      >
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5 md:gap-4">
                          
                          {/* Left Info Area: Centered Icon + Title & Description */}
                          <div className="flex items-center gap-3.5 flex-1 min-w-0">
                            <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${iconStyle}`}>
                              {iconSvg}
                            </div>

                            <div className="flex-1 min-w-0 flex flex-col justify-center">
                              <div className="flex flex-wrap items-center gap-2">
                                <h4
                                  className={`font-semibold text-sm md:text-[15px] leading-snug ${
                                    isRead ? "text-slate-600" : "text-slate-800"
                                  }`}
                                >
                                  {n.title}
                                </h4>

                                {!isRead && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-700 border border-sky-200/60">
                                    New
                                  </span>
                                )}
                              </div>

                              <p className="text-slate-600 text-xs md:text-sm font-normal leading-relaxed mt-0.5">
                                {n.message}
                              </p>

                              {n.subText && (
                                <p className="text-[11px] text-slate-400 font-normal italic mt-0.5">
                                  * {n.subText}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Right Action Area: Fixed-width Buttons + Aligned Date */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center justify-between md:justify-end gap-2.5 md:gap-3 shrink-0 pt-2.5 md:pt-0 border-t md:border-t-0 border-slate-100"
                          >
                            <div className="flex items-center gap-2 order-2 md:order-1">
                              <button
                                onClick={() => handleNotificationAction(n)}
                                className={`w-[136px] md:w-[140px] h-[34px] flex items-center justify-center font-semibold text-xs rounded-full transition-all duration-150 active:scale-[0.98] cursor-pointer border-none shadow-xs whitespace-nowrap shrink-0 ${
                                  isUrgent
                                    ? "bg-red-500 hover:bg-red-600 text-white"
                                    : isApproved
                                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                                    : isChat
                                    ? "bg-[#00ddff] hover:bg-[#00c8e6] text-white"
                                    : "bg-[#000080] hover:bg-[#000066] text-white"
                                }`}
                              >
                                {n.actionLabel || "View"}
                              </button>

                              {/* Read/Unread toggler button */}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleReadStatus(n.id);
                                }}
                                className="w-[136px] md:w-[140px] h-[34px] flex items-center justify-center bg-slate-50 hover:bg-slate-100 border border-solid border-slate-200 hover:border-slate-300 text-slate-600 font-medium text-xs rounded-full cursor-pointer transition-all duration-150 active:scale-[0.98] text-center whitespace-nowrap shrink-0"
                              >
                                {isRead ? "Mark as Unread" : "Mark as Read"}
                              </button>
                            </div>

                            <span className="w-[84px] text-xs text-slate-400 font-normal whitespace-nowrap text-left md:text-right order-1 md:order-2">
                              {formatDate(n.createdAt)}
                            </span>
                          </div>

                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* Empty state block matching Policy Holder style */
                <div className="flex flex-col items-center justify-center py-20 bg-white border border-slate-200 rounded-[30px] gap-6 text-center px-8 shadow-2xs">
                  <div className="w-20 h-20 rounded-full bg-slate-50 flex items-center justify-center text-slate-400">
                    <HugeiconsIcon icon={Notification01Icon} className="w-10 h-10" strokeWidth={1.5} />
                  </div>
                  <div>
                    <h4 className="font-semibold text-slate-800 text-lg">No Notifications Found</h4>
                    <p className="text-slate-500 font-normal text-sm max-w-sm mt-2 leading-relaxed">
                      We couldn't find any notifications matching the selected tab criteria or search keywords.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: MY VEHICLES (Exact PolicyHolder MyVehicles cards and layout) */}
        {/* ========================================================================= */}
        {activeTab === "vehicles" && (
          <section className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Authorized Operating Vehicles</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Vehicles permitted for driver operation under Policyholder {profile?.policyHolderName}
                </p>
              </div>
              <span className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-white text-slate-700 border border-slate-200 shadow-2xs self-start sm:self-auto">
                {vehicles.length} Vehicles Insured
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {vehicles.map((v) => {
                const theme = getVehicleTheme(v.vehicleType || "Car");
                return (
                  <div
                    key={v.numberPlate}
                    className="bg-white border border-slate-200/90 rounded-[28px] p-6 shadow-sm hover:shadow-md transition-all flex flex-col justify-between min-h-[220px]"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-900 text-white rounded-lg font-mono font-bold text-xs tracking-wider">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                          <span>{formatPlate(v.numberPlate)}</span>
                        </div>

                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Active Coverage
                        </span>
                      </div>

                      <div className="flex items-center gap-3.5 my-3">
                        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 ${theme.bg} ${theme.border} border`}>
                          {getVehicleIconSvg(v.vehicleType || "Car", `w-6 h-6 ${theme.text}`)}
                        </div>
                        <div>
                          <h3 className="text-base font-bold text-slate-900 leading-tight">
                            {v.company} {v.model}
                          </h3>
                          <p className="text-xs text-slate-400 mt-0.5">{v.vehicleType} • {v.year}</p>
                        </div>
                      </div>

                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-1 text-xs">
                        <div className="flex justify-between text-slate-500">
                          <span>Policy Number:</span>
                          <span className="font-mono text-slate-800 font-semibold">{v.policyNumber || "SANASA-COMPREHENSIVE"}</span>
                        </div>
                        <div className="flex justify-between text-slate-500">
                          <span>Owner:</span>
                          <span className="text-slate-800 font-medium">{profile?.policyHolderName}</span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-5 pt-3 border-t border-slate-100">
                      <button
                        onClick={() => {
                          setClaimPlate(v.numberPlate);
                          setActiveTab("new_claim");
                        }}
                        className="w-full py-2.5 bg-[#ff9800] hover:bg-[#ff8f00] text-white font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 border-none cursor-pointer shadow-sm active:scale-95"
                      >
                        <HugeiconsIcon icon={Camera01Icon} className="w-4 h-4 text-white" />
                        <span>Lodge Claim for This Vehicle</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* ========================================================================= */}
        {/* TAB 3: NEW CLAIM (Exact PolicyHolder New_Claim Form & Step Flow) */}
        {/* ========================================================================= */}
        {activeTab === "new_claim" && (
          <div className="w-full">
            {/* Styled curved header matching Policyholder exactly */}
            <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 md:px-12 mt-6 sm:mt-8 relative overflow-hidden md:overflow-visible">
              {/* Absolute positioned background banner spanning to left edge of screen */}
              <div className="absolute top-0 bottom-0 left-0 md:left-[calc(50%-50vw)] right-0 md:right-12 bg-[url('/newclaim1.webp')] bg-cover bg-center rounded-3xl md:rounded-l-none md:rounded-r-[95px] overflow-hidden shadow-md">
                {/* Mockup dark slate overlay */}
                <div className="absolute inset-0 bg-slate-900/35" />
                <div className="absolute inset-0 bg-gradient-to-r from-[#0d2a3a]/90 via-[#0d2a3a]/75 to-transparent" />
              </div>

              {/* Text content aligned automatically with the page container */}
              <header className="relative z-10 h-auto min-h-[160px] sm:min-h-[180px] md:h-[210px] py-6 md:py-0 flex flex-col justify-center pl-4 sm:pl-6 md:pl-8 pr-4 select-none">
                <h1 className="text-white text-2xl sm:text-3xl md:text-[40px] font-bold tracking-tight leading-none">
                  File New Claim
                </h1>
                <p className="text-slate-200 text-xs md:text-sm font-normal mt-2.5 sm:mt-3.5 tracking-wide opacity-95">
                  Report an accident or damage incident
                </p>
              </header>
            </div>

            {/* STEP 1: Incident & Vehicle Details Form (100% PolicyHolder Parity) */}
            {claimStep === 1 && (
              <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 md:px-12 py-8 sm:py-10">
                <form onSubmit={handleStep1Next} className="flex flex-col gap-10">
                  {claimFormError && (
                    <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-xs flex items-center gap-2.5 shadow-sm">
                      <HugeiconsIcon icon={Alert02Icon} className="w-5 h-5 text-rose-600 flex-shrink-0" />
                      <span className="font-medium">{claimFormError}</span>
                    </div>
                  )}
                
                {/* Section 1: Vehicle & Incident */}
                <section className="flex flex-col gap-6">
                  <h2 className="text-xl md:text-2xl font-semibold text-[#0d2a3a] tracking-tight flex items-center gap-2.5 select-none">
                    <HugeiconsIcon icon={Car01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.2} />
                    Vehicle & Incident
                  </h2>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Select Vehicle Dropdown */}
                    <div className="flex flex-col gap-2">
                      <label className="text-slate-700 text-sm font-medium mb-1">
                        Select Vehicle <span className="text-red-500 ml-0.5">*</span>
                      </label>
                      <div className="relative">
                        <select
                          required
                          value={claimPlate}
                          onChange={(e) => setClaimPlate(e.target.value)}
                          className="w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 text-slate-800 rounded-2xl py-4 px-4 pr-12 appearance-none border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all cursor-pointer text-sm"
                        >
                          <option value="" disabled>Select Authorized Vehicle</option>
                          {vehicles.map((v) => (
                            <option key={v.numberPlate} value={v.numberPlate}>
                              {getVehicleEmoji(v.vehicleType)} {formatPlate(v.numberPlate)} - {v.company} {v.model} ({v.year || "Active"})
                            </option>
                          ))}
                        </select>
                        <span className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-500">
                          <HugeiconsIcon icon={ArrowDown01Icon} className="w-5 h-5" strokeWidth={2.5} />
                        </span>
                      </div>
                    </div>

                    {/* Incident Date */}
                    <div className="flex flex-col gap-2">
                      <label className="text-slate-700 text-sm font-medium mb-1">
                        Incident Date <span className="text-red-500 ml-0.5">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type="date"
                          required
                          min={minDate}
                          max={maxDate}
                          value={claimDate}
                          onChange={(e) => setClaimDate(e.target.value)}
                          onClick={(e) => {
                            try {
                              (e.currentTarget as any).showPicker?.();
                            } catch (_) {}
                          }}
                          className="w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 text-slate-800 rounded-2xl py-4 px-4 pr-12 border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all cursor-pointer text-sm"
                        />
                        <span className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-500">
                          <HugeiconsIcon icon={Calendar03Icon} className="w-5 h-5" strokeWidth={2.2} />
                        </span>
                      </div>
                    </div>

                    {/* Incident Time */}
                    <div className="flex flex-col gap-2">
                      <label className="text-slate-700 text-sm font-medium mb-1">
                        Incident Time <span className="text-red-500 ml-0.5">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type="time"
                          required
                          value={claimTime}
                          onChange={(e) => setClaimTime(e.target.value)}
                          onClick={(e) => {
                            try {
                              (e.currentTarget as any).showPicker?.();
                            } catch (_) {}
                          }}
                          className="w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 text-slate-800 rounded-2xl py-4 px-4 pr-12 border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all cursor-pointer text-sm"
                        />
                        <span className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-500">
                          <HugeiconsIcon icon={Clock01Icon} className="w-5 h-5" strokeWidth={2.2} />
                        </span>
                      </div>
                    </div>

                    {/* Damage Type Dropdown */}
                    <div className="flex flex-col gap-2">
                      <label className="text-slate-700 text-sm font-medium mb-1">
                        Damage Category <span className="text-red-500 ml-0.5">*</span>
                      </label>
                      <div className="relative">
                        <select
                          required
                          value={claimDamageType}
                          onChange={(e) => setClaimDamageType(e.target.value)}
                          className="w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 text-slate-800 rounded-2xl py-4 px-4 pr-12 appearance-none border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all cursor-pointer text-sm"
                        >
                          <option value="" disabled>Select Damage Type</option>
                          {DAMAGE_TYPES.map((type) => (
                            <option key={type} value={type}>
                              {type}
                            </option>
                          ))}
                        </select>
                        <span className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-500">
                          <HugeiconsIcon icon={ArrowDown01Icon} className="w-5 h-5" strokeWidth={2.5} />
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Description Textarea */}
                  <div className="flex flex-col gap-2 mt-2">
                    <label className="text-slate-700 text-sm font-medium mb-1">
                      Description <span className="text-red-500 ml-0.5">*</span>
                    </label>
                    <textarea
                      required
                      rows={4}
                      value={claimDesc}
                      onChange={(e) => setClaimDesc(e.target.value)}
                      placeholder="Describe what occurred, impact direction, damage extent, and road conditions..."
                      className="w-full bg-[#e2e8f0]/80 text-slate-800 rounded-2xl p-4 border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all text-sm"
                    />
                  </div>
                </section>

                {/* Section 1B: Other Vehicles Involved (Optional) */}
                <section className="flex flex-col gap-6 pt-4 border-t border-slate-100">
                  <h2 className="text-xl md:text-2xl font-semibold text-[#0d2a3a] tracking-tight flex items-center gap-2.5 select-none">
                    <HugeiconsIcon icon={Car01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.2} />
                    Other Vehicles Involved (Optional)
                  </h2>

                  <div className="flex flex-col gap-3">
                    <label className="text-slate-700 text-sm font-medium">
                      Were other vehicles involved in the accident? <span className="text-red-500 ml-0.5">*</span>
                    </label>
                    <div className="flex flex-row gap-4">
                      <button
                        type="button"
                        onClick={() => {
                          setOtherVehiclesInvolved("yes");
                          if (otherVehiclesCount === 0) handleCountChange(1);
                        }}
                        className={`flex-1 py-3.5 px-6 rounded-2xl font-semibold transition-all border-2 text-center cursor-pointer text-sm ${
                          otherVehiclesInvolved === "yes"
                            ? "bg-[#0d2a3a] text-white border-[#0d2a3a] shadow-md"
                            : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOtherVehiclesInvolved("no");
                          setOtherVehiclesCount(0);
                          setOtherVehicles([]);
                        }}
                        className={`flex-1 py-3.5 px-6 rounded-2xl font-semibold transition-all border-2 text-center cursor-pointer text-sm ${
                          otherVehiclesInvolved === "no"
                            ? "bg-[#0d2a3a] text-white border-[#0d2a3a] shadow-md"
                            : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        No
                      </button>
                    </div>
                  </div>

                  {/* If YES: Show Vehicle Count select dropdown */}
                  {otherVehiclesInvolved === "yes" && (
                    <div className="flex flex-col gap-2 mt-2 transition-all">
                      <label className="text-slate-700 text-sm font-medium mb-1">
                        How many other vehicles were involved? <span className="text-red-500 ml-0.5">*</span>
                      </label>
                      <div className="relative">
                        <select
                          value={otherVehiclesCount}
                          onChange={(e) => handleCountChange(Number(e.target.value))}
                          className="w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 text-slate-800 rounded-2xl py-4 px-4 pr-12 appearance-none border border-transparent focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00ddff] focus:border-transparent font-normal transition-all cursor-pointer text-sm"
                        >
                          <option value={1}>1 Vehicle</option>
                          <option value={2}>2 Vehicles</option>
                          <option value={3}>3 Vehicles</option>
                          <option value={4}>4 Vehicles</option>
                        </select>
                        <span className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-500">
                          <HugeiconsIcon icon={ArrowDown01Icon} className="w-5 h-5" strokeWidth={2.5} />
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Dynamic fields listing cards for each vehicle */}
                  {otherVehiclesInvolved === "yes" &&
                    otherVehicles.map((vehicle, index) => (
                      <div key={index} className="bg-slate-50 border border-slate-200/90 rounded-3xl p-6 shadow-sm flex flex-col gap-6">
                        <h3 className="font-bold text-[#0d2a3a] text-base select-none">
                          Other Vehicle #{index + 1} Details
                        </h3>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-sm">
                          <div className="flex flex-col gap-1.5">
                            <label className="text-slate-700 font-medium">
                              Vehicle Number <span className="text-red-500">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              value={vehicle.vehiclePlate}
                              onChange={(e) => updateOtherVehicleField(index, "vehiclePlate", e.target.value)}
                              placeholder="e.g. WP CAA-1234"
                              className="w-full bg-white text-slate-800 rounded-2xl py-3.5 px-4 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#00ddff]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-slate-700 font-medium">Driver Name</label>
                            <input
                              type="text"
                              value={vehicle.driverName}
                              onChange={(e) => updateOtherVehicleField(index, "driverName", e.target.value)}
                              placeholder="e.g. Sunil Perera"
                              className="w-full bg-white text-slate-800 rounded-2xl py-3.5 px-4 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#00ddff]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-slate-700 font-medium">Insurance Company</label>
                            <input
                              type="text"
                              value={vehicle.insuranceCompany}
                              onChange={(e) => updateOtherVehicleField(index, "insuranceCompany", e.target.value)}
                              placeholder="e.g. Sri Lanka Insurance / Ceylinco"
                              className="w-full bg-white text-slate-800 rounded-2xl py-3.5 px-4 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#00ddff]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-slate-700 font-medium">Policy Number</label>
                            <input
                              type="text"
                              value={vehicle.policyNumber}
                              onChange={(e) => updateOtherVehicleField(index, "policyNumber", e.target.value)}
                              placeholder="e.g. POL-987654"
                              className="w-full bg-white text-slate-800 rounded-2xl py-3.5 px-4 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#00ddff]"
                            />
                          </div>
                        </div>

                        {/* License Photos Upload for Other Vehicle */}
                        <div className="flex flex-col gap-2">
                          <label className="text-slate-700 text-xs font-semibold">Other Driver's License Photos</label>
                          <div className="flex items-center gap-3">
                            <input
                              type="file"
                              id={`other-license-${index}`}
                              multiple
                              accept="image/*"
                              onChange={(e) => handleOtherVehiclePhotoUpload(index, "licensePhotos", e)}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => document.getElementById(`other-license-${index}`)?.click()}
                              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer border-none flex items-center gap-1.5"
                            >
                              <HugeiconsIcon icon={Upload01Icon} className="w-4 h-4" />
                              <span>Add License Photo</span>
                            </button>
                            <span className="text-[11px] text-slate-500 font-medium">
                              {vehicle.licensePhotosPreviews.length} photo(s) selected
                            </span>
                          </div>

                          {vehicle.licensePhotosPreviews.length > 0 && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {vehicle.licensePhotosPreviews.map((pUrl, pIdx) => (
                                <div key={pIdx} className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200">
                                  <img src={pUrl} alt="license preview" className="w-full h-full object-cover" />
                                  <button
                                    type="button"
                                    onClick={() => handleOtherVehiclePhotoRemove(index, "licensePhotos", pIdx)}
                                    className="absolute top-1 right-1 bg-rose-600 text-white rounded-full p-0.5 text-[9px] cursor-pointer border-none"
                                  >
                                    &times;
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Damage Photos Upload for Other Vehicle */}
                        <div className="flex flex-col gap-2">
                          <label className="text-slate-700 text-xs font-semibold">Other Vehicle Damage Photos</label>
                          <div className="flex items-center gap-3">
                            <input
                              type="file"
                              id={`other-damage-${index}`}
                              multiple
                              accept="image/*"
                              onChange={(e) => handleOtherVehiclePhotoUpload(index, "vehiclePhotos", e)}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => document.getElementById(`other-damage-${index}`)?.click()}
                              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer border-none flex items-center gap-1.5"
                            >
                              <HugeiconsIcon icon={Camera01Icon} className="w-4 h-4" />
                              <span>Add Damage Photo</span>
                            </button>
                            <span className="text-[11px] text-slate-500 font-medium">
                              {vehicle.vehiclePhotosPreviews.length} photo(s) selected
                            </span>
                          </div>

                          {vehicle.vehiclePhotosPreviews.length > 0 && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {vehicle.vehiclePhotosPreviews.map((pUrl, pIdx) => (
                                <div key={pIdx} className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200">
                                  <img src={pUrl} alt="damage preview" className="w-full h-full object-cover" />
                                  <button
                                    type="button"
                                    onClick={() => handleOtherVehiclePhotoRemove(index, "vehiclePhotos", pIdx)}
                                    className="absolute top-1 right-1 bg-rose-600 text-white rounded-full p-0.5 text-[9px] cursor-pointer border-none"
                                  >
                                    &times;
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                </section>

                {/* Section 2: Incident Location */}
                <section className="flex flex-col gap-6 pt-4 border-t border-slate-100">
                  <h2 className="text-xl md:text-2xl font-semibold text-[#0d2a3a] tracking-tight flex items-center gap-2.5 select-none">
                    <HugeiconsIcon icon={Location01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.2} />
                    Incident Location
                  </h2>

                  <div className="flex flex-col gap-2 relative">
                    <label className="text-slate-700 text-sm font-medium mb-1">
                      Enter Address or Landmark <span className="text-red-500 ml-0.5">*</span>
                    </label>
                    <div className="relative w-full bg-[#e2e8f0]/80 hover:bg-[#e2e8f0]/95 focus-within:bg-white border border-transparent focus-within:border-[#0284c7] focus-within:ring-4 focus-within:ring-[#0284c7]/10 rounded-2xl pl-5 pr-2.5 py-2 flex items-center gap-3 transition-all duration-200 shadow-sm focus-within:shadow-md">
                      <input
                        type="text"
                        required
                        value={address}
                        onChange={(e) => {
                          setAddress(e.target.value);
                          setIsUserTyping(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            geocodeAddress(address);
                          }
                        }}
                        onBlur={() => {
                          setTimeout(() => setShowResultsDropdown(false), 250);
                        }}
                        placeholder="Enter address or landmark in Sri Lanka..."
                        className="flex-1 bg-transparent text-slate-800 text-[15px] placeholder-slate-400 focus:outline-none font-normal border-none"
                      />
                      {address && (
                        <button
                          type="button"
                          onClick={() => {
                            setAddress("");
                            setSearchResults([]);
                            setShowResultsDropdown(false);
                            setIsUserTyping(false);
                          }}
                          className="text-slate-400 hover:text-slate-600 border-none bg-transparent cursor-pointer p-1 flex items-center justify-center"
                        >
                          <HugeiconsIcon icon={Cancel01Icon} className="w-4 h-4" strokeWidth={2.5} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => geocodeAddress(address)}
                        className="bg-[#0284c7] hover:bg-[#0275a1] active:scale-95 text-white py-2 px-5 rounded-full text-xs font-semibold transition-all duration-150 border-none cursor-pointer flex items-center justify-center shadow-md shadow-[#0284c7]/20 whitespace-nowrap"
                      >
                        Search
                      </button>
                    </div>

                    {showResultsDropdown && !showMapModal && searchResults.length > 0 && (
                      <div className="absolute top-[80px] left-0 right-0 z-50 bg-white border border-slate-200/80 rounded-2xl shadow-xl max-h-[300px] overflow-y-auto mt-1.5 p-2 flex flex-col gap-1">
                        {searchResults.map((result, idx) => {
                          const parts = result.display_name.split(",");
                          const mainTitle = parts[0]?.trim() || "";
                          const subTitle = parts.slice(1).join(",").trim() || "";
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                const lat = parseFloat(result.lat);
                                const lon = parseFloat(result.lon);
                                setLatitude(lat);
                                setLongitude(lon);
                                setInitialCoords({ latitude: lat, longitude: lon });
                                setAddress(result.display_name);
                                setIsUserTyping(false);
                                setShowResultsDropdown(false);

                                const iframe = document.getElementById("map-iframe") as HTMLIFrameElement;
                                if (iframe && iframe.contentWindow) {
                                  iframe.contentWindow.postMessage(JSON.stringify({ latitude: lat, longitude: lon }), "*");
                                }
                              }}
                              className="text-left w-full hover:bg-slate-50 p-3 rounded-xl transition-all border-none bg-transparent cursor-pointer flex items-start gap-3"
                              title={result.display_name}
                            >
                              <div className="mt-0.5 bg-slate-100 text-slate-500 rounded-full p-2 flex items-center justify-center flex-shrink-0">
                                <HugeiconsIcon icon={Location01Icon} className="w-4 h-4 text-slate-500" strokeWidth={2.5} />
                              </div>
                              <div className="flex flex-col min-w-0 flex-1">
                                <span className="font-semibold text-slate-800 text-sm truncate">{mainTitle}</span>
                                {subTitle && (
                                  <span className="text-[11px] text-slate-500 truncate mt-0.5">{subTitle}</span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Map and GPS Retrieval */}
                  <div className="flex flex-col md:flex-row gap-6 items-stretch">
                    <div className="flex-1 h-[280px] bg-slate-100 rounded-3xl overflow-hidden relative border border-slate-200/80 shadow-sm">
                      <iframe
                        id="map-iframe"
                        width="100%"
                        height="100%"
                        className="border-none"
                        src={`/api/map?lat=${initialCoords.latitude}&lon=${initialCoords.longitude}`}
                        allowFullScreen
                      />
                    </div>

                    <div className="flex flex-row md:flex-col gap-4 justify-between items-stretch md:w-[200px]">
                      {/* Use GPS Button */}
                      <button
                        type="button"
                        onClick={handleGPSLocation}
                        disabled={isLocating}
                        className="flex-1 bg-[#0284c7] hover:bg-[#0275a1] disabled:bg-[#0284c7]/50 text-white font-semibold text-[14px] leading-tight px-4 rounded-[24px] shadow-[0_4px_12px_rgba(2,132,199,0.25)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-150 flex flex-col items-center justify-center gap-3 border-none cursor-pointer text-center h-[130px]"
                      >
                        <HugeiconsIcon icon={Location01Icon} className={`w-8 h-8 text-white ${isLocating ? "animate-pulse" : ""}`} strokeWidth={2} />
                        <span className="font-semibold block">
                          {isLocating ? "Locating..." : "Use GPS"}
                        </span>
                      </button>

                      {/* Select on Map Button */}
                      <button
                        type="button"
                        onClick={() => {
                          setModalInitialCoords({ latitude, longitude });
                          setShowMapModal(true);
                        }}
                        className="flex-1 bg-[#000080] hover:bg-[#000066] text-white font-semibold text-[14px] leading-tight px-4 rounded-[24px] shadow-[0_4px_12px_rgba(0,0,128,0.25)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-150 flex flex-col items-center justify-center gap-3 border-none cursor-pointer text-center h-[130px]"
                      >
                        <HugeiconsIcon icon={MapIcon} className="w-8 h-8 text-white" strokeWidth={2} />
                        <span className="font-semibold block">
                          Select on Map
                        </span>
                      </button>
                    </div>
                  </div>
                </section>

                {/* Bottom Action Row */}
                <div className="flex flex-row justify-between items-center gap-3 mt-4 mb-10">
                  <button
                    type="button"
                    onClick={() => setActiveTab("home")}
                    className="bg-[#000080] hover:bg-[#000066] text-white font-medium text-xs sm:text-base px-6 sm:px-10 py-3 sm:py-3.5 rounded-full transition-all duration-150 active:scale-[0.97] no-underline shadow-[0_4px_12px_rgba(0,0,128,0.25)] flex items-center justify-center cursor-pointer border-none"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="bg-[#000080] hover:bg-[#000066] text-white font-medium text-xs sm:text-base px-8 sm:px-12 py-3 sm:py-3.5 rounded-full transition-all duration-150 active:scale-[0.97] shadow-[0_4px_12px_rgba(0,0,128,0.25)] border-none cursor-pointer flex items-center justify-center"
                  >
                    Next
                  </button>
                </div>
              </form>
            </main>
          )}

            {/* STEP 2: Document & Photo Upload Form (100% PolicyHolder Parity) */}
            {claimStep === 2 && (
              <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 md:px-12 py-8 sm:py-10">
                <form onSubmit={handleStep2Submit} className="flex flex-col gap-10">
                  {claimFormError && (
                    <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-xs flex items-center gap-2.5 shadow-sm">
                      <HugeiconsIcon icon={Alert02Icon} className="w-5 h-5 text-rose-600 flex-shrink-0" />
                      <span className="font-medium">{claimFormError}</span>
                    </div>
                  )}

                  {/* Section: Upload Documents */}
                  <section className="flex flex-col gap-8">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xl md:text-2xl font-semibold text-[#0d2a3a] tracking-tight flex items-center gap-2.5 mt-4 select-none">
                        <HugeiconsIcon icon={Upload01Icon} className="w-6 h-6 text-slate-700 flex-shrink-0" strokeWidth={2.2} />
                        Upload Documents
                      </h2>

                      {isCheckingDuplicates && (
                        <div className="flex items-center gap-2 text-xs font-semibold text-cyan-600 bg-cyan-50 px-3 py-1.5 rounded-full border border-cyan-200">
                          <div className="w-3.5 h-3.5 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin" />
                          <span>Verifying photos...</span>
                        </div>
                      )}
                    </div>

                    {/* Subsection 1: Accident Photos */}
                    <div className="flex flex-col">
                      <h3 className="text-base font-medium text-slate-800 mb-3 select-none">
                        Accident Photos <span className="text-red-500 ml-0.5">*</span>
                      </h3>
                      
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {renderUploadCard("Front", accidentFront, setAccidentFront, accidentFrontRef)}
                        {renderUploadCard("Rear", accidentRear, setAccidentRear, accidentRearRef)}
                        {renderUploadCard("Side", accidentSide, setAccidentSide, accidentSideRef)}
                      </div>
                    </div>

                    {/* Subsection 2: Driving License */}
                    <div className="flex flex-col mt-4">
                      <h3 className="text-base font-medium text-slate-800 mb-3 select-none">
                        Driving License <span className="text-red-500 ml-0.5">*</span>
                      </h3>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {renderUploadCard("Front", licenseFront, setLicenseFront, licenseFrontRef, true)}
                        {renderUploadCard("Rear", licenseRear, setLicenseRear, licenseRearRef, true)}
                      </div>
                    </div>
                  </section>

                  {/* Action Button Row */}
                  <div className="flex flex-row justify-between items-center gap-3 mt-6 mb-10">
                    <button
                      type="button"
                      onClick={() => setClaimStep(1)}
                      className={`bg-[#000080] hover:bg-[#000066] text-white font-medium text-xs sm:text-base px-6 sm:px-10 py-3 sm:py-3.5 rounded-full transition-all duration-150 active:scale-[0.97] shadow-[0_4px_12px_rgba(0,0,128,0.25)] flex items-center justify-center border-none cursor-pointer ${
                        submittingClaim ? "pointer-events-none opacity-50" : ""
                      }`}
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={submittingClaim}
                      className="bg-[#000080] hover:bg-[#000066] disabled:bg-[#000080]/50 text-white font-medium text-xs sm:text-base px-8 sm:px-12 py-3 sm:py-3.5 rounded-full transition-all duration-150 active:scale-[0.97] shadow-[0_4px_12px_rgba(0,0,128,0.25)] border-none cursor-pointer flex items-center justify-center min-w-[120px] sm:min-w-[140px]"
                    >
                      {submittingClaim ? (
                        <span className="flex items-center gap-2">
                          <HugeiconsIcon icon={Loading03Icon} className="animate-spin h-5 w-5 text-white" strokeWidth={2} />
                          Submitting...
                        </span>
                      ) : (
                        "Submit"
                      )}
                    </button>
                  </div>
                </form>
              </main>
            )}

            {/* Full-screen web Map Modal */}
            {showMapModal && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 transition-all duration-300">
                <div className="bg-white rounded-[32px] w-full max-w-3xl overflow-hidden shadow-2xl flex flex-col h-[85vh] border border-slate-100">
                  <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-white">
                    <h3 className="text-base font-bold text-[#0d2a3a]">Select Location on Map</h3>
                    <button
                      type="button"
                      onClick={() => {
                        setModalInitialCoords(null);
                        setShowMapModal(false);
                      }}
                      className="text-slate-400 hover:text-slate-700 text-xl font-medium cursor-pointer border-none bg-transparent transition-colors"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="flex-1 bg-slate-50 relative overflow-hidden">
                    <iframe
                      id="modal-map-iframe"
                      width="100%"
                      height="100%"
                      className="border-none"
                      src={`/api/map?lat=${modalInitialCoords?.latitude ?? latitude}&lon=${modalInitialCoords?.longitude ?? longitude}`}
                      allowFullScreen
                    />

                    <div className="absolute top-4 left-4 right-4 z-20 max-w-md bg-white/95 backdrop-blur-md border border-slate-200/80 rounded-full pl-5 pr-1.5 py-2 shadow-lg flex items-center gap-2">
                      <HugeiconsIcon icon={Search01Icon} className="w-4 h-4 text-slate-400" />
                      <input
                        type="text"
                        placeholder="Search landmark..."
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            geocodeAddress((e.target as HTMLInputElement).value);
                          }
                        }}
                        className="flex-1 bg-transparent border-none text-xs text-slate-800 focus:outline-none"
                      />
                    </div>

                    <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-20">
                      <button
                        type="button"
                        onClick={() => {
                          setModalInitialCoords(null);
                          setShowMapModal(false);
                        }}
                        className="bg-[#000080] hover:bg-[#000066] text-white font-medium text-xs sm:text-sm px-6 sm:px-8 py-3 sm:py-3.5 rounded-full shadow-[0_4px_12px_rgba(0,0,128,0.25)] hover:shadow-[0_4px_16px_rgba(2,132,199,0.3)] transition-all duration-200 cursor-pointer border-none hover:scale-[1.02] active:scale-[0.98] flex items-center gap-2"
                      >
                        <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-4 h-4" />
                        <span>Confirm This Location</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Success Modal Popup matching PolicyHolder New Claim exactly */}
            {showSuccessModal && (
              <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-3 sm:p-4 transition-all duration-300">
                <div className="bg-[#e2e8f0] border border-slate-300 rounded-3xl sm:rounded-[45px] w-full max-w-[480px] p-6 sm:p-8 md:p-10 shadow-[0_20px_50px_rgba(0,0,0,0.15)] flex flex-col items-center select-none relative transition-all duration-300">
                  {/* Green Check Circle */}
                  <div className="w-16 h-16 sm:w-20 sm:h-20 bg-[#00b050] rounded-full flex items-center justify-center shadow-md select-none">
                    <HugeiconsIcon icon={Tick01Icon} className="w-8 h-8 sm:w-10 sm:h-10 text-white" strokeWidth={4.5} />
                  </div>

                  {/* Thank You & Success messages */}
                  <h2 className="text-lg sm:text-xl font-semibold text-[#0f2d3a] tracking-tight mt-5 sm:mt-6 leading-none">
                    Thank You.
                  </h2>
                  <p className="text-base sm:text-lg font-medium text-[#0f2d3a] tracking-tight mt-2 leading-none">
                    Application Submitted!
                  </p>

                  {/* Reference Number Pill */}
                  <div className="bg-black text-white font-semibold text-[13px] sm:text-[14px] px-6 sm:px-7 py-2 sm:py-2.5 rounded-full mt-6 sm:mt-7 shadow-md tracking-wider">
                    {submittedClaimNumber}
                  </div>

                  {/* Sub-text description */}
                  <p className="text-slate-600 text-xs md:text-[13px] font-normal text-center leading-relaxed mt-5 sm:mt-6 max-w-[320px] select-none">
                    Your accident claim has been received. Our office staff will review your documents.
                  </p>

                  {/* Action buttons */}
                  <div className="mt-7 sm:mt-9 flex flex-col sm:flex-row gap-3 w-full justify-center">
                    <button
                      type="button"
                      onClick={() => {
                        setShowSuccessModal(false);
                        setClaimStep(1);
                        setClaimDesc("");
                        setAccidentFront({ files: [], previews: [] });
                        setAccidentRear({ files: [], previews: [] });
                        setAccidentSide({ files: [], previews: [] });
                        setLicenseFront({ files: [], previews: [] });
                        setLicenseRear({ files: [], previews: [] });
                        setDuplicatesMap({});
                        setActiveTab("home");
                      }}
                      className="bg-[#000080] hover:bg-[#000066] active:scale-[0.97] text-white font-medium text-[13px] sm:text-[14px] px-6 sm:px-8 py-3 sm:py-3.5 rounded-full transition-all duration-150 shadow-[0_4px_12px_rgba(0,0,128,0.25)] flex items-center justify-center border-none cursor-pointer"
                    >
                      Back to Home
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSuccessModal(false);
                        setActiveTab("my_claims");
                      }}
                      className="bg-white hover:bg-slate-50 active:scale-[0.97] text-slate-800 font-medium text-[13px] sm:text-[14px] px-6 sm:px-8 py-3 sm:py-3.5 rounded-full transition-all duration-150 shadow-sm border border-slate-300 flex items-center justify-center cursor-pointer"
                    >
                      View in My Claims
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 4: MY CLAIMS (Exact PolicyHolder My_claims list and details) */}
        {/* ========================================================================= */}
        {activeTab === "my_claims" && (
          <section className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Your Lodged Claims</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Track inspection stages and review documents submitted for authorized vehicles
                </p>
              </div>

              <div className="flex items-center gap-3">
                <button
                  onClick={refreshClaims}
                  disabled={loadingClaims}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl border-none cursor-pointer flex items-center gap-1.5"
                >
                  <span>{loadingClaims ? "Refreshing..." : "Refresh"}</span>
                </button>
                <button
                  onClick={() => setActiveTab("new_claim")}
                  className="px-4 py-2 bg-[#ff9800] hover:bg-[#ff8f00] text-white text-xs font-bold rounded-xl cursor-pointer border-none shadow-sm"
                >
                  + Lodge Claim
                </button>
              </div>
            </div>

            {claims.length === 0 ? (
              <div className="bg-white border border-slate-200/90 rounded-[28px] p-12 text-center shadow-xs">
                <div className="w-12 h-12 bg-slate-50 border border-slate-200 rounded-2xl flex items-center justify-center mx-auto mb-3 text-slate-400">
                  <HugeiconsIcon icon={Clock01Icon} className="w-6 h-6" />
                </div>
                <h3 className="font-bold text-slate-900 text-sm mb-1">No Claims Lodged</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mb-4">
                  You haven't submitted any accident claims for your authorized vehicles yet.
                </p>
                <button
                  onClick={() => setActiveTab("new_claim")}
                  className="px-5 py-2.5 bg-[#0d2a3a] text-white text-xs font-semibold rounded-xl border-none cursor-pointer shadow-sm"
                >
                  Lodge First Claim
                </button>
              </div>
            ) : (
              <div className="bg-white border border-slate-200/90 rounded-[28px] overflow-hidden shadow-xs divide-y divide-slate-100">
                {claims.map((claim) => (
                  <div
                    key={claim.claimNumber}
                    className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="flex items-start sm:items-center gap-3.5">
                      <div className="px-3 py-1.5 bg-slate-900 text-white rounded-xl font-mono font-bold text-xs tracking-wider flex-shrink-0">
                        {formatPlate(claim.vehiclePlate)}
                      </div>

                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-slate-900 text-sm">{claim.claimNumber}</span>
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                            claim.status === "Approved" || claim.status === "Settled"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : claim.status === "Review" || claim.status === "Inspection"
                              ? "bg-blue-50 text-blue-700 border-blue-200"
                              : "bg-amber-50 text-amber-700 border-amber-200"
                          }`}>
                            {claim.status}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {claim.damageType} • Incident: {claim.incidentDate} • {claim.location}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end md:self-auto">
                      <button
                        onClick={() => {
                          setChatTargetClaim(claim.claimNumber);
                          setChatModalOpen(true);
                        }}
                        className="px-3.5 py-2 bg-sky-50 hover:bg-sky-100 text-[#0284c7] font-semibold text-xs rounded-xl border border-sky-200 transition-all flex items-center gap-1.5 cursor-pointer"
                        title="Chat with Policyholder, Branch & Agent on this Claim"
                      >
                        <HugeiconsIcon icon={BubbleChatIcon} className="w-3.5 h-3.5 text-[#0284c7]" />
                        <span>Chat</span>
                      </button>

                      <button
                        onClick={() => handleOpenClaimDetails(claim.claimNumber)}
                        className="px-4 py-2 bg-[#0d2a3a] hover:bg-slate-800 text-white font-semibold text-xs rounded-xl border-none transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                      >
                        <HugeiconsIcon icon={ViewIcon} className="w-3.5 h-3.5 text-white" />
                        <span>View Details</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ========================================================================= */}
        {/* TAB 5: DOCUMENTS (Assigned Vehicles & Claims Documents Only) */}
        {/* ========================================================================= */}
        {activeTab === "documents" && (() => {
          // Calculate requested claims documents
          const requestedClaims = claims.filter(
            (c) => c.documentsRequested || (c.requestedDocuments && c.requestedDocuments.length > 0)
          );

          // Calculate claims with uploaded documents
          const claimsWithDocs = claims.filter((c) => {
            const hasAccidentPhotos =
              (c.accidentPhotos?.front?.length || 0) > 0 ||
              (c.accidentPhotos?.rear?.length || 0) > 0 ||
              (c.accidentPhotos?.side?.length || 0) > 0;
            const hasLicensePhotos =
              (c.drivingLicense?.front?.length || 0) > 0 ||
              (c.drivingLicense?.rear?.length || 0) > 0;
            const hasAdditionalDocs = (c.additionalDocuments?.length || 0) > 0;
            return hasAccidentPhotos || hasLicensePhotos || hasAdditionalDocs;
          });

          return (
            <section className="space-y-8 select-none">
              {/* Filter Tabs Header matching Policy Holder */}
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200/80">
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => setDocFilterTab("all")}
                    className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer ${
                      docFilterTab === "all"
                        ? "bg-[#000080] border-[#000080] text-white shadow-xs font-semibold"
                        : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                    }`}
                  >
                    All Documents ({vehicles.length + claimsWithDocs.length})
                  </button>

                  <button
                    type="button"
                    onClick={() => setDocFilterTab("vehicles")}
                    className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer flex items-center gap-1.5 ${
                      docFilterTab === "vehicles"
                        ? "bg-[#0284c7] border-[#0284c7] text-white shadow-xs font-semibold"
                        : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                    }`}
                  >
                    <HugeiconsIcon icon={Car01Icon} className="w-4 h-4" />
                    <span>Assigned Vehicles Documents ({vehicles.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDocFilterTab("claims")}
                    className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer flex items-center gap-1.5 ${
                      docFilterTab === "claims"
                        ? "bg-emerald-600 border-emerald-600 text-white shadow-xs font-semibold"
                        : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                    }`}
                  >
                    <HugeiconsIcon icon={File01Icon} className="w-4 h-4" />
                    <span>Claims Documents ({claimsWithDocs.length})</span>
                    {requestedClaims.length > 0 && (
                      <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.2 rounded-full animate-pulse">
                        {requestedClaims.length} Action
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setDocFilterTab("upload")}
                    className={`font-medium text-xs md:text-sm px-5 py-2.5 rounded-full border border-solid transition-all cursor-pointer flex items-center gap-1.5 ${
                      docFilterTab === "upload"
                        ? "bg-[#ff9800] border-[#ff9800] text-white shadow-xs font-semibold"
                        : "bg-white hover:bg-slate-50 border-slate-200 text-slate-600"
                    }`}
                  >
                    <HugeiconsIcon icon={Upload01Icon} className="w-4 h-4" />
                    <span>Upload Document</span>
                  </button>
                </div>

                <span className="text-xs text-slate-400 font-medium">
                  Third-Party Authorized Driver: <strong className="text-slate-700">{profile?.driverName}</strong>
                </span>
              </div>

              {/* ================================================================= */}
              {/* SECTION 1: ASSIGNED VEHICLES DOCUMENTS */}
              {/* ================================================================= */}
              {(docFilterTab === "all" || docFilterTab === "vehicles") && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-sky-100 rounded-xl text-[#0284c7]">
                        <HugeiconsIcon icon={Car01Icon} className="w-5 h-5" strokeWidth={2.2} />
                      </div>
                      <div>
                        <h2 className="text-xl font-bold text-slate-900 tracking-tight leading-tight">
                          Assigned Vehicles Insurance Documents
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Official policy schedules and operating authorization records for vehicles assigned to you
                        </p>
                      </div>
                    </div>

                    <span className="px-3 py-1 bg-sky-50 border border-sky-200 text-sky-700 rounded-full text-xs font-bold">
                      {vehicles.length} Assigned {vehicles.length === 1 ? "Vehicle" : "Vehicles"}
                    </span>
                  </div>

                  {vehicles.length === 0 ? (
                    <div className="bg-white border border-slate-200/80 rounded-3xl p-8 text-center shadow-xs">
                      <HugeiconsIcon icon={Car01Icon} className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                      <p className="text-slate-600 font-semibold text-sm">No vehicles assigned</p>
                      <p className="text-slate-400 text-xs mt-1">There are currently no vehicles permitted to this driver pass.</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      {vehicles.map((v) => {
                        const theme = getVehicleTheme(v.vehicleType || "Car");
                        return (
                          <div
                            key={v.numberPlate}
                            className="bg-white border border-slate-200/90 rounded-[28px] p-6 shadow-2xs hover:shadow-md transition-all flex flex-col justify-between"
                          >
                            <div>
                              {/* Header Card: Plate & Active Badge */}
                              <div className="flex items-center justify-between gap-2 mb-4">
                                <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-900 text-white rounded-lg font-mono font-bold text-xs tracking-wider">
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                                  <span>{formatPlate(v.numberPlate)}</span>
                                </div>
                                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Active Policy
                                </span>
                              </div>

                              {/* Vehicle Make/Model */}
                              <div className="flex items-center gap-3.5 mb-4">
                                <div className={`w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 ${theme.bg} ${theme.border} border`}>
                                  {getVehicleIconSvg(v.vehicleType || "Car", `w-6 h-6 ${theme.text}`)}
                                </div>
                                <div>
                                  <h3 className="text-base font-bold text-slate-900 leading-tight">
                                    {v.company} {v.model}
                                  </h3>
                                  <p className="text-xs text-slate-400 mt-0.5">{v.vehicleType} • {v.year}</p>
                                </div>
                              </div>

                              {/* Policy Document Details Box */}
                              <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 space-y-2 text-xs">
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Policy Schedule:</span>
                                  <span className="font-mono font-bold text-slate-800">{v.policyNumber || "SANASA-COMPREHENSIVE"}</span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Registered Policyholder:</span>
                                  <span className="font-semibold text-slate-800">{profile?.policyHolderName}</span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Regional Branch:</span>
                                  <span className="text-slate-800">{profile?.branch || "Galle"} Branch</span>
                                </div>
                                <div className="flex justify-between items-center text-slate-500">
                                  <span>Driver Operating Status:</span>
                                  <span className="font-semibold text-emerald-600">Authorized Third-Party Driver</span>
                                </div>
                              </div>
                            </div>

                            {/* Action Buttons for Vehicle Document */}
                            <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                              <button
                                type="button"
                                onClick={() => setActiveTab("digital_pass")}
                                className="flex-1 py-2.5 px-4 bg-[#0d2a3a] hover:bg-slate-800 text-white font-semibold text-xs rounded-xl transition-all cursor-pointer border-none flex items-center justify-center gap-2 shadow-xs active:scale-95"
                              >
                                <HugeiconsIcon icon={ShieldCheckIcon} className="w-4 h-4 text-cyan-400" />
                                <span>Official Driver Pass</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setClaimPlate(v.numberPlate);
                                  setActiveTab("new_claim");
                                }}
                                className="py-2.5 px-4 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 font-semibold text-xs rounded-xl transition-all cursor-pointer flex items-center justify-center gap-1.5 active:scale-95"
                              >
                                <span>Lodge Claim</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ================================================================= */}
              {/* SECTION 2: CLAIMS DOCUMENTS (Action Required + Uploaded Vault) */}
              {/* ================================================================= */}
              {(docFilterTab === "all" || docFilterTab === "claims") && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-emerald-100 rounded-xl text-emerald-600">
                        <HugeiconsIcon icon={File01Icon} className="w-5 h-5" strokeWidth={2.2} />
                      </div>
                      <div>
                        <h2 className="text-xl font-bold text-slate-900 tracking-tight leading-tight">
                          Claims Documents & Evidence
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Accident evidence photos, driving license, and requested repair reports for authorized claims
                        </p>
                      </div>
                    </div>

                    <span className="px-3 py-1 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-full text-xs font-bold">
                      {claims.length} {claims.length === 1 ? "Claim Record" : "Claim Records"}
                    </span>
                  </div>

                  {/* 2A: REQUESTED DOCUMENTS (ACTION REQUIRED) */}
                  {requestedClaims.length > 0 && (
                    <div className="space-y-4">
                      {requestedClaims.map((claim) => {
                        const docList = claim.requestedDocuments && claim.requestedDocuments.length > 0
                          ? claim.requestedDocuments.join(", ")
                          : "Supporting claim documents";

                        return (
                          <div
                            key={claim.claimNumber}
                            className="bg-red-50/40 border-2 border-red-200 rounded-[28px] p-6 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-6"
                          >
                            <div className="flex items-start gap-4">
                              <div className="p-3 bg-red-100 text-red-600 rounded-2xl flex-shrink-0 animate-pulse">
                                <HugeiconsIcon icon={Alert02Icon} className="w-7 h-7" strokeWidth={2.2} />
                              </div>
                              <div>
                                <div className="flex items-center gap-2">
                                  <h3 className="text-red-700 font-bold text-base leading-snug">
                                    Documents Requested – Action Required
                                  </h3>
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-600 text-white uppercase tracking-wider">
                                    Urgent
                                  </span>
                                </div>
                                <p className="text-slate-700 text-xs md:text-sm font-normal mt-1 leading-relaxed">
                                  Branch office has requested <strong className="text-slate-900 font-semibold">{docList}</strong> for vehicle{" "}
                                  <strong className="text-slate-900 font-semibold">{formatPlate(claim.vehiclePlate)}</strong> (Claim: {claim.claimNumber}).
                                </p>
                                <p className="text-slate-400 text-[11px] mt-1.5 italic">
                                  * Please upload within 3 working days to prevent settlement and inspection delays.
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                setUploadTargetClaim(claim.claimNumber);
                                setDocFilterTab("upload");
                              }}
                              className="bg-red-600 hover:bg-red-700 text-white font-semibold text-xs px-6 py-3 rounded-full transition-all duration-150 shadow-md shadow-red-600/20 active:scale-95 whitespace-nowrap border-none cursor-pointer self-start md:self-auto"
                            >
                              Upload Requested Document
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* 2B: UPLOADED CLAIM DOCUMENTS VAULT */}
                  {claims.length === 0 ? (
                    <div className="bg-white border border-slate-200/80 rounded-3xl p-10 text-center shadow-xs">
                      <HugeiconsIcon icon={File01Icon} className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                      <p className="text-slate-600 font-semibold text-sm">No claim documents found</p>
                      <p className="text-slate-400 text-xs mt-1">
                        Any photos or documents attached during claim lodging or through document requests will appear here.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {claims.map((claim) => {
                        const frontPhotos = claim.accidentPhotos?.front || [];
                        const rearPhotos = claim.accidentPhotos?.rear || [];
                        const sidePhotos = claim.accidentPhotos?.side || [];
                        const allAccidentPhotos = [...frontPhotos, ...rearPhotos, ...sidePhotos].filter(Boolean);

                        const licFront = claim.drivingLicense?.front || [];
                        const licRear = claim.drivingLicense?.rear || [];
                        const allLicensePhotos = [...licFront, ...licRear].filter(Boolean);

                        const additionalDocs = claim.additionalDocuments || [];

                        return (
                          <div
                            key={claim.claimNumber}
                            className="bg-white border border-slate-200/90 rounded-[28px] p-6 shadow-2xs space-y-4"
                          >
                            {/* Claim Header Bar */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                              <div className="flex items-center gap-3">
                                <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center font-bold text-xs">
                                  <HugeiconsIcon icon={File01Icon} className="w-4 h-4 text-cyan-400" />
                                </div>
                                <div>
                                  <div className="flex items-center gap-2">
                                    <h4 className="font-mono font-bold text-slate-900 text-sm">
                                      {claim.claimNumber}
                                    </h4>
                                    <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                                      {formatPlate(claim.vehiclePlate)}
                                    </span>
                                    <span className="text-xs px-2.5 py-0.5 rounded-full font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                      {claim.status}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-400 mt-0.5">
                                    {claim.damageType} • Lodged: {formatDate(claim.createdAt)}
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleOpenClaimDetails(claim.claimNumber)}
                                className="text-xs font-semibold text-sky-600 hover:text-sky-800 bg-sky-50 hover:bg-sky-100 px-3 py-1.5 rounded-xl border border-sky-200 transition-colors cursor-pointer self-start sm:self-auto"
                              >
                                Claim Tracker &rarr;
                              </button>
                            </div>

                            {/* Documents Grid inside Claim */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 pt-1">
                              {/* 1. Accident Photos */}
                              {allAccidentPhotos.length > 0 && (
                                <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col justify-between">
                                  <div>
                                    <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                                      Accident Evidence
                                    </span>
                                    <h5 className="font-bold text-slate-900 text-xs mt-0.5">
                                      Accident Photos ({allAccidentPhotos.length})
                                    </h5>
                                    <p className="text-[11px] text-slate-500 mt-1">
                                      Front, rear, and side impact captures
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenDocViewer(
                                        `Accident Photos – ${claim.claimNumber}`,
                                        allAccidentPhotos,
                                        `Vehicle: ${formatPlate(claim.vehiclePlate)}`,
                                        "Authorized Driver",
                                        claim.createdAt
                                      )
                                    }
                                    className="mt-3 py-1.5 px-3 bg-[#0d2a3a] hover:bg-slate-800 text-white font-semibold text-[11px] rounded-lg transition-all cursor-pointer border-none flex items-center justify-center gap-1.5"
                                  >
                                    <HugeiconsIcon icon={ViewIcon} className="w-3.5 h-3.5 text-white" />
                                    <span>View Photos ({allAccidentPhotos.length})</span>
                                  </button>
                                </div>
                              )}

                              {/* 2. Driving License */}
                              {allLicensePhotos.length > 0 && (
                                <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col justify-between">
                                  <div>
                                    <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                                      Driver Identification
                                    </span>
                                    <h5 className="font-bold text-slate-900 text-xs mt-0.5">
                                      Driving License ({allLicensePhotos.length})
                                    </h5>
                                    <p className="text-[11px] text-slate-500 mt-1">
                                      Authorized driver license front & rear
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenDocViewer(
                                        `Driving License – ${claim.claimNumber}`,
                                        allLicensePhotos,
                                        `Driver: ${profile?.driverName}`,
                                        "Authorized Driver",
                                        claim.createdAt
                                      )
                                    }
                                    className="mt-3 py-1.5 px-3 bg-[#0d2a3a] hover:bg-slate-800 text-white font-semibold text-[11px] rounded-lg transition-all cursor-pointer border-none flex items-center justify-center gap-1.5"
                                  >
                                    <HugeiconsIcon icon={ViewIcon} className="w-3.5 h-3.5 text-white" />
                                    <span>View License ({allLicensePhotos.length})</span>
                                  </button>
                                </div>
                              )}

                              {/* 3. Additional Documents */}
                              {additionalDocs.map((doc, dIdx) => (
                                <div
                                  key={dIdx}
                                  className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col justify-between"
                                >
                                  <div>
                                    <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                                      Supporting Document
                                    </span>
                                    <h5 className="font-bold text-slate-900 text-xs mt-0.5 truncate" title={doc.name}>
                                      {doc.name}
                                    </h5>
                                    <p className="text-[11px] text-slate-500 mt-1">
                                      Uploaded by {doc.uploadedBy || "Driver"}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenDocViewer(
                                        `${doc.name} – ${claim.claimNumber}`,
                                        [doc.url],
                                        `Claim: ${claim.claimNumber} • ${formatPlate(claim.vehiclePlate)}`,
                                        doc.uploadedBy || "Authorized Driver",
                                        doc.uploadedAt || claim.createdAt
                                      )
                                    }
                                    className="mt-3 py-1.5 px-3 bg-[#0284c7] hover:bg-[#0275a1] text-white font-semibold text-[11px] rounded-lg transition-all cursor-pointer border-none flex items-center justify-center gap-1.5"
                                  >
                                    <HugeiconsIcon icon={ViewIcon} className="w-3.5 h-3.5 text-white" />
                                    <span>View Document</span>
                                  </button>
                                </div>
                              ))}

                              {/* Quick Attach Document card */}
                              <div
                                onClick={() => {
                                  setUploadTargetClaim(claim.claimNumber);
                                  setDocFilterTab("upload");
                                }}
                                className="p-4 border-2 border-dashed border-slate-200 hover:border-sky-400 rounded-2xl flex flex-col items-center justify-center text-center cursor-pointer transition-all hover:bg-sky-50/50"
                              >
                                <HugeiconsIcon icon={Upload01Icon} className="w-6 h-6 text-sky-600 mb-1" />
                                <span className="font-bold text-xs text-slate-800">Attach Document</span>
                                <span className="text-[10px] text-slate-400">Add report or estimate to this claim</span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ================================================================= */}
              {/* SECTION 3: UPLOAD SUPPORTING DOCUMENT FORM */}
              {/* ================================================================= */}
              {(docFilterTab === "all" || docFilterTab === "upload") && (
                <div className="bg-white border border-slate-200/90 rounded-[28px] p-6 sm:p-8 shadow-2xs space-y-5">
                  <div className="flex items-center gap-3 pb-3 border-b border-slate-100">
                    <div className="p-2 bg-amber-100 rounded-xl text-amber-700">
                      <HugeiconsIcon icon={Upload01Icon} className="w-5 h-5" strokeWidth={2.2} />
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-900 text-base leading-tight">
                        Upload Supporting Document to Claim
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Attach repair estimates, police reports, or additional vehicle accident evidence
                      </p>
                    </div>
                  </div>

                  {docUploadSuccess && (
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-700 text-xs flex items-center gap-2">
                      <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-4 h-4 text-emerald-600" />
                      <span>{docUploadSuccess}</span>
                    </div>
                  )}
                  {docUploadError && (
                    <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs flex items-center gap-2">
                      <HugeiconsIcon icon={Alert02Icon} className="w-4 h-4 text-rose-600" />
                      <span>{docUploadError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div>
                      <label className="block text-slate-700 font-bold mb-1">
                        Select Authorized Claim <span className="text-red-500">*</span>
                      </label>
                      <select
                        value={uploadTargetClaim}
                        onChange={(e) => setUploadTargetClaim(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-800 focus:outline-none focus:border-[#0d2a3a]"
                      >
                        <option value="">-- Choose Claim --</option>
                        {claims.map((c) => (
                          <option key={c.claimNumber} value={c.claimNumber}>
                            {c.claimNumber} ({formatPlate(c.vehiclePlate)} - {c.damageType})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-700 font-bold mb-1">
                        Document Title / Type <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Police Report, Garage Estimate, Repair Bill"
                        value={docName}
                        onChange={(e) => setDocName(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-800 focus:outline-none focus:border-[#0d2a3a]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold text-xs mb-1">
                      Select Document File (JPG, PNG or PDF) <span className="text-red-500">*</span>
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={(e) => handleImageFile(e, setDocFileBase64)}
                        className="text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200 cursor-pointer"
                      />
                      {docFileBase64 && (
                        <span className="text-xs text-emerald-600 font-semibold flex items-center gap-1">
                          <HugeiconsIcon icon={CheckmarkCircle01Icon} className="w-3.5 h-3.5 text-emerald-600" />
                          <span>File Attached</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="pt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={handleUploadDocument}
                      disabled={uploadingDoc || !uploadTargetClaim || !docName || !docFileBase64}
                      className="px-6 py-2.5 bg-[#0d2a3a] hover:bg-slate-800 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center gap-2 border-none active:scale-95"
                    >
                      {uploadingDoc ? (
                        <>
                          <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          <span>Uploading...</span>
                        </>
                      ) : (
                        <>
                          <HugeiconsIcon icon={Upload01Icon} className="w-3.5 h-3.5 text-white" />
                          <span>Attach to Claim</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })()}

        {/* ========================================================================= */}
        {/* TAB 6: DIGITAL PASS (Official Sanasa Digital Pass) */}
        {/* ========================================================================= */}
        {activeTab === "digital_pass" && (
          <section className="max-w-xl mx-auto space-y-6">
            <div className="bg-white border border-slate-200/90 rounded-[28px] p-6 sm:p-8 shadow-sm relative overflow-hidden">
              <div className="flex items-center justify-between pb-5 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <Image
                    src="/logo.png"
                    alt="Sanasa General Insurance"
                    width={110}
                    height={44}
                    className="h-9 w-auto object-contain"
                  />
                  <div className="border-l border-slate-200 pl-3">
                    <h3 className="font-bold text-slate-900 text-sm">Digital Driver Pass</h3>
                    <p className="text-[11px] text-slate-400">Official Authorization • Sri Lanka</p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span>VERIFIED PASS</span>
                </div>
              </div>

              <div className="py-6 space-y-4">
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold tracking-wider block">Authorized Driver</span>
                  <span className="text-xl font-bold text-slate-900 block mt-0.5">{profile?.driverName}</span>
                </div>

                <div className="grid grid-cols-2 gap-4 text-xs">
                  <div>
                    <span className="text-slate-400 text-[10.5px] uppercase font-bold block">Masked NIC</span>
                    <span className="font-mono text-slate-800 font-semibold">{profile?.driverNicMasked}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[10.5px] uppercase font-bold block">Phone Number</span>
                    <span className="font-mono text-slate-800">{profile?.driverPhone}</span>
                  </div>
                </div>

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 text-xs space-y-2">
                  <div className="flex justify-between text-slate-500">
                    <span>Vehicle Owner (Policyholder):</span>
                    <span className="font-semibold text-slate-900">{profile?.policyHolderName}</span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>Regional Branch Office:</span>
                    <span className="font-semibold text-slate-900">{profile?.branch}</span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>Pass Reference:</span>
                    <span className="font-mono text-[#0d2a3a] font-bold">{profile?.reference}</span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>Verification Token:</span>
                    <span className="font-mono text-slate-900 font-bold">{profile?.verificationToken}</span>
                  </div>
                </div>

                <div>
                  <span className="text-slate-400 text-[10.5px] uppercase font-bold tracking-wider block mb-2">
                    Authorized Operating Vehicles
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {vehicles.map((v) => (
                      <span
                        key={v.numberPlate}
                        className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-900 text-white rounded-lg font-mono font-bold text-xs"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                        <span>{formatPlate(v.numberPlate)}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 text-[11px] text-slate-400">
                <span>Sanasa Central Cryptographic Registry • Valid Across Sri Lanka</span>
                <a
                  href={`${API_URL}/third-party/authorization-certificate/${token}?print=true`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#185a37] hover:bg-[#13492c] text-white text-xs font-bold shadow-md transition-all cursor-pointer"
                >
                  <HugeiconsIcon icon={Download01Icon} size={15} />
                  <span>Download / Print Official PDF Pass</span>
                </a>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* FULL DOCUMENT VIEWER MODAL (Images & PDF Viewer with Slider Controls) */}
      {viewDocModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 transition-all duration-300">
          <div className="bg-white rounded-[32px] md:rounded-[40px] w-full max-w-[760px] p-6 sm:p-10 shadow-[0_20px_50px_rgba(0,0,0,0.12)] flex flex-col relative transition-all duration-300 max-h-[90vh] overflow-y-auto">
            {/* Top Right Close 'X' Button */}
            <button
              type="button"
              onClick={() => setViewDocModalOpen(false)}
              className="absolute top-6 right-6 p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-all cursor-pointer border-none bg-transparent flex items-center justify-center focus:outline-none z-10"
              aria-label="Close"
            >
              <HugeiconsIcon icon={Cancel01Icon} className="w-6 h-6" strokeWidth={2.5} />
            </button>

            {/* Modal Header */}
            <div className="select-none text-left flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pr-10">
              <div>
                <h2 className="text-xl sm:text-[24px] font-bold text-slate-950 tracking-tight leading-tight">
                  {viewDocTitle}
                </h2>
                {viewDocSubtitle && (
                  <p className="text-slate-400 text-xs sm:text-sm font-normal mt-1">
                    {viewDocSubtitle}
                  </p>
                )}
              </div>
              {(viewDocUploadedBy || viewDocUploadedAt) && (
                <div className="text-left sm:text-right select-none">
                  {viewDocUploadedBy && (
                    <p className="text-[#0284c7] font-semibold text-xs m-0">
                      Uploaded By: {viewDocUploadedBy}
                    </p>
                  )}
                  {viewDocUploadedAt && (
                    <p className="text-slate-400 font-normal text-[11px] mt-0.5 m-0">
                      {formatDate(viewDocUploadedAt)}
                    </p>
                  )}
                </div>
              )}
            </div>

            <hr className="border-t border-slate-200 mt-4 mb-4" />

            {/* Viewer Content Frame inside rounded border */}
            <div className="relative border border-slate-200 rounded-[24px] p-4 flex items-center justify-center bg-slate-50 min-h-[320px] max-h-[50vh] overflow-hidden select-none">
              {viewDocFiles[viewDocIndex]?.startsWith("data:application/pdf") ||
              viewDocFiles[viewDocIndex]?.includes(".pdf") ? (
                <iframe
                  src={viewDocFiles[viewDocIndex]}
                  className="w-full h-[400px] border-none rounded-[18px]"
                  title="PDF Document"
                />
              ) : (
                <img
                  src={viewDocFiles[viewDocIndex]}
                  alt="document preview"
                  className="max-w-full max-h-[340px] object-contain rounded-[18px]"
                />
              )}

              {/* Slider Prev Navigation Arrow */}
              {viewDocFiles.length > 1 && viewDocIndex > 0 && (
                <button
                  type="button"
                  onClick={() => setViewDocIndex((prev) => prev - 1)}
                  className="absolute left-4 w-9 h-9 bg-black/60 hover:bg-black/80 text-white rounded-full flex items-center justify-center transition-all cursor-pointer border-none shadow-md"
                >
                  <HugeiconsIcon icon={ArrowLeft01Icon} className="w-5 h-5" strokeWidth={3} />
                </button>
              )}

              {/* Slider Next Navigation Arrow */}
              {viewDocFiles.length > 1 && viewDocIndex < viewDocFiles.length - 1 && (
                <button
                  type="button"
                  onClick={() => setViewDocIndex((prev) => prev + 1)}
                  className="absolute right-4 w-9 h-9 bg-black/60 hover:bg-black/80 text-white rounded-full flex items-center justify-center transition-all cursor-pointer border-none shadow-md"
                >
                  <HugeiconsIcon icon={ArrowRight01Icon} className="w-5 h-5" strokeWidth={3} />
                </button>
              )}
            </div>

            {/* Multi-page file counter */}
            {viewDocFiles.length > 1 && (
              <div className="flex justify-center items-center gap-1.5 mt-3">
                {viewDocFiles.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setViewDocIndex(i)}
                    className={`w-2.5 h-2.5 rounded-full transition-all border-none cursor-pointer ${
                      i === viewDocIndex ? "bg-[#0d2a3a] scale-125" : "bg-slate-300 hover:bg-slate-400"
                    }`}
                  />
                ))}
                <span className="text-xs text-slate-400 ml-2">
                  {viewDocIndex + 1} of {viewDocFiles.length}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Claim Details Modal */}
      {selectedClaim && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-3xl max-w-2xl w-full p-6 shadow-xl relative max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <span className="px-3 py-1 bg-slate-900 text-white rounded-xl font-mono font-bold text-xs">
                  {formatPlate(selectedClaim.vehiclePlate)}
                </span>
                <div>
                  <h3 className="font-mono font-bold text-slate-900 text-sm">{selectedClaim.claimNumber}</h3>
                  <p className="text-[11px] text-slate-400">
                    Lodged: {new Date(selectedClaim.createdAt).toLocaleDateString()}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setSelectedClaim(null)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:text-slate-900 flex items-center justify-center border-none cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 text-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-3">
                Claim Verification Pipeline
              </span>

              <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                {[
                  { step: 1, label: "Submitted" },
                  { step: 2, label: "Branch Review" },
                  { step: 3, label: "Inspection" },
                  { step: 4, label: "Settlement" },
                ].map((s) => {
                  const isDone = (selectedClaim.currentStep || 1) >= s.step;
                  return (
                    <div key={s.step} className="flex flex-col items-center">
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold mb-1 ${
                        isDone ? "bg-[#0d2a3a] text-white" : "bg-slate-200 text-slate-500"
                      }`}>
                        {s.step}
                      </div>
                      <span className={isDone ? "text-slate-900 font-bold" : "text-slate-400"}>
                        {s.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-slate-500">
                <span>Damage Type:</span>
                <span className="text-slate-900 font-semibold">{selectedClaim.damageType}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Location:</span>
                <span className="text-slate-900">{selectedClaim.location}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Branch:</span>
                <span className="text-slate-900">{selectedClaim.branch || profile?.branch}</span>
              </div>
              {selectedClaim.description && (
                <div className="pt-2">
                  <span className="text-slate-500 block mb-1">Description:</span>
                  <p className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-slate-700">
                    {selectedClaim.description}
                  </p>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
              <button
                onClick={() => {
                  setChatTargetClaim(selectedClaim.claimNumber);
                  setSelectedClaim(null);
                  setChatModalOpen(true);
                }}
                className="px-4 py-2 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded-xl text-xs font-semibold cursor-pointer border-none shadow-2xs flex items-center gap-1.5 transition-all"
              >
                <HugeiconsIcon icon={BubbleChatIcon} className="w-4 h-4" />
                <span>Chat with Policyholder, Agent & Branch</span>
              </button>

              <button
                onClick={() => setSelectedClaim(null)}
                className="px-5 py-2 bg-[#0d2a3a] hover:bg-slate-800 text-white rounded-xl text-xs font-semibold cursor-pointer border-none shadow-2xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DIRECT OPERATIONS CHAT MODAL (Chat with Policyholder, Branches & Agents) */}
      {chatModalOpen && profile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-3 sm:p-6 animate-in fade-in duration-200">
          <div className="bg-white rounded-[28px] w-full max-w-5xl h-[88vh] max-h-[750px] shadow-2xl border border-slate-200 flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="p-4 sm:px-6 bg-[#0B1E32] text-white flex items-center justify-between border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-sky-500/20 text-[#00ddff] border border-sky-400/30 flex items-center justify-center shrink-0">
                  <HugeiconsIcon icon={BubbleChatIcon} className="w-5 h-5" strokeWidth={2} />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base leading-tight">
                    Direct Operations Chat
                  </h3>
                  <p className="text-xs text-sky-200/80 leading-tight mt-0.5">
                    Communicate with Vehicle Owner ({profile.policyHolderName}), Branch Officers & Claims Agents
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setChatModalOpen(false)}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer border-none flex items-center justify-center"
                title="Close Chat"
              >
                <HugeiconsIcon icon={Cancel01Icon} className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content: Full DriverClaimChat */}
            <div className="flex-1 min-h-0 overflow-hidden">
              <DriverClaimChat
                apiUrl={API_URL}
                driverSessionToken={sessionToken || ""}
                driverProfile={{
                  driverName: profile.driverName,
                  driverNicRaw: profile.driverNicRaw,
                  driverNicMasked: profile.driverNicMasked,
                  driverPhone: profile.driverPhone,
                  policyHolderName: profile.policyHolderName,
                  policyHolderNicRaw: profile.policyHolderNicRaw,
                  policyHolderEmail: profile.policyHolderEmail,
                  policyHolderPhone: profile.policyHolderPhone,
                  branch: profile.branch,
                  reference: profile.reference,
                }}
                claims={claims}
                initialClaimNumber={chatTargetClaim || claims[0]?.claimNumber || profile.reference}
              />
            </div>
          </div>
        </div>
      )}

      {/* Redesigned Premium Glassmorphic Branches Modal Overlay (Matching PolicyHolderNavbar 100%) */}
      {branchModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[32px] w-full max-w-3xl shadow-2xl border border-slate-100 flex flex-col max-h-[82vh] overflow-hidden select-none animate-in fade-in zoom-in-95 duration-200 relative text-slate-800">
            {/* Ambient background glow inside modal */}
            <div className="absolute -top-24 -right-24 w-48 h-48 rounded-full bg-[#00ddff]/10 blur-3xl pointer-events-none" />
            <div className="absolute -bottom-24 -left-24 w-48 h-48 rounded-full bg-[#004f6e]/10 blur-3xl pointer-events-none" />

            {/* Modal Header */}
            <div className="px-6 md:px-10 py-5 md:py-6 border-b border-slate-100 flex justify-between items-center relative z-10 bg-white/80 backdrop-blur-md">
              <div>
                <h3 className="text-xl md:text-2xl font-semibold text-[#0d2a3a] flex items-center gap-2">
                  <HugeiconsIcon icon={Building04Icon} className="w-6 h-6 text-cyan-600" strokeWidth={2} /> {t.branchTitle || "Sanasa Insurance Branch Network"}
                </h3>
                <p className="text-[10px] md:text-xs text-slate-500 font-normal mt-1">Find your nearest branch and contact details</p>
              </div>
              <button
                type="button"
                onClick={() => setBranchModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 text-xl md:text-2xl font-medium cursor-pointer border-none bg-transparent transition-colors p-2 flex items-center justify-center"
              >
                <HugeiconsIcon icon={Cancel01Icon} className="w-6 h-6" strokeWidth={2} />
              </button>
            </div>

            {/* Search Input Box */}
            <div className="px-6 md:px-10 py-4 bg-slate-50/50 border-b border-slate-100 flex items-center relative z-10">
              <span className="absolute left-10 md:left-14 text-slate-400 flex items-center pointer-events-none">
                <HugeiconsIcon icon={Search01Icon} className="w-5 h-5 text-slate-400" strokeWidth={2} />
              </span>
              <input
                type="text"
                value={branchSearchQuery}
                onChange={(e) => setBranchSearchQuery(e.target.value)}
                placeholder={t.branchSearchPlaceholder || "Search city, branch name or district..."}
                className="w-full pl-10 md:pl-12 pr-4 py-2.5 md:py-3 rounded-2xl border border-slate-200 text-xs md:text-sm focus:outline-none focus:ring-2 focus:ring-[#00ddff] focus:border-transparent transition-all shadow-inner bg-white text-slate-800 font-normal placeholder:text-slate-400"
              />
            </div>

            {/* Modal Body (Scroll list) */}
            <div className="p-5 md:p-10 overflow-y-auto flex flex-col gap-4 bg-slate-50/40 flex-1 relative z-10">
              {filteredBranches.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {filteredBranches.map((b, idx) => (
                    <div key={idx} className="bg-white/90 backdrop-blur-sm border border-slate-200/80 rounded-[24px] p-6 shadow-[0_4px_20px_rgba(0,0,0,0.01)] hover:shadow-md hover:-translate-y-0.5 hover:border-[#00ddff]/60 transition-all duration-200 flex flex-col justify-between gap-4 group">
                      <div className="flex flex-col gap-2">
                        <h4 className="text-[#0d2a3a] font-medium text-base md:text-[17px] tracking-tight group-hover:text-cyan-600 transition-colors">
                          {b.name[lang] || b.name.en}
                        </h4>
                        <p className="text-slate-500 text-xs font-normal leading-relaxed flex items-start gap-1.5">
                          <HugeiconsIcon icon={Location01Icon} className="w-4 h-4 text-cyan-600 shrink-0 mt-0.5" strokeWidth={2} />
                          <span>{b.address}</span>
                        </p>
                      </div>
                      <a
                        href={`tel:${b.phone.replace(/\s+/g, "")}`}
                        className="inline-flex items-center justify-center gap-2 bg-[#e0f2fe] hover:bg-[#bae6fd] text-[#0369a1] font-medium text-xs no-underline mt-2 px-4 py-2.5 rounded-xl transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 active:scale-95 shadow-sm"
                      >
                        <HugeiconsIcon icon={Call02Icon} className="w-3.5 h-3.5" strokeWidth={2} /> {t.quickCall || "Call"}: {b.phone}
                      </a>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-16 text-slate-400 font-normal select-none text-sm">
                  No branches found matching your search.
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 md:px-10 py-4 md:py-5 border-t border-slate-100 flex justify-end bg-white relative z-10">
              <button
                type="button"
                onClick={() => setBranchModalOpen(false)}
                className="bg-[#000080] hover:bg-[#000066] text-white font-medium text-xs md:text-sm px-6 md:px-8 py-2.5 md:py-3 rounded-full shadow-md hover:shadow-lg transition-all border-none cursor-pointer hover:-translate-y-0.5 active:translate-y-0 active:scale-95 duration-150 outline-none"
              >
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}



      {/* POLICYHOLDER FOOTER (Exact same footer used across the entire Policyholder website) */}
      <PolicyHolderFooter />
    </div>
  );
}
