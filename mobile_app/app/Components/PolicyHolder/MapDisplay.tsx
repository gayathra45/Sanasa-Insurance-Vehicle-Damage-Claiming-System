import React, { useState, useRef, useEffect } from "react";
import { StyleSheet, View, Text, Platform, TouchableOpacity, Linking, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { WebView } from "react-native-webview";

interface MapDisplayProps {
  latitude: number;
  longitude: number;
  onLocationSelect: (lat: number, lon: number) => void;
}

const buildLeafletHtml = (lat: number, lon: number, initialStyle: "standard" | "satellite") => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    html, body, #map {
      height: 100%;
      width: 100%;
      margin: 0;
      padding: 0;
      background-color: #e2e8f0;
    }
    .leaflet-control-attribution {
      font-size: 9px !important;
      background: rgba(255,255,255,0.75) !important;
    }
    .custom-pin {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(255,255,255,0.95);
      border: 2.5px solid #dc2626;
      box-shadow: 0 3px 8px rgba(0,0,0,0.28);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .custom-pin-dot {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: #dc2626;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var currentLat = ${Number.isFinite(lat) ? lat : 6.9271};
    var currentLon = ${Number.isFinite(lon) ? lon : 79.8612};

    var map = L.map('map', {
      center: [currentLat, currentLon],
      zoom: 15,
      zoomControl: false,
      attributionControl: true
    });

    var standardLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    });

    var satelliteLayer = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19,
        attribution: '&copy; Esri'
      }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19
      })
    ]);

    var activeStyle = '${initialStyle}';
    if (activeStyle === 'satellite') {
      satelliteLayer.addTo(map);
    } else {
      standardLayer.addTo(map);
    }

    var pinIcon = L.divIcon({
      className: '',
      html: '<div class="custom-pin"><div class="custom-pin-dot"></div></div>',
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    });

    var marker = L.marker([currentLat, currentLon], {
      icon: pinIcon,
      draggable: true
    }).addTo(map);

    function notifyRN(lat, lng) {
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'LOCATION_SELECT',
          latitude: lat,
          longitude: lng
        }));
      }
    }

    map.on('click', function(e) {
      marker.setLatLng(e.latlng);
      notifyRN(e.latlng.lat, e.latlng.lng);
    });

    marker.on('dragend', function(e) {
      var pos = marker.getLatLng();
      notifyRN(pos.lat, pos.lng);
    });

    window.updateMapPosition = function(lat, lon) {
      if (typeof lat !== 'number' || typeof lon !== 'number') return;
      marker.setLatLng([lat, lon]);
      map.setView([lat, lon], Math.max(map.getZoom(), 15), { animate: true });
    };

    window.setMapStyle = function(style) {
      if (style === activeStyle) return;
      if (style === 'satellite') {
        map.removeLayer(standardLayer);
        satelliteLayer.addTo(map);
      } else {
        map.removeLayer(satelliteLayer);
        standardLayer.addTo(map);
      }
      activeStyle = style;
    };
  </script>
