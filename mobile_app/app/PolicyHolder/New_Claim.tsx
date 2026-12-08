import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Dimensions,
  Platform,
  Alert,
  ImageBackground,
  Modal,
  Image,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import PolicyHolderNavbar from "../Components/PolicyHolder/page";
import { API_BASE_URL } from "../_config";
import { compressImageMobile } from "../../utils/imageCompressor";
import MapDisplay from "../Components/PolicyHolder/MapDisplay";
import MapSelectorModal from "../Components/PolicyHolder/MapSelectorModal";

const { width: SCREEN_W } = Dimensions.get("window");

interface Vehicle {
  numberPlate: string;
  vehicleType: string;
  year: string | number;
  company: string;
  model: string;
}

interface PhotoState {
  uri: string;
  base64: string;
}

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
    const loc = props.locality.split(';')[0].trim();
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
  return Math.abs(parseFloat(lat1) - parseFloat(lat2)) < threshold &&
         Math.abs(parseFloat(lon1) - parseFloat(lon2)) < threshold;
}

function areNamesSimilar(n1: string, n2: string): boolean {
  const name1 = n1.split(',')[0].toLowerCase().trim();
  const name2 = n2.split(',')[0].toLowerCase().trim();
  if (name1 === name2) return true;
  if (name1.includes(name2) || name2.includes(name1)) {
    return true;
  }
  return false;
}

function getResultScore(item: any, queryWords: string[]): number {
  const name = item.display_name.toLowerCase();
  const key = (item.category_key || "").toLowerCase();
  const value = (item.category_value || "").toLowerCase();
  
  const firstPart = item.display_name.split(',')[0].toLowerCase();
  const restPart = item.display_name.split(',').slice(1).join(',').toLowerCase();

  let score = 0;

  for (const word of queryWords) {
    if (firstPart.includes(word)) {
      score += 25;
    } else if (restPart.includes(word)) {
      score += 5;
    }
  }

  if (queryWords.length > 0 && firstPart.includes(queryWords[0])) {
    score += 30;
  }

  const queryStr = queryWords.join(' ');
  if (firstPart === queryStr) {
    score += 40;
  }

  if (queryWords.includes("railway") || queryWords.includes("train")) {
    if (key === "railway") {
      score += 50;
    }
    if (value === "station") {
      score += 20;
    }
  }
  
  if (queryWords.includes("police")) {
    if (value === "police" || key === "police" || name.includes("police")) {
      score += 50;
    }
  }

  if (queryWords.includes("bus")) {
    if (value === "bus_station" || value === "bus_stop" || key === "bus") {
      score += 50;
    }
  }

  if (queryWords.includes("hospital") || queryWords.includes("clinic")) {
    if (value === "hospital" || value === "clinic" || (key === "amenity" && value === "hospital")) {
      score += 50;
    }
  }

  return score;
}

export interface DriverClaimMode {
  sessionToken: string;
  authorizedVehicles: Vehicle[];
  initialVehiclePlate?: string;
  onCancel?: () => void;
  onSuccess?: (claimNumber: string) => void;
}