</body>
</html>
`;

export default function MapDisplay({ latitude, longitude, onLocationSelect }: MapDisplayProps) {
  const [mapStyle, setMapStyle] = useState<"standard" | "satellite">("standard");
  const [showStyles, setShowStyles] = useState(false);
  const [webLoading, setWebLoading] = useState(true);
  const webViewRef = useRef<any>(null);
  const initialHtmlRef = useRef<string>(buildLeafletHtml(latitude, longitude, "standard"));

  useEffect(() => {
    if (Platform.OS === "web") return;
    if (webViewRef.current && Number.isFinite(latitude) && Number.isFinite(longitude)) {
      webViewRef.current.injectJavaScript(
        `window.updateMapPosition && window.updateMapPosition(${latitude}, ${longitude}); true;`
      );
    }
  }, [latitude, longitude]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    if (webViewRef.current) {
      webViewRef.current.injectJavaScript(
        `window.setMapStyle && window.setMapStyle('${mapStyle}'); true;`
      );
    }
  }, [mapStyle]);

  if (Platform.OS === "web") {
    const mapUrl = `https://maps.google.com/maps?q=${latitude},${longitude}&t=&z=15&ie=UTF8&iwloc=&output=embed`;
    return (
      <View style={styles.container}>
        <iframe
          src={mapUrl}
          width="100%"
          height="100%"
          style={{ border: 0 }}
          title="Incident Map"
        />
      </View>
    );
  }

  const handleOpenMapApp = () => {
    const url = Platform.select({
      ios: `maps://app?saddr=&daddr=${latitude},${longitude}`,
      android: `google.navigation:q=${latitude},${longitude}`,
      default: `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`,
    });

    Linking.openURL(url).catch(() => {
      Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);
    });
  };

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        originWhitelist={["*"]}
        source={{ html: initialHtmlRef.current, baseUrl: "https://sanasa-insurance-vehicle-damage-cla.vercel.app" }}
        style={styles.webView}
        javaScriptEnabled
        domStorageEnabled
        scrollEnabled={false}
        nestedScrollEnabled
        onLoadEnd={() => setWebLoading(false)}
        onMessage={(event: any) => {
          try {
            const msg = JSON.parse(event.nativeEvent.data);
            if (msg.type === "LOCATION_SELECT" && typeof msg.latitude === "number" && typeof msg.longitude === "number") {
              onLocationSelect(msg.latitude, msg.longitude);
            }
          } catch {}
        }}
      />

      {webLoading && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="small" color="#0d2a3a" />
          <Text style={styles.loadingText}>Loading Sri Lanka map...</Text>
        </View>
      )}

      {/* Open in Maps quick pill */}
      <TouchableOpacity
        style={styles.openMapsBtn}
        onPress={handleOpenMapApp}
        activeOpacity={0.85}
      >
        <Ionicons name="navigate-outline" size={13} color="#ffffff" />
        <Text style={styles.layerBtnText}>Open Maps</Text>
      </TouchableOpacity>

      {/* Floating Map Design Selector Button */}
      <View style={styles.layerControlContainer}>
        <TouchableOpacity
          style={styles.layerBtn}
          onPress={() => setShowStyles(!showStyles)}
          activeOpacity={0.8}
        >
          <Ionicons name="layers-outline" size={14} color="#ffffff" />
          <Text style={styles.layerBtnText}>Map Design</Text>
        </TouchableOpacity>

        {showStyles && (
          <View style={styles.layerMenu}>
            <TouchableOpacity
              style={[styles.layerOption, mapStyle === "standard" && styles.layerOptionActive]}
              onPress={() => {
                setMapStyle("standard");
                setShowStyles(false);
              }}
            >
              <Text style={[styles.layerOptionText, mapStyle === "standard" && styles.layerOptionTextActive]}>
                Standard
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.layerOption, mapStyle === "satellite" && styles.layerOptionActive]}
              onPress={() => {
                setMapStyle("satellite");
                setShowStyles(false);
              }}
            >
              <Text style={[styles.layerOptionText, mapStyle === "satellite" && styles.layerOptionTextActive]}>
                Satellite
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 230,
    borderRadius: 20,
    overflow: "hidden",
    borderWidth: 1.5,
    borderColor: "#e2e8f0",
    backgroundColor: "#e2e8f0",
    marginVertical: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
    position: "relative",
  },
  webView: {
    flex: 1,
    backgroundColor: "#e2e8f0",
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(241, 245, 249, 0.85)",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  loadingText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#334155",
  },
  openMapsBtn: {
    position: "absolute",
    top: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(13, 42, 58, 0.85)",
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 99,
  },
  layerControlContainer: {
    position: "absolute",
    bottom: 12,
    right: 12,
    alignItems: "flex-end",
  },
  layerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(13, 42, 58, 0.85)",
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 99,
  },
  layerBtnText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
  },
  layerMenu: {
    position: "absolute",
    bottom: 34,
    right: 0,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 12,
    padding: 4,
    minWidth: 100,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
  },
  layerOption: {
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  layerOptionActive: {
    backgroundColor: "#f0f9ff",
  },
  layerOptionText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#475569",
  },
  layerOptionTextActive: {
    color: "#0284c7",
    fontWeight: "800",
  },
});