export default function FileNewClaim({ driverMode }: { driverMode?: DriverClaimMode } = {}) {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [userNic, setUserNic] = useState("");

  // Wizard Steps
  const [currentStep, setCurrentStep] = useState(1);

  // Form Fields State
  const [selectedVehicle, setSelectedVehicle] = useState("");
  const [incidentDate, setIncidentDate] = useState("");
  const [incidentTime, setIncidentTime] = useState("");
  const [damageType, setDamageType] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("Colombo, Sri Lanka");
  const [latitude, setLatitude] = useState(6.9271);
  const [longitude, setLongitude] = useState(79.8612);

  // Other vehicle details
  const [otherVehiclesInvolved, setOtherVehiclesInvolved] = useState("No");
  const [otherVehiclesCount, setOtherVehiclesCount] = useState(1);
  const [otherVehicles, setOtherVehicles] = useState<any[]>([]);

  useEffect(() => {
    if (otherVehiclesInvolved === "No") {
      setOtherVehicles([]);
      return;
    }
    setOtherVehicles((prev) => {
      const next = [...prev];
      if (next.length < otherVehiclesCount) {
        for (let i = next.length; i < otherVehiclesCount; i++) {
          next.push({
            vehiclePlate: "",
            insuranceCompany: "",
            policyNumber: "",
            driverName: "",
            licensePhotos: [],
            vehiclePhotos: []
          });
        }
      } else if (next.length > otherVehiclesCount) {
        return next.slice(0, otherVehiclesCount);
      }
      return next;
    });
  }, [otherVehiclesInvolved, otherVehiclesCount]);

  const updateOtherVehicleField = (index: number, field: string, value: any) => {
    setOtherVehicles((prev) => {
      const next = [...prev];
      if (next[index]) {
        next[index] = { ...next[index], [field]: value };
      }
      return next;
    });
  };

  // Duplicate photo detection state
  const [duplicatesMap, setDuplicatesMap] = useState<
    Record<
      string,
      {
        matchedClaimNumber: string;
        matchedVehiclePlate: string;
        matchedIncidentDate: string;
        similarity: string;
        message: string;
        photoType?: string;
      }
    >
  >({});
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);

  // Check duplicate photo against backend
  const checkDuplicateMobilePhoto = async (photoKey: string, base64Data: string, typeLabel: string) => {
    // Skip checking driving license photos entirely
    if (
      photoKey.toLowerCase().includes("license") ||
      typeLabel.toLowerCase().includes("license") ||
      typeLabel.toLowerCase().includes("driving")
    ) {
      return;
    }

    try {
      setIsCheckingDuplicates(true);
      const res = await fetch(`${API_BASE_URL}/api/policy-holder/check-duplicate-photos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          photos: [{ id: photoKey, type: typeLabel, base64: base64Data }]
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.hasDuplicate && Array.isArray(data.duplicates) && data.duplicates.length > 0) {
          const dup = data.duplicates[0];
          setDuplicatesMap((prev) => ({
            ...prev,
            [photoKey]: dup
          }));
          Alert.alert(
            "⚠️ Duplicate Photo Detected",
            `The photo selected for "${typeLabel}" was already submitted under Claim #${dup.matchedClaimNumber} (${dup.matchedVehiclePlate || "Previous Claim"}) on ${dup.matchedIncidentDate} (${dup.similarity}).\n\nPlease remove this photo and upload a fresh, authentic photo for this accident.`,
            [{ text: "Understood", style: "destructive" }]
          );
        } else {
          setDuplicatesMap((prev) => {
            const next = { ...prev };
            delete next[photoKey];
            return next;
          });
        }
      }
    } catch (err) {
      console.warn("Duplicate image check error:", err);
    } finally {
      setIsCheckingDuplicates(false);
    }
  };

  const selectOtherVehiclePhoto = async (index: number, photoField: "licensePhotos" | "vehiclePhotos") => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission Required", "Please allow photo access to upload files.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
    });

    if (!result.canceled && result.assets && result.assets.length > 0) {
      try {
        const asset = result.assets[0];
        const base64Data = await compressImageMobile(asset.uri);
        let nextIndex = 0;
        setOtherVehicles((prev) => {
          const next = [...prev];
          if (next[index]) {
            const currentPhotos = next[index][photoField] || [];
            nextIndex = currentPhotos.length;
            next[index] = {
              ...next[index],
              [photoField]: [
                ...currentPhotos,
                { uri: asset.uri, base64: base64Data }
              ]
            };
          }
          return next;
        });

        const photoKey = `other_${index}_${photoField}_${nextIndex}`;
        const typeLabel = photoField === "licensePhotos" ? `Third-Party #${index + 1} License` : `Third-Party #${index + 1} Damage`;
        if (photoField !== "licensePhotos") {
          await checkDuplicateMobilePhoto(photoKey, base64Data, typeLabel);
        }
      } catch (err) {
        Alert.alert("Error", "Failed to compress selected image.");
      }
    }
  };

  const removeOtherVehiclePhoto = (index: number, photoField: "licensePhotos" | "vehiclePhotos", photoIndex: number) => {
    setOtherVehicles((prev) => {
      const next = [...prev];
      if (next[index]) {
        const currentPhotos = next[index][photoField] || [];
        next[index] = {
          ...next[index],
          [photoField]: currentPhotos.filter((_: any, pIdx: number) => pIdx !== photoIndex)
        };
      }
      return next;
    });

    const photoKey = `other_${index}_${photoField}_${photoIndex}`;
    setDuplicatesMap((prev) => {
      const next = { ...prev };
      delete next[photoKey];
      return next;
    });
  };

  // Search suggestion state variables
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [showResultsDropdown, setShowResultsDropdown] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isUserTyping, setIsUserTyping] = useState(false);
  const isRestored = useRef(false);

  // Loading States
  const [isVehiclesLoading, setIsVehiclesLoading] = useState(true);
  const [isLocating, setIsLocating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Success Modal States
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [generatedClaimNumber, setGeneratedClaimNumber] = useState("");
  const [showMapModal, setShowMapModal] = useState(false);

  // Photo uploads
  const [accidentFront, setAccidentFront] = useState<PhotoState | null>(null);
  const [accidentRear, setAccidentRear] = useState<PhotoState | null>(null);
  const [accidentSide, setAccidentSide] = useState<PhotoState | null>(null);
  const [licenseFront, setLicenseFront] = useState<PhotoState | null>(null);
  const [licenseRear, setLicenseRear] = useState<PhotoState | null>(null);

  const damageTypes = [
    "Front Bumper / Grille Damage",
    "Rear Bumper Damage",
    "Side Scratch / Dent (Left/Right)",
    "Windshield / Glass Crack",
    "Engine / Mechanical Failure",
    "Suspension Damage",
    "Total Loss / Rollover",
    "Other Accident Damage"
  ];

  useEffect(() => {
    if (driverMode) {
      const authList = (driverMode.authorizedVehicles || []).map((v) => ({
        numberPlate: v.numberPlate,
        vehicleType: v.vehicleType || "Car",
        year: v.year || "",
        company: v.company || "",
        model: v.model || ""
      }));
      setVehicles(authList);
      if (driverMode.initialVehiclePlate) {
        setSelectedVehicle(driverMode.initialVehiclePlate);
      } else if (authList.length === 1) {
        setSelectedVehicle(authList[0].numberPlate);
      }
      setIsVehiclesLoading(false);
      isRestored.current = true;
      return;
    }

    (async () => {
      // 1. Load user context
      const userStr = await AsyncStorage.getItem("logged_in_user");
      if (userStr) {
        try {
          const user = JSON.parse(userStr);
          if (user.nic) {
            setUserNic(user.nic);
            loadVehicles(user.nic, user.vehicles);
          }
        } catch (e) {
          console.error(e);
        }
      }

      // 2. Load draft details
      try {
        const draftStr = await AsyncStorage.getItem("current_claim_draft");
        if (draftStr) {
          const draft = JSON.parse(draftStr);
          if (draft.selectedVehicle) setSelectedVehicle(draft.selectedVehicle);
          if (draft.incidentDate) setIncidentDate(draft.incidentDate);
          if (draft.incidentTime) setIncidentTime(draft.incidentTime);
          if (draft.damageType) setDamageType(draft.damageType);
          if (draft.description) setDescription(draft.description);
          if (draft.address) setAddress(draft.address);
          if (draft.latitude) setLatitude(draft.latitude);
          if (draft.longitude) setLongitude(draft.longitude);

          if (draft.otherVehiclesInvolved) setOtherVehiclesInvolved(draft.otherVehiclesInvolved);
          if (draft.otherVehiclesCount) setOtherVehiclesCount(draft.otherVehiclesCount);
          if (draft.otherVehicles) {
            setOtherVehicles(draft.otherVehicles);
          } else if (draft.otherVehicleDetails) {
            // Backward compatibility fallback from single vehicle details draft
            setOtherVehiclesInvolved("Yes");
            setOtherVehiclesCount(1);
            setOtherVehicles([{
              vehiclePlate: draft.otherVehicleDetails.vehiclePlate || "",
              insuranceCompany: draft.otherVehicleDetails.insuranceCompany || "",
              policyNumber: draft.otherVehicleDetails.policyNumber || "",
              driverName: draft.otherVehicleDetails.driverName || "",
              licensePhotos: (draft.otherVehicleDetails.licensePhotos || []).map((b: string) => ({ uri: b, base64: b })),
              vehiclePhotos: (draft.otherVehicleDetails.vehiclePhotos || []).map((b: string) => ({ uri: b, base64: b }))
            }]);
          }
        }
      } catch (err) {
        console.error("Error restoring draft", err);
      } finally {
        isRestored.current = true;
      }
    })();
  }, []);

  const loadVehicles = async (nic: string, fallbackVehicles: Vehicle[]) => {
    setIsVehiclesLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/policy-holder/vehicles?nic=${nic}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.vehicles) && data.vehicles.length > 0) {
          setVehicles(data.vehicles);
          setIsVehiclesLoading(false);
          return;
        }
      }
      if (Array.isArray(fallbackVehicles) && fallbackVehicles.length > 0) {
        setVehicles(fallbackVehicles);
      }
    } catch (e) {
      console.warn("API load vehicles failed, using fallback:", e);
      if (Array.isArray(fallbackVehicles) && fallbackVehicles.length > 0) {
        setVehicles(fallbackVehicles);
      }
    } finally {
      setIsVehiclesLoading(false);
    }
  };

  const reverseGeocode = async (lat: number, lon: number) => {
    try {
      const addressArray = await Location.reverseGeocodeAsync({
        latitude: lat,
        longitude: lon
      });

      if (addressArray && addressArray.length > 0) {
        const item = addressArray[0];
        const street = item.street || "";
        const city = item.city || item.subregion || "";
        const district = item.district || "";
        const country = item.country || "";
        
        let fullAddress = "";
        if (street) fullAddress += `${street}, `;
        if (district) fullAddress += `${district}, `;
        if (city) fullAddress += `${city}, `;
        if (country) fullAddress += country;

        // Clean up trailing comma/space
        fullAddress = fullAddress.trim().replace(/,\s*$/, "");
        setAddress(fullAddress || `${lat.toFixed(6)}, ${lon.toFixed(6)}`);
      } else {
        setAddress(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);
      }
    } catch (e) {
      console.warn("Reverse geocoding error:", e);
      setAddress(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);
    }
  };

  // Save draft whenever form fields change
  useEffect(() => {
    if (!isRestored.current || !userNic) return;
    (async () => {
      const draft = {
        selectedVehicle,
        incidentDate,
        incidentTime,
        damageType,
        description,
        address,
        latitude,
        longitude,
        otherVehiclesInvolved,
        otherVehiclesCount,
        otherVehicles
      };
      await AsyncStorage.setItem("current_claim_draft", JSON.stringify(draft));
    })();
  }, [
    selectedVehicle,
    incidentDate,
    incidentTime,
    damageType,
    description,
    address,
    latitude,
    longitude,
    otherVehiclesInvolved,
    otherVehiclesCount,
    otherVehicles,
    userNic
  ]);

  const geocodeAddressForSuggestions = async (addrStr: string) => {
    if (!addrStr || addrStr.trim() === "") return;

    const bbox = "78.5,5.5,82.5,10.5";
    const headers = {
      "User-Agent": "SanasaInsuranceMobileApp/1.0 (contact: support@sanasainsurance.lk)"
    };

    const variations = [addrStr];
    const qLower = addrStr.toLowerCase();
    const queryWords = qLower.split(/\s+/).filter(w => w.length > 0);

    if ((qLower.includes("railway") || qLower.includes("train") || qLower.includes("police") || qLower.includes("bus")) && !qLower.includes("station") && !qLower.includes("stand")) {
      variations.push(addrStr + " station");
    }

    try {
      const fetchPromises = [];
      for (const qVar of variations) {
        const urlNominatim = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(qVar)}&limit=20&countrycodes=lk`;
        const urlPhoton = `https://photon.komoot.io/api/?q=${encodeURIComponent(qVar)}&limit=20&bbox=${bbox}&lang=en`;

        fetchPromises.push(
          fetch(urlNominatim, { headers }).then(r => r.json().catch(() => [])),
          fetch(urlPhoton).then(r => r.json().catch(() => ({ features: [] })))
        );
      }

      const fetchResults = await Promise.all(fetchPromises);
      let combined: any[] = [];

      for (let i = 0; i < fetchResults.length; i++) {
        const isPhotonResult = (i % 2 === 1);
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
        const exists = deduplicated.some(d => 
          (areCoordsClose(d.lat, d.lon, item.lat, item.lon) && areNamesSimilar(d.display_name, item.display_name)) ||
          d.display_name.toLowerCase() === item.display_name.toLowerCase()
        );
        if (!exists) {
          deduplicated.push(item);
        }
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

  // Autocomplete suggestions debouncer for main page
  useEffect(() => {
    if (!isUserTyping || !address || address.trim() === "" || address === "Colombo, Sri Lanka" || address.startsWith("Loading")) {
      return;
    }

    const delayDebounceFn = setTimeout(async () => {
      geocodeAddressForSuggestions(address);
    }, 250); // 250ms debounce

    return () => clearTimeout(delayDebounceFn);
  }, [address, isUserTyping]);

  const handleSelectSuggestion = (result: any) => {
    const lat = parseFloat(result.lat);
    const lon = parseFloat(result.lon);
    setIsUserTyping(false);
    setLatitude(lat);
    setLongitude(lon);
    setAddress(result.display_name);
    setShowResultsDropdown(false);
    setSearchResults([]);
  };

  const geocodeAddress = async (addrStr: string) => {
    if (!addrStr || addrStr.trim() === "") return;
    setIsUserTyping(false);
    setShowResultsDropdown(false);
    setIsSearching(true);

    const bbox = "78.5,5.5,82.5,10.5";
    const headers = {
      "User-Agent": "SanasaInsuranceMobileApp/1.0 (contact: support@sanasainsurance.lk)"
    };

    const variations = [addrStr];
    const qLower = addrStr.toLowerCase();
    const queryWords = qLower.split(/\s+/).filter(w => w.length > 0);

    if ((qLower.includes("railway") || qLower.includes("train") || qLower.includes("police") || qLower.includes("bus")) && !qLower.includes("station") && !qLower.includes("stand")) {
      variations.push(addrStr + " station");
    }

    try {
      const fetchPromises = [];
      for (const qVar of variations) {
        const urlNominatim = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(qVar)}&limit=20&countrycodes=lk`;
        const urlPhoton = `https://photon.komoot.io/api/?q=${encodeURIComponent(qVar)}&limit=20&bbox=${bbox}&lang=en`;

        fetchPromises.push(
          fetch(urlNominatim, { headers }).then(r => r.json().catch(() => [])),
          fetch(urlPhoton).then(r => r.json().catch(() => ({ features: [] })))
        );
      }

      const fetchResults = await Promise.all(fetchPromises);
      let combined: any[] = [];

      for (let i = 0; i < fetchResults.length; i++) {
        const isPhotonResult = (i % 2 === 1);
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
        const exists = deduplicated.some(d => 
          (areCoordsClose(d.lat, d.lon, item.lat, item.lon) && areNamesSimilar(d.display_name, item.display_name)) ||
          d.display_name.toLowerCase() === item.display_name.toLowerCase()
        );
        if (!exists) {
          deduplicated.push(item);
        }
      }

      if (deduplicated.length > 0) {
        setSearchResults(deduplicated);
        setShowResultsDropdown(false);

        const lat = parseFloat(deduplicated[0].lat);
        const lon = parseFloat(deduplicated[0].lon);
        setLatitude(lat);
        setLongitude(lon);
        setAddress(deduplicated[0].display_name);
      } else {
        setSearchResults([]);
        setShowResultsDropdown(false);
        Alert.alert("Location Not Found", "Could not find coordinates for this address.");
      }
    } catch (err) {
      console.warn("Geocoding address failed:", err);
      Alert.alert("Location Not Found", "Could not find coordinates for this address.");
    } finally {
      setIsSearching(false);
    }
  };

  const handleLocationSelect = async (lat: number, lon: number) => {
    setLatitude(lat);
    setLongitude(lon);
    await reverseGeocode(lat, lon);
  };

  const handleGPSLocation = async () => {
    setIsLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Permission Denied", "Please enable location permissions in your app settings to retrieve your coordinates.");
        setIsLocating(false);
        return;
      }

      const location = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      const { latitude: lat, longitude: lon } = location.coords;
      setLatitude(lat);
      setLongitude(lon);
      
      await reverseGeocode(lat, lon);
    } catch (e) {
      console.error("GPS retrieval error:", e);
      Alert.alert("Error", "Could not retrieve your current location. Please verify that your device GPS is turned on and try again.");
    } finally {
      setIsLocating(false);
    }
  };

  const selectPhoto = async (
    photoKey: string,
    typeLabel: string,
    stateSetter: React.Dispatch<React.SetStateAction<PhotoState | null>>
  ) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission Required", "Please allow photo access to upload files.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
    });

    if (!result.canceled && result.assets && result.assets.length > 0) {
      try {
        const asset = result.assets[0];
        const base64Data = await compressImageMobile(asset.uri);
        stateSetter({
          uri: asset.uri,
          base64: base64Data
        });
        const isLicense = photoKey.toLowerCase().includes("license") || typeLabel.toLowerCase().includes("license");
        if (!isLicense) {
          await checkDuplicateMobilePhoto(photoKey, base64Data, typeLabel);
        }
      } catch (err) {
        Alert.alert("Error", "Failed to compress selected image.");
      }
    }
  };

  const removePhoto = (
    photoKey: string,
    stateSetter: React.Dispatch<React.SetStateAction<PhotoState | null>>
  ) => {
    stateSetter(null);
    setDuplicatesMap((prev) => {
      const next = { ...prev };
      delete next[photoKey];
      return next;
    });
  };

  const selectMultiplePhotos = async (stateSetter: React.Dispatch<React.SetStateAction<PhotoState[]>>) => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission Required", "Please allow photo access to upload files.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
    });

    if (!result.canceled && result.assets && result.assets.length > 0) {
      try {
        const asset = result.assets[0];
        const base64Data = await compressImageMobile(asset.uri);
        stateSetter((prev) => [
          ...prev,
          {
            uri: asset.uri,
            base64: base64Data
          }
        ]);
      } catch (err) {
        Alert.alert("Error", "Failed to compress selected image.");
      }
    }
  };

  const removeMultiplePhoto = (index: number, stateSetter: React.Dispatch<React.SetStateAction<PhotoState[]>>) => {
    stateSetter((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleNextStep = async () => {
    if (!selectedVehicle || !incidentDate || !incidentTime || !damageType || !description || !address) {
      Alert.alert("Required Fields", "Please fill in all incident details before proceeding.");
      return;
    }

    const dateReg = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateReg.test(incidentDate.trim())) {
      Alert.alert("Invalid Date Format", "Please enter the date in YYYY-MM-DD format.");
      return;
    }

    const inputDate = new Date(incidentDate.trim());
    if (isNaN(inputDate.getTime())) {
      Alert.alert("Invalid Date", "Please enter a valid date.");
      return;
    }

    const today = new Date();
    today.setHours(23, 59, 59, 999);
    const lastWeek = new Date();
    lastWeek.setDate(today.getDate() - 7);
    lastWeek.setHours(0, 0, 0, 0);

    if (inputDate > today) {
      Alert.alert("Future Date", "The incident date cannot be in the future.");
      return;
    }

    if (inputDate < lastWeek) {
      Alert.alert("Date Too Old", "The incident date must be within the last 7 days.");
      return;
    }

    if (otherVehiclesInvolved === "Yes") {
      for (let i = 0; i < otherVehicles.length; i++) {
        if (!otherVehicles[i].vehiclePlate || otherVehicles[i].vehiclePlate.trim() === "") {
          Alert.alert("Required Fields", `Please enter the Vehicle Number for Vehicle #${i + 1}.`);
          return;
        }
      }
    }

    try {
      const draft = {
        selectedVehicle,
        incidentDate,
        incidentTime,
        damageType,
        description,
        address,
        latitude,
        longitude,
        otherVehiclesInvolved,
        otherVehiclesCount,
        otherVehicles
      };
      await AsyncStorage.setItem("current_claim_draft", JSON.stringify(draft));
    } catch (e) {
      console.warn("Save draft on transition failed:", e);
    }

    setCurrentStep(2);
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;

    // Check duplicate photos (ignoring licenses)
    const duplicateKeys = Object.keys(duplicatesMap).filter((k) => !k.toLowerCase().includes("license"));
    if (duplicateKeys.length > 0) {
      const firstDup = duplicatesMap[duplicateKeys[0]];
      Alert.alert(
        "⚠️ Cannot Submit Duplicate Photos",
        `One or more uploaded photos have already been submitted under Claim #${firstDup.matchedClaimNumber} (${firstDup.similarity}).\n\nPlease remove or replace the flagged photo(s) before submitting this claim.`,
        [{ text: "OK" }]
      );
      return;
    }

    if (!accidentFront && !accidentRear && !accidentSide) {
      Alert.alert("Accident Photos Required", "Please upload at least one accident photo (Front, Rear, or Side).");
      return;
    }
    if (!licenseFront && !licenseRear) {
      Alert.alert("Driving License Required", "Please upload at least one Driving License photo.");
      return;
    }

    setIsSubmitting(true);

    const claimData = {
      userNic,
      vehiclePlate: selectedVehicle,
      incidentDate,
      incidentTime,
      damageType,
      description,
      location: address,
      otherVehicleDetails: otherVehiclesInvolved === "Yes" ? otherVehicles.map(v => ({
        vehiclePlate: (v.vehiclePlate || "").trim(),
        insuranceCompany: (v.insuranceCompany || "").trim(),
        policyNumber: (v.policyNumber || "").trim(),
        driverName: (v.driverName || "").trim(),
        licensePhotos: (v.licensePhotos || []).map((p: any) => p.base64),
        vehiclePhotos: (v.vehiclePhotos || []).map((p: any) => p.base64)
      })) : [],
      accidentPhotos: {
        front: accidentFront ? [accidentFront.base64] : [],
        rear: accidentRear ? [accidentRear.base64] : [],
        side: accidentSide ? [accidentSide.base64] : []
      },
      drivingLicense: {
        front: licenseFront ? [licenseFront.base64] : [],
        rear: licenseRear ? [licenseRear.base64] : []
      }
    };

    try {
      const submitEndpoint = driverMode
        ? `${API_BASE_URL}/api/third-party/portal/submit-claim`
        : `${API_BASE_URL}/api/policy-holder/new-claim`;
      const submitHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (driverMode?.sessionToken) {
        submitHeaders.Authorization = `Bearer ${driverMode.sessionToken}`;
      }

      const response = await fetch(submitEndpoint, {
        method: "POST",
        headers: submitHeaders,
        body: JSON.stringify(claimData)
      });
      const data = await response.json();
      if (!response.ok) {
        Alert.alert("Submission Failed", data.error || "Failed to submit claim.");
        setIsSubmitting(false);
        return;
      }

      if (!driverMode) {
        // Save local reference for dashboard
        await AsyncStorage.setItem("last_submitted_claim", JSON.stringify({
          ...claimData,
          claimNumber: data.claimNumber,
          status: "Submitted",
          createdAt: new Date().toISOString()
        }));

        // Clear the current claim draft
        await AsyncStorage.removeItem("current_claim_draft");
      }

      setGeneratedClaimNumber(data.claimNumber);
      setShowSuccessModal(true);
    } catch (err) {
      console.error("Submit claim error:", err);
      Alert.alert("Network Error", "Unable to connect to the server. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatNumberPlate = (plate: string): string => {
    if (!plate) return "";
    const cleaned = plate.trim();
    if (cleaned.includes("-")) return cleaned.toUpperCase();
    const lastNumbersMatch = cleaned.match(/^(.*[A-Za-z]+)(\d+)$/);
    if (lastNumbersMatch) {
      return `${lastNumbersMatch[1].trim().toUpperCase()}-${lastNumbersMatch[2]}`;
    }
    return cleaned.toUpperCase();
  };

  const renderUploadBox = (
    photoKey: string,
    label: string,
    photo: PhotoState | null,
    stateSetter: React.Dispatch<React.SetStateAction<PhotoState | null>>
  ) => {
    const isLicenseBox = photoKey.toLowerCase().includes("license") || label.toLowerCase().includes("license");
    const dup = !isLicenseBox ? duplicatesMap[photoKey] : undefined;

    return (
      <View style={styles.uploadBoxContainer}>
        <Text style={styles.uploadLabel}>{label}</Text>
        {photo ? (
          <View style={[styles.previewContainer, dup ? styles.previewContainerDuplicate : null]}>
            <Image source={{ uri: photo.uri }} style={styles.previewImage} />

            {dup && (
              <View style={styles.duplicateWarningBadge}>
                <Ionicons name="warning" size={11} color="#ffffff" />
                <Text style={styles.duplicateWarningBadgeText} numberOfLines={1}>
                  #{dup.matchedClaimNumber}
                </Text>
              </View>
            )}

            <TouchableOpacity style={styles.deletePhotoBtn} onPress={() => removePhoto(photoKey, stateSetter)}>
              <Ionicons name="trash" size={16} color="#ffffff" />
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity style={styles.placeholderBox} onPress={() => selectPhoto(photoKey, label, stateSetter)}>
            <Ionicons name="camera" size={32} color="#94a3b8" />
            <Text style={styles.placeholderTitle}>Select Image</Text>
            <Text style={styles.placeholderDesc}>JPG, PNG up to 5MB</Text>
          </TouchableOpacity>
        )}
        {dup && (
          <Text style={styles.duplicateSubText} numberOfLines={2}>
            ⚠️ Used in #{dup.matchedClaimNumber}
          </Text>
        )}
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <StatusBar style="light" />

      {/* Styled curved header matching the dashboard */}
      <ImageBackground
        source={require("../../assets/images/newclaim1.webp")}
        style={styles.headerBackground}
        imageStyle={styles.headerImageStyle}
      >
        <LinearGradient
          colors={["rgba(13, 42, 58, 0.95)", "rgba(13, 42, 58, 0.82)", "rgba(15, 23, 42, 0.5)"]}
          style={styles.headerGradient}
        >
          <Text style={styles.headerTitle}>New Claim</Text>
          <Text style={styles.headerSubtitle}>
            {currentStep === 1 ? "Step 1 of 2: Incident Details" : "Step 2 of 2: Upload Files"}
          </Text>
        </LinearGradient>
      </ImageBackground>

      {/* Page Body Form */}
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {currentStep === 1 ? (
          /* STEP 1: Details form */
          <View style={styles.formContainer}>
            <Text style={styles.sectionHeader}>Incident & Vehicle Details</Text>

            {/* Select Vehicle */}
            <View style={styles.inputGroup}>
              <Text style={styles.fieldLabel}>Select Vehicle *</Text>
              {isVehiclesLoading ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : (
                <View style={styles.pickerFakeBorder}>
                  <ScrollView horizontal={true} showsHorizontalScrollIndicator={false}>
                    <View style={styles.vehiclePillRow}>
                      {vehicles.map((v) => {
                        const isSelected = selectedVehicle === v.numberPlate;
                        return (
                          <TouchableOpacity
                            key={v.numberPlate}
                            style={[styles.vehiclePill, isSelected && styles.vehiclePillActive]}
                            onPress={() => setSelectedVehicle(v.numberPlate)}
                          >
                            <Text style={[styles.vehiclePillText, isSelected && styles.vehiclePillTextActive]}>
                              {formatNumberPlate(v.numberPlate)} ({v.company})
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </ScrollView>
                </View>
              )}
            </View>

            {/* Date and Time row */}
            <View style={styles.rowInputs}>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <Text style={styles.fieldLabel}>Incident Date *</Text>
                <TextInput
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor="#94a3b8"
                  value={incidentDate}
                  onChangeText={setIncidentDate}
                  style={styles.textInput}
                />
              </View>
              <View style={[styles.inputGroup, { flex: 1 }]}>
                <Text style={styles.fieldLabel}>Incident Time *</Text>
                <TextInput
                  placeholder="HH:MM AM/PM"
                  placeholderTextColor="#94a3b8"
                  value={incidentTime}
                  onChangeText={setIncidentTime}
                  style={styles.textInput}
                />
              </View>
            </View>

            {/* Damage Type Fake Picker */}
            <View style={styles.inputGroup}>
              <Text style={styles.fieldLabel}>Damage Type *</Text>
              <ScrollView horizontal={true} showsHorizontalScrollIndicator={false}>
                <View style={styles.vehiclePillRow}>
                  {damageTypes.map((t) => {
                    const isSelected = damageType === t;
                    return (
                      <TouchableOpacity
                        key={t}
                        style={[styles.vehiclePill, isSelected && styles.vehiclePillActive]}
                        onPress={() => setDamageType(t)}
                      >
                        <Text style={[styles.vehiclePillText, isSelected && styles.vehiclePillTextActive]}>
                          {t}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </ScrollView>
            </View>

            {/* Description Textarea */}
            <View style={styles.inputGroup}>
              <Text style={styles.fieldLabel}>Incident Description *</Text>
              <TextInput
                placeholder="Briefly describe what happened..."
                placeholderTextColor="#94a3b8"
                multiline={true}
                numberOfLines={4}
                value={description}
                onChangeText={setDescription}
                style={[styles.textInput, styles.textareaInput]}
              />
            </View>

            {/* Address */}
            <View style={[styles.inputGroup, { zIndex: 50 }]}>
              <Text style={styles.fieldLabel}>Enter Address or Land Mark *</Text>
              
              <View style={styles.searchBarContainer}>
                <View style={styles.searchInputWrapper}>
                  <Ionicons name="search" size={18} color="#94a3b8" style={styles.searchIcon} />
                  <TextInput
                    style={styles.searchInput}
                    value={address}
                    onChangeText={(text) => {
                      setAddress(text);
                      setIsUserTyping(true);
                      if (!text) {
                        setSearchResults([]);
                        setShowResultsDropdown(false);
                      }
                    }}
                    onSubmitEditing={() => geocodeAddress(address)}
                    placeholder="Where did the incident occur?"
                    placeholderTextColor="#94a3b8"
                    returnKeyType="search"
                  />
                  {address ? (
                    <TouchableOpacity onPress={() => {
                      setAddress("");
                      setSearchResults([]);
                      setShowResultsDropdown(false);
                      setIsUserTyping(false);
                    }} style={styles.clearSearchBtn}>
                      <Ionicons name="close-circle" size={18} color="#94a3b8" />
                    </TouchableOpacity>
                  ) : null}
                </View>
                <TouchableOpacity style={styles.searchBtn} onPress={() => geocodeAddress(address)} disabled={isSearching}>
                  {isSearching ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Ionicons name="search" size={18} color="#ffffff" />
                  )}
                </TouchableOpacity>
              </View>

              {/* Suggestions Dropdown */}
              {showResultsDropdown && searchResults.length > 0 && (
                <View style={styles.suggestionsWrapper}>
                  <ScrollView style={styles.suggestionsContainer} keyboardShouldPersistTaps="handled">
                    {searchResults.map((result, idx) => {
                      const parts = result.display_name.split(",");
                      const mainTitle = parts[0]?.trim() || "";
                      const subTitle = parts.slice(1).join(",").trim() || "";
                      return (
                        <TouchableOpacity
                          key={idx}
                          style={styles.suggestionItem}
                          onPress={() => handleSelectSuggestion(result)}
                        >
                          <View style={styles.suggestionIconWrapper}>
                            <Ionicons name="location" size={16} color="#64748b" />
                          </View>
                          <View style={{ flex: 1, flexDirection: "column" }}>
                            <Text numberOfLines={1} style={styles.suggestionTitle}>
                              {mainTitle}
                            </Text>
                            {subTitle ? (
                              <Text numberOfLines={1} style={styles.suggestionSubtitle}>
                                {subTitle}
                              </Text>
                            ) : null}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>
              )}

              <MapDisplay
                latitude={latitude}
                longitude={longitude}
                onLocationSelect={handleLocationSelect}
              />
            </View>

            {/* Were other vehicles involved */}
            <View style={styles.inputGroup}>
              <Text style={styles.fieldLabel}>Were other vehicles involved? *</Text>
              <View style={styles.binaryToggleRow}>
                <TouchableOpacity
                  style={[
                    styles.binaryToggleBtn,
                    otherVehiclesInvolved === "Yes" && styles.binaryToggleBtnActive
                  ]}
                  onPress={() => setOtherVehiclesInvolved("Yes")}
                >
                  <Text
                    style={[
                      styles.binaryToggleText,
                      otherVehiclesInvolved === "Yes" && styles.binaryToggleTextActive
                    ]}
                  >
                    Yes
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.binaryToggleBtn,
                    otherVehiclesInvolved === "No" && styles.binaryToggleBtnActive
                  ]}
                  onPress={() => setOtherVehiclesInvolved("No")}
                >
                  <Text
                    style={[
                      styles.binaryToggleText,
                      otherVehiclesInvolved === "No" && styles.binaryToggleTextActive
                    ]}
                  >
                    No
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {otherVehiclesInvolved === "Yes" && (
              <View style={styles.inputGroup}>
                <Text style={styles.fieldLabel}>How many vehicles were involved? *</Text>
                <View style={styles.countToggleRow}>
                  {[1, 2, 3, 4].map((num) => {
                    const isActive = otherVehiclesCount === num;
                    return (
                      <TouchableOpacity
                        key={num}
                        style={[
                          styles.countToggleBtn,
                          isActive && styles.countToggleBtnActive
                        ]}
                        onPress={() => setOtherVehiclesCount(num)}
                      >
                        <Text
                          style={[
                            styles.countToggleText,
                            isActive && styles.countToggleTextActive
                          ]}
                        >
                          {num}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {otherVehiclesInvolved === "Yes" && otherVehicles.map((vehicle, index) => (
              <View key={index} style={styles.vehicleSubForm}>
                <Text style={styles.subFormHeader}>Other Vehicle #{index + 1}</Text>
                
                <View style={styles.inputGroup}>
                  <Text style={styles.fieldLabel}>Vehicle Number *</Text>
                  <TextInput
                    placeholder="e.g. WP CAA-1234"
                    placeholderTextColor="#94a3b8"
                    value={vehicle.vehiclePlate}
                    onChangeText={(val) => updateOtherVehicleField(index, "vehiclePlate", val)}
                    style={styles.textInput}
                  />
                </View>

                <View style={styles.rowInputs}>
                  <View style={[styles.inputGroup, { flex: 1 }]}>
                    <Text style={styles.fieldLabel}>Insurance Name</Text>
                    <TextInput
                      placeholder="e.g. Ceylinco"
                      placeholderTextColor="#94a3b8"
                      value={vehicle.insuranceCompany}
                      onChangeText={(val) => updateOtherVehicleField(index, "insuranceCompany", val)}
                      style={styles.textInput}
                    />
                  </View>
                  <View style={[styles.inputGroup, { flex: 1 }]}>
                    <Text style={styles.fieldLabel}>Insurance Number</Text>
                    <TextInput
                      placeholder="e.g. POL-98765"
                      placeholderTextColor="#94a3b8"
                      value={vehicle.policyNumber}
                      onChangeText={(val) => updateOtherVehicleField(index, "policyNumber", val)}
                      style={styles.textInput}
                    />
                  </View>
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.fieldLabel}>Driver Name</Text>
                  <TextInput
                    placeholder="e.g. John Doe"
                    placeholderTextColor="#94a3b8"
                    value={vehicle.driverName}
                    onChangeText={(val) => updateOtherVehicleField(index, "driverName", val)}
                    style={styles.textInput}
                  />
                </View>

                {/* Driver License Photos */}
                <View style={styles.inputGroup}>
                  <Text style={styles.fieldLabel}>Driver's License Photos</Text>
                  <View style={styles.multiplePhotosRow}>
                    {(vehicle.licensePhotos || []).map((photo: any, pIdx: number) => {
                      return (
                        <View key={pIdx} style={styles.multiplePhotoWrapper}>
                          <Image source={{ uri: photo.uri }} style={styles.multiplePhotoThumb} />
                          <TouchableOpacity
                            style={styles.deletePhotoThumbBtn}
                            onPress={() => removeOtherVehiclePhoto(index, "licensePhotos", pIdx)}
                          >
                            <Ionicons name="close" size={12} color="#ffffff" />
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                    <TouchableOpacity
                      style={styles.addPhotoThumbBtn}
                      onPress={() => selectOtherVehiclePhoto(index, "licensePhotos")}
                    >
                      <Ionicons name="camera" size={20} color="#64748b" />
                      <Text style={styles.addPhotoThumbText}>Add Photo</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Vehicle Photos */}
                <View style={styles.inputGroup}>
                  <Text style={styles.fieldLabel}>Vehicle / Damage Photos</Text>
                  <View style={styles.multiplePhotosRow}>
                    {(vehicle.vehiclePhotos || []).map((photo: any, pIdx: number) => {
                      const pKey = `other_${index}_vehiclePhotos_${pIdx}`;
                      const dup = duplicatesMap[pKey];
                      return (
                        <View key={pIdx} style={[styles.multiplePhotoWrapper, dup ? styles.multiplePhotoWrapperDuplicate : null]}>
                          <Image source={{ uri: photo.uri }} style={styles.multiplePhotoThumb} />
                          {dup && (
                            <View style={styles.miniDupBadge}>
                              <Ionicons name="warning" size={10} color="#ffffff" />
                            </View>
                          )}
                          <TouchableOpacity
                            style={styles.deletePhotoThumbBtn}
                            onPress={() => removeOtherVehiclePhoto(index, "vehiclePhotos", pIdx)}
                          >
                            <Ionicons name="close" size={12} color="#ffffff" />
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                    <TouchableOpacity
                      style={styles.addPhotoThumbBtn}
                      onPress={() => selectOtherVehiclePhoto(index, "vehiclePhotos")}
                    >
                      <Ionicons name="camera" size={20} color="#64748b" />
                      <Text style={styles.addPhotoThumbText}>Add Photo</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ))}

            {/* GPS and Map select buttons */}
            <View style={styles.locationButtonsRow}>
              <TouchableOpacity
                style={[styles.locationBtnGps, { flex: 1 }]}
                onPress={handleGPSLocation}
                disabled={isLocating}
                activeOpacity={0.8}
              >
                {isLocating ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Ionicons name="location" size={16} color="#ffffff" />
                )}
                <Text style={styles.locationBtnTextGps}>
                  {isLocating ? "Locating..." : "Use GPS"}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.locationBtnMap, { flex: 1 }]}
                onPress={() => setShowMapModal(true)}
                activeOpacity={0.8}
              >
                <Ionicons name="map" size={16} color="#ffffff" />
                <Text style={styles.locationBtnTextMap}>Select on Map</Text>
              </TouchableOpacity>
            </View>

            <MapSelectorModal
              visible={showMapModal}
              onClose={() => setShowMapModal(false)}
              latitude={latitude}
              longitude={longitude}
              onLocationSelect={handleLocationSelect}
            />

            {/* Action Row */}
            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => {
                  if (driverMode?.onCancel) {
                    driverMode.onCancel();
                  } else {
                    router.push("/PolicyHolder/page" as any);
                  }
                }}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.primaryBtn} onPress={handleNextStep}>
                <Text style={styles.primaryBtnText}>Next Step</Text>
                <Ionicons name="arrow-forward" size={16} color="#ffffff" style={{ marginLeft: 6 }} />
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          /* STEP 2: Photo uploads */
          <View style={styles.formContainer}>
            {Object.keys(duplicatesMap).length > 0 && (
              <View style={styles.duplicateAlertBanner}>
                <Ionicons name="alert-circle" size={22} color="#dc2626" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.duplicateAlertBannerTitle}>
                    Duplicate Photos Detected
                  </Text>
                  <Text style={styles.duplicateAlertBannerDesc}>
                    {Object.keys(duplicatesMap).length} photo(s) match previously submitted claims. Please replace them before submitting.
                  </Text>
                </View>
              </View>
            )}

            <Text style={styles.sectionHeader}>Accident Photos *</Text>
            <View style={styles.photosGrid}>
              {renderUploadBox("accidentFront", "Front Damage", accidentFront, setAccidentFront)}
              {renderUploadBox("accidentRear", "Rear Damage", accidentRear, setAccidentRear)}
              {renderUploadBox("accidentSide", "Side Damage", accidentSide, setAccidentSide)}
            </View>

            <Text style={[styles.sectionHeader, { marginTop: 14 }]}>Driving License *</Text>
            <View style={styles.photosGrid}>
              {renderUploadBox("licenseFront", "License Front", licenseFront, setLicenseFront)}
              {renderUploadBox("licenseRear", "License Rear", licenseRear, setLicenseRear)}
            </View>

            {/* Submit Action Row */}
            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setCurrentStep(1)}
                disabled={isSubmitting}
              >
                <Ionicons name="arrow-back" size={16} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.cancelBtnText}>Back</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.primaryBtn, (isSubmitting || Object.keys(duplicatesMap).length > 0) && { backgroundColor: "#93c5fd" }]}
                onPress={handleSubmit}
                disabled={isSubmitting}
              >
                {isSubmitting ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <>
                    <Text style={styles.primaryBtnText}>Submit Claim</Text>
                    <Ionicons name="shield-checkmark" size={16} color="#ffffff" style={{ marginLeft: 6 }} />
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Success Modal */}
      <Modal visible={showSuccessModal} transparent={true} animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.successCard}>
            <View style={styles.checkCircle}>
              <Ionicons name="checkmark" size={42} color="#ffffff" />
            </View>

            <Text style={styles.successTitle}>Thank You.</Text>
            <Text style={styles.successSubtitle}>Application Submitted!</Text>

            <View style={styles.refPill}>
              <Text style={styles.refText}>{generatedClaimNumber}</Text>
            </View>

            <Text style={styles.successDesc}>
              Your insurance application has been received. Our office staff will review your documents.
            </Text>

            <TouchableOpacity
              style={styles.returnBtn}
              onPress={() => {
                setShowSuccessModal(false);
                if (driverMode?.onSuccess) {
                  driverMode.onSuccess(generatedClaimNumber);
                } else {
                  router.replace("/PolicyHolder/page" as any);
                }
              }}
            >
              <Ionicons name="home" size={16} color="#ffffff" style={{ marginRight: 6 }} />
              <Text style={styles.returnBtnText}>Back to Dashboard</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {!driverMode && <PolicyHolderNavbar />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#f8fafc" },
  scrollContent: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 110 },

  /* Curved background header */
  headerBackground: { width: "100%", height: 190 },
  headerImageStyle: { borderBottomRightRadius: 50 },
  headerGradient: {
    flex: 1,
    borderBottomRightRadius: 50,
    paddingTop: Platform.OS === "ios" ? 54 : 42,
    paddingHorizontal: 20,
    justifyContent: "center",
  },
  headerTitle: { fontSize: 28, color: "#ffffff", fontWeight: "800", letterSpacing: -0.5 },
  headerSubtitle: { fontSize: 12, color: "#e2e8f0", fontWeight: "600", marginTop: 4 },

  /* Form details */
  formContainer: { marginTop: 10 },
  sectionHeader: { fontSize: 16, fontWeight: "800", color: "#0f172a", marginBottom: 12 },
  inputGroup: { marginBottom: 16 },
  fieldLabel: { fontSize: 12.5, color: "#475569", fontWeight: "700", marginBottom: 8 },
  rowInputs: { flexDirection: "row", gap: 12 },

  textInput: {
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderColor: "#e2e8f0",
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === "ios" ? 14 : 10,
    color: "#0f172a",
    fontSize: 13.5,
    fontWeight: "600",
  },
  textareaInput: { minHeight: 90, textAlignVertical: "top" },

  pickerFakeBorder: { paddingVertical: 2 },
  vehiclePillRow: { flexDirection: "row", gap: 8, paddingBottom: 4 },
  vehiclePill: {
    backgroundColor: "#e2e8f0",
    borderRadius: 99,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "transparent",
  },
  vehiclePillActive: {
    backgroundColor: "#eff6ff",
    borderColor: "#3b82f6",
  },
  vehiclePillText: { fontSize: 12.5, color: "#475569", fontWeight: "700" },
  vehiclePillTextActive: { color: "#2563eb" },

  locationButtonsRow: {
    flexDirection: "row",
    gap: 12,
    marginTop: 4,
    marginBottom: 24,
  },
  locationBtnGps: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0284c7",
    borderWidth: 1.5,
    borderColor: "#0284c7",
    borderRadius: 99,
    paddingVertical: 12,
    gap: 8,
    shadowColor: "rgba(2, 132, 199, 0.2)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  locationBtnTextGps: {
    fontSize: 13,
    color: "#ffffff",
    fontWeight: "800",
  },
  locationBtnMap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0284c7",
    borderWidth: 1.5,
    borderColor: "#0284c7",
    borderRadius: 99,
    paddingVertical: 12,
    gap: 8,
    shadowColor: "rgba(2, 132, 199, 0.2)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  locationBtnTextMap: {
    fontSize: 13,
    color: "#ffffff",
    fontWeight: "800",
  },

  /* Photos layout */
  photosGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginBottom: 16,
  },
  uploadBoxContainer: {
    width: (SCREEN_W - 44) / 2 - 4, // 2 column layout
  },
  uploadLabel: { fontSize: 11.5, color: "#475569", fontWeight: "700", marginBottom: 6 },
  placeholderBox: {
    height: 124,
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "#cbd5e1",
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
  },
  placeholderTitle: { fontSize: 12, color: "#475569", fontWeight: "800", marginTop: 6 },
  placeholderDesc: { fontSize: 9, color: "#94a3b8", fontWeight: "600", marginTop: 2 },

  previewContainer: {
    height: 124,
    borderRadius: 20,
    overflow: "hidden",
    position: "relative",
  },
  previewImage: { width: "100%", height: "100%" },
  deletePhotoBtn: {
    position: "absolute",
    top: 6,
    right: 6,
    backgroundColor: "rgba(220, 38, 38, 0.9)",
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },

  /* Action row styling */
  actionsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 20,
    marginBottom: 20,
  },
  cancelBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    borderRadius: 99,
    paddingVertical: 13,
    paddingHorizontal: 28,
  },
  cancelBtnText: { fontSize: 13.5, color: "#475569", fontWeight: "800" },

  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0d2a3a",
    borderRadius: 99,
    paddingVertical: 14,
    paddingHorizontal: 32,
    shadowColor: "rgba(13, 42, 58, 0.2)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 3,
  },
  primaryBtnText: { fontSize: 13.5, color: "#ffffff", fontWeight: "800" },

  /* MODAL SUCCESS STYLE */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.7)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  successCard: {
    backgroundColor: "#e2e8f0",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 36,
    width: "100%",
    maxWidth: 420,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 6,
  },
  checkCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "#00b050",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "rgba(0, 176, 80, 0.4)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 4,
  },
  successTitle: { fontSize: 22, fontWeight: "900", color: "#0d2a3a", marginTop: 18 },
  successSubtitle: { fontSize: 18, fontWeight: "800", color: "#0d2a3a", marginTop: 4 },
  refPill: {
    backgroundColor: "#000000",
    borderRadius: 99,
    paddingHorizontal: 22,
    paddingVertical: 10,
    marginTop: 20,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  refText: { color: "#ffffff", fontSize: 14, fontWeight: "800", letterSpacing: 0.5 },
  successDesc: {
    fontSize: 12.5,
    color: "#475569",
    fontWeight: "700",
    textAlign: "center",
    lineHeight: 18,
    marginTop: 20,
    paddingHorizontal: 10,
  },
  returnBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0d2a3a",
    borderRadius: 99,
    paddingVertical: 12,
    paddingHorizontal: 24,
    marginTop: 24,
    width: "100%",
  },
  returnBtnText: { color: "#ffffff", fontSize: 13, fontWeight: "800" },

  searchBarContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "#e2e8f0",
    paddingHorizontal: 10,
    gap: 8,
    height: 48,
    marginBottom: 10,
  },
  searchInputWrapper: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    height: "100%",
  },
  searchIcon: {
    marginRight: 6,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: "#0f172a",
    fontWeight: "600",
    height: "100%",
    paddingVertical: 0,
  },
  clearSearchBtn: {
    padding: 4,
  },
  searchBtn: {
    backgroundColor: "#0284c7",
    borderRadius: 12,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "rgba(2, 132, 199, 0.3)",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 3,
  },
  suggestionsWrapper: {
    position: "absolute",
    top: 76,
    left: 0,
    right: 0,
    zIndex: 999,
    elevation: 10,
    backgroundColor: "#ffffff",
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    maxHeight: 300,
    overflow: "hidden",
  },
  suggestionsContainer: {
    maxHeight: 300,
  },
  suggestionItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
  },
  suggestionIconWrapper: {
    backgroundColor: "#f1f5f9",
    borderRadius: 99,
    padding: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  suggestionTitle: {
    fontSize: 13,
    color: "#0f172a",
    fontWeight: "700",
  },
  suggestionSubtitle: {
    fontSize: 10,
    color: "#64748b",
    fontWeight: "400",
    marginTop: 2,
  },
  multiplePhotosRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 8,
  },
  multiplePhotoWrapper: {
    width: 72,
    height: 72,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    position: "relative",
    overflow: "hidden",
  },
  multiplePhotoThumb: {
    width: "100%",
    height: "100%",
  },
  deletePhotoThumbBtn: {
    position: "absolute",
    top: 4,
    right: 4,
    backgroundColor: "rgba(220, 38, 38, 0.85)",
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  addPhotoThumbBtn: {
    width: 72,
    height: 72,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    borderStyle: "dashed",
    backgroundColor: "#f8fafc",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  addPhotoThumbText: {
    fontSize: 9,
    fontWeight: "700",
    color: "#64748b",
  },
  binaryToggleRow: {
    flexDirection: "row",
    backgroundColor: "#f1f5f9",
    borderRadius: 99,
    padding: 4,
    gap: 4,
    marginTop: 6,
  },
  binaryToggleBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 99,
  },
  binaryToggleBtnActive: {
    backgroundColor: "#ffffff",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 1,
  },
  binaryToggleText: {
    fontSize: 13,
    color: "#64748b",
    fontWeight: "700",
  },
  binaryToggleTextActive: {
    color: "#0f172a",
  },
  countToggleRow: {
    flexDirection: "row",
    backgroundColor: "#f1f5f9",
    borderRadius: 14,
    padding: 4,
    gap: 4,
    marginTop: 6,
  },
  countToggleBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  countToggleBtnActive: {
    backgroundColor: "#ffffff",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 1,
  },
  countToggleText: {
    fontSize: 13,
    color: "#64748b",
    fontWeight: "700",
  },
  countToggleTextActive: {
    color: "#2563eb",
  },
  vehicleSubForm: {
    backgroundColor: "#f8fafc",
    borderRadius: 24,
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    padding: 16,
    marginBottom: 20,
    marginTop: 8,
  },
  subFormHeader: {
    fontSize: 13,
    fontWeight: "900",
    color: "#0f172a",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 14,
  },
  previewContainerDuplicate: {
    borderWidth: 2.5,
    borderColor: "#ef4444",
  },
  duplicateWarningBadge: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "rgba(220, 38, 38, 0.95)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 3,
    paddingHorizontal: 4,
    gap: 3,
  },
  duplicateWarningBadgeText: {
    color: "#ffffff",
    fontSize: 9.5,
    fontWeight: "800",
  },
  duplicateSubText: {
    color: "#dc2626",
    fontSize: 9.5,
    fontWeight: "700",
    marginTop: 4,
  },
  multiplePhotoWrapperDuplicate: {
    borderWidth: 2,
    borderColor: "#ef4444",
  },
  miniDupBadge: {
    position: "absolute",
    bottom: 3,
    left: 3,
    backgroundColor: "#dc2626",
    borderRadius: 6,
    padding: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  duplicateAlertBanner: {
    backgroundColor: "#fef2f2",
    borderWidth: 1.5,
    borderColor: "#fecaca",
    borderRadius: 18,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 16,
  },
  duplicateAlertBannerTitle: {
    fontSize: 13.5,
    fontWeight: "800",
    color: "#991b1b",
  },
  duplicateAlertBannerDesc: {
    fontSize: 11,
    fontWeight: "600",
    color: "#b91c1c",
    marginTop: 2,
    lineHeight: 16,
  },
});
