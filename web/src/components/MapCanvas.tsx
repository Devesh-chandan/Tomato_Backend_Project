import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  LngLatBounds,
  type GeoJSONSource,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Plus,
  Minus,
  LocateFixed,
  Maximize2,
  Navigation,
  Eye,
  EyeOff,
  Compass,
} from 'lucide-react';
import type { OverviewOrder, OverviewRider } from '../types.ts';

interface MapCanvasProps {
  riders: OverviewRider[];
  orders: OverviewOrder[];
  selectedOrder: OverviewOrder | null;
  selectedRiderId: string | null;
  liveRiderPos: { lat: number; lng: number } | null;
  etaSeconds?: number | null;
  onSelectOrder: (orderId: string | null) => void;
  onSelectRider: (riderId: string | null) => void;
}

interface LatLng {
  lat: number;
  lng: number;
}

interface OsrmRoute {
  coordinates: Array<[number, number]>;
  distanceMeters: number;
  durationSeconds: number;
}

const DEFAULT_CENTER: [number, number] = [77.5946, 12.9716];
const DEFAULT_ZOOM = 14.5;

const MAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    'osm-tiles': {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '&copy; OpenStreetMap contributors',
    },
  },
  layers: [
    {
      id: 'osm-tiles-layer',
      type: 'raster',
      source: 'osm-tiles',
      minzoom: 0,
      maxzoom: 19,
      paint: {
        'raster-saturation': -0.35,
        'raster-contrast': -0.05,
        'raster-brightness-min': 0.04,
      },
    },
  ],
};

const routeCache = new Map<string, OsrmRoute>();

function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function bearingDegrees(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

async function fetchOsrmRoute(
  from: LatLng,
  to: LatLng,
  signal: AbortSignal
): Promise<OsrmRoute> {
  const key = `${from.lat.toFixed(4)},${from.lng.toFixed(4)}->${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
  const cached = routeCache.get(key);
  if (cached) return cached;

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const data = (await res.json()) as {
      routes?: Array<{
        geometry?: { coordinates?: Array<[number, number]> };
        distance?: number;
        duration?: number;
      }>;
    };
    const first = data.routes?.[0];
    const coords = first?.geometry?.coordinates;
    if (coords && coords.length >= 2) {
      const route: OsrmRoute = {
        coordinates: coords,
        distanceMeters: first.distance ?? haversineKm(from, to) * 1000,
        durationSeconds: first.duration ?? (haversineKm(from, to) / 22) * 3600,
      };
      routeCache.set(key, route);
      return route;
    }
  } catch {
    // Fall back to direct line if offline or aborted
  }

  const distKm = haversineKm(from, to);
  return {
    coordinates: [
      [from.lng, from.lat],
      [to.lng, to.lat],
    ],
    distanceMeters: distKm * 1000,
    durationSeconds: (distKm / 20) * 3600,
  };
}

interface GeoJsonLineCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: Record<string, never>;
    geometry: {
      type: 'LineString';
      coordinates: Array<[number, number]>;
    };
  }>;
}

function makeEmptyFeatureCollection(): GeoJsonLineCollection {
  return { type: 'FeatureCollection', features: [] };
}

function makeLineFeatureCollection(
  coordinates: Array<[number, number]>
): GeoJsonLineCollection {
  if (coordinates.length < 2) return makeEmptyFeatureCollection();
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates },
      },
    ],
  };
}

interface AnimatedRiderMarker {
  marker: Marker;
  el: HTMLDivElement;
  pos: LatLng;
  heading: number;
  animFrame?: number;
}

export function MapCanvas({
  riders,
  orders,
  selectedOrder,
  selectedRiderId,
  liveRiderPos,
  etaSeconds,
  onSelectOrder,
  onSelectRider,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const riderMarkersRef = useRef<Map<string, AnimatedRiderMarker>>(new Map());
  const [mapReady, setMapReady] = useState(false);
  const [showOffline, setShowOffline] = useState(true);
  const [is3D, setIs3D] = useState(false);
  const [activeOsrm, setActiveOsrm] = useState<OsrmRoute | null>(null);
  const [upcomingOsrm, setUpcomingOsrm] = useState<OsrmRoute | null>(null);

  const onSelectOrderRef = useRef(onSelectOrder);
  const onSelectRiderRef = useRef(onSelectRider);
  onSelectOrderRef.current = onSelectOrder;
  onSelectRiderRef.current = onSelectRider;

  // Initialize MapLibre GL JS
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: MAP_STYLE,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      pitch: 0,
      attributionControl: { compact: true },
    });

    const setupRouteLayers = () => {
      if (map.getSource('route-upcoming')) {
        setMapReady(true);
        return;
      }

      map.addSource('route-upcoming', {
        type: 'geojson',
        data: makeEmptyFeatureCollection(),
      });
      map.addLayer({
        id: 'route-upcoming-casing',
        type: 'line',
        source: 'route-upcoming',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 8 },
      });
      map.addLayer({
        id: 'route-upcoming-line',
        type: 'line',
        source: 'route-upcoming',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#2563EB',
          'line-width': 4,
          'line-dasharray': [2, 1.5],
        },
      });

      map.addSource('route-active', {
        type: 'geojson',
        data: makeEmptyFeatureCollection(),
      });
      map.addLayer({
        id: 'route-active-casing',
        type: 'line',
        source: 'route-active',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 9 },
      });
      map.addLayer({
        id: 'route-active-line',
        type: 'line',
        source: 'route-active',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#18181B', 'line-width': 5 },
      });
      map.addLayer({
        id: 'route-active-accent',
        type: 'line',
        source: 'route-active',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#F04416',
          'line-width': 2.2,
          'line-dasharray': [1.5, 2.5],
        },
      });

      setMapReady(true);
    };

    map.on('style.load', setupRouteLayers);
    map.on('load', setupRouteLayers);
    map.on('click', () => {
      onSelectOrderRef.current(null);
      onSelectRiderRef.current(null);
    });
    if (map.isStyleLoaded()) {
      setupRouteLayers();
    }

    mapRef.current = map;

    return () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      riderMarkersRef.current.forEach((entry) => {
        if (entry.animFrame !== undefined) {
          cancelAnimationFrame(entry.animFrame);
        }
        entry.marker.remove();
      });
      riderMarkersRef.current.clear();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Resolve the active order for the selected rider (or fallback to selectedOrder)
  const effectiveOrder = useMemo(() => {
    if (selectedRiderId) {
      const riderOrder =
        orders.find(
          (o) =>
            o.rider_id === selectedRiderId &&
            o.status !== 'DELIVERED' &&
            o.status !== 'CANCELLED'
        ) ?? orders.find((o) => o.rider_id === selectedRiderId);
      if (riderOrder) return riderOrder;
    }
    return selectedOrder;
  }, [selectedRiderId, selectedOrder, orders]);

  const activeOrderRiderPos = useMemo<LatLng | null>(() => {
    if (selectedRiderId) {
      const clicked = riders.find((x) => x.id === selectedRiderId);
      if (clicked && clicked.lat !== null && clicked.lng !== null) {
        if (
          effectiveOrder?.rider_id === selectedRiderId &&
          liveRiderPos &&
          effectiveOrder.id === selectedOrder?.id
        ) {
          return liveRiderPos;
        }
        return { lat: clicked.lat, lng: clicked.lng };
      }
    }
    if (!effectiveOrder || !effectiveOrder.rider_id) return null;
    if (liveRiderPos && effectiveOrder.id === selectedOrder?.id) {
      return liveRiderPos;
    }
    const r = riders.find((x) => x.id === effectiveOrder.rider_id);
    return r && r.lat !== null && r.lng !== null
      ? { lat: r.lat, lng: r.lng }
      : null;
  }, [selectedRiderId, effectiveOrder, selectedOrder, liveRiderPos, riders]);

  const restPos = useMemo<LatLng | null>(
    () =>
      effectiveOrder
        ? { lat: effectiveOrder.rest_lat, lng: effectiveOrder.rest_lng }
        : null,
    [effectiveOrder]
  );

  const dropPos = useMemo<LatLng | null>(
    () =>
      effectiveOrder &&
      effectiveOrder.drop_lat !== null &&
      effectiveOrder.drop_lng !== null
        ? { lat: effectiveOrder.drop_lat, lng: effectiveOrder.drop_lng }
        : null,
    [effectiveOrder]
  );

  const targetForRider =
    effectiveOrder?.status === 'PICKED_UP' ? dropPos : restPos;

  // Fetch road-snapped OSRM routes when endpoints change (with instant direct-line fallback)
  useEffect(() => {
    const controller = new AbortController();

    if (activeOrderRiderPos && targetForRider) {
      const distKm = haversineKm(activeOrderRiderPos, targetForRider);
      setActiveOsrm({
        coordinates: [
          [activeOrderRiderPos.lng, activeOrderRiderPos.lat],
          [targetForRider.lng, targetForRider.lat],
        ],
        distanceMeters: distKm * 1000,
        durationSeconds: (distKm / 20) * 3600,
      });
      void fetchOsrmRoute(activeOrderRiderPos, targetForRider, controller.signal).then(
        (route) => {
          if (!controller.signal.aborted) setActiveOsrm(route);
        }
      );
    } else {
      setActiveOsrm(null);
    }

    if (restPos && dropPos) {
      const distKm = haversineKm(restPos, dropPos);
      setUpcomingOsrm({
        coordinates: [
          [restPos.lng, restPos.lat],
          [dropPos.lng, dropPos.lat],
        ],
        distanceMeters: distKm * 1000,
        durationSeconds: (distKm / 20) * 3600,
      });
      void fetchOsrmRoute(restPos, dropPos, controller.signal).then((route) => {
        if (!controller.signal.aborted) setUpcomingOsrm(route);
      });
    } else {
      setUpcomingOsrm(null);
    }

    return () => controller.abort();
  }, [
    activeOrderRiderPos?.lat,
    activeOrderRiderPos?.lng,
    targetForRider?.lat,
    targetForRider?.lng,
    restPos?.lat,
    restPos?.lng,
    dropPos?.lat,
    dropPos?.lng,
    effectiveOrder?.status,
  ]);

  // Update GeoJSON route layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const activeSrc = map.getSource('route-active') as
      | GeoJSONSource
      | undefined;
    const upcomingSrc = map.getSource('route-upcoming') as
      | GeoJSONSource
      | undefined;

    activeSrc?.setData(
      activeOsrm
        ? makeLineFeatureCollection(activeOsrm.coordinates)
        : makeEmptyFeatureCollection()
    );
    upcomingSrc?.setData(
      upcomingOsrm
        ? makeLineFeatureCollection(upcomingOsrm.coordinates)
        : makeEmptyFeatureCollection()
    );
  }, [mapReady, activeOsrm, upcomingOsrm]);

  // Sync Static Markers (Pickup, Dropoff, Other Orders)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    const created: Marker[] = [];

    // 1. Non-selected active order dropoff pins
    for (const o of orders) {
      if (
        o.id === effectiveOrder?.id ||
        o.status === 'DELIVERED' ||
        o.status === 'CANCELLED' ||
        o.drop_lat === null ||
        o.drop_lng === null
      ) {
        continue;
      }
      const el = document.createElement('div');
      el.className = 'ml-marker-wrap';
      el.title = `Order #${o.id.slice(0, 6)} · ${o.status}`;
      el.innerHTML = '<div class="ml-pin-order-dot"></div>';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectOrderRef.current(o.id);
      });
      created.push(
        new Marker({ element: el })
          .setLngLat([o.drop_lng, o.drop_lat])
          .addTo(map)
      );
    }

    // 2. Selected Pickup Pin + Callout
    if (restPos) {
      const el = document.createElement('div');
      el.className = 'ml-marker-wrap';
      el.innerHTML = `
        <div class="ml-pin-pickup"></div>
        <div class="ml-callout-pill">Pickup Spot</div>
      `;
      created.push(
        new Marker({ element: el })
          .setLngLat([restPos.lng, restPos.lat])
          .addTo(map)
      );
    }

    // 3. Selected Dropoff Pin + Callout
    if (effectiveOrder && dropPos) {
      const el = document.createElement('div');
      el.className = 'ml-marker-wrap';
      el.innerHTML = `
        <div class="ml-pin-drop"></div>
        <div class="ml-callout-pill">Drop · #${effectiveOrder.id.slice(0, 6)}</div>
      `;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectOrderRef.current(effectiveOrder.id);
      });
      created.push(
        new Marker({ element: el })
          .setLngLat([dropPos.lng, dropPos.lat])
          .addTo(map)
      );
    }

    markersRef.current = created;
  }, [orders, effectiveOrder, restPos, dropPos]);

  // Sync Persistent Rider Markers with 60fps requestAnimationFrame interpolation
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const activeIds = new Set<string>();

    for (const r of riders) {
      if (r.lat === null || r.lng === null) continue;
      const isSel =
        selectedRiderId === r.id || effectiveOrder?.rider_id === r.id;
      if (!showOffline && !r.online && !isSel) continue;

      activeIds.add(r.id);

      const useLive =
        effectiveOrder?.rider_id === r.id &&
        effectiveOrder.id === selectedOrder?.id &&
        liveRiderPos !== null;
      const targetPos: LatLng = {
        lat: useLive ? liveRiderPos!.lat : r.lat,
        lng: useLive ? liveRiderPos!.lng : r.lng,
      };

      const existing = riderMarkersRef.current.get(r.id);
      let heading = existing?.heading ?? 0;
      if (
        existing &&
        (Math.abs(targetPos.lat - existing.pos.lat) > 1e-5 ||
          Math.abs(targetPos.lng - existing.pos.lng) > 1e-5)
      ) {
        heading = bearingDegrees(existing.pos, targetPos);
      }

      let html = '';
      let title = '';
      let zIndex = '1';

      if (isSel) {
        const angle = targetForRider
          ? bearingDegrees(targetPos, targetForRider)
          : heading;
        const distKm =
          activeOsrm && effectiveOrder?.rider_id === r.id
            ? activeOsrm.distanceMeters / 1000
            : targetForRider && effectiveOrder?.rider_id === r.id
              ? haversineKm(targetPos, targetForRider)
              : null;
        const etaMins =
          etaSeconds !== null && etaSeconds !== undefined
            ? Math.max(1, Math.round(etaSeconds / 60))
            : activeOsrm && effectiveOrder?.rider_id === r.id
              ? Math.max(1, Math.round(activeOsrm.durationSeconds / 60))
              : null;

        const calloutText =
          effectiveOrder?.rider_id === r.id
            ? [
                etaMins !== null ? `${etaMins} min` : null,
                distKm !== null ? `${distKm.toFixed(1)} km` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'En route'
            : `Rider #${r.id.slice(0, 6)} · Free`;

        title = `Rider #${r.id.slice(0, 6)} · Selected`;
        zIndex = '20';
        html = `
          <div class="ml-rider-halo"></div>
          <div class="ml-rider-puck ml-rider-puck--selected" style="transform:rotate(${angle}deg)">
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none">
              <path d="M6 1L10.5 10.5L6 8L1.5 10.5L6 1Z" fill="#FFFFFF"/>
            </svg>
          </div>
          <div class="ml-callout-pill ml-callout-pill--below">${calloutText}</div>
        `;
      } else if (!r.online) {
        title = `Rider #${r.id.slice(0, 6)} · Offline`;
        zIndex = '1';
        html = '<div class="ml-rider-offline"></div>';
      } else {
        const bg = r.load > 0 ? '#18181B' : '#10B981';
        title = `Rider #${r.id.slice(0, 6)} · ${
          r.load > 0 ? `Active (${r.load})` : 'Free'
        }`;
        zIndex = '5';
        html = `
          <div class="ml-rider-puck" style="background:${bg};transform:rotate(${heading}deg)">
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
              <path d="M6 1L10.5 10.5L6 8L1.5 10.5L6 1Z" fill="#FFFFFF"/>
            </svg>
          </div>
        `;
      }

      if (!existing) {
        const el = document.createElement('div');
        el.className = 'ml-marker-wrap';
        el.title = title;
        el.style.zIndex = zIndex;
        el.innerHTML = html;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          onSelectRiderRef.current(r.id);
        });
        const marker = new Marker({ element: el })
          .setLngLat([targetPos.lng, targetPos.lat])
          .addTo(map);
        riderMarkersRef.current.set(r.id, {
          marker,
          el,
          pos: targetPos,
          heading,
        });
      } else {
        existing.heading = heading;
        existing.el.title = title;
        existing.el.style.zIndex = zIndex;
        if (existing.el.innerHTML !== html) {
          existing.el.innerHTML = html;
        }

        const startLat = existing.pos.lat;
        const startLng = existing.pos.lng;
        if (
          Math.abs(targetPos.lat - startLat) > 1e-6 ||
          Math.abs(targetPos.lng - startLng) > 1e-6
        ) {
          if (existing.animFrame !== undefined) {
            cancelAnimationFrame(existing.animFrame);
          }
          const startTime = performance.now();
          const durationMs = 1800;

          const step = (now: number) => {
            const t = Math.min(1, (now - startTime) / durationMs);
            const curLat = startLat + (targetPos.lat - startLat) * t;
            const curLng = startLng + (targetPos.lng - startLng) * t;
            existing.pos = { lat: curLat, lng: curLng };
            existing.marker.setLngLat([curLng, curLat]);
            if (t < 1) {
              existing.animFrame = requestAnimationFrame(step);
            } else {
              existing.animFrame = undefined;
            }
          };

          existing.animFrame = requestAnimationFrame(step);
        }
      }
    }

    // Remove riders no longer present or hidden
    for (const [id, entry] of riderMarkersRef.current.entries()) {
      if (!activeIds.has(id)) {
        if (entry.animFrame !== undefined) {
          cancelAnimationFrame(entry.animFrame);
        }
        entry.marker.remove();
        riderMarkersRef.current.delete(id);
      }
    }
  }, [
    riders,
    effectiveOrder,
    selectedOrder,
    selectedRiderId,
    liveRiderPos,
    showOffline,
    restPos,
    dropPos,
    targetForRider,
    activeOsrm,
    etaSeconds,
  ]);

  const recenter = useCallback(() => {
    mapRef.current?.flyTo({
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      pitch: is3D ? 45 : 0,
      duration: 500,
    });
  }, [is3D]);

  const fitToRoute = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const pts = [restPos, dropPos, activeOrderRiderPos].filter(
      (p): p is LatLng => p !== null
    );
    if (pts.length === 0) {
      recenter();
      return;
    }
    if (pts.length === 1) {
      map.flyTo({ center: [pts[0]!.lng, pts[0]!.lat], zoom: 15.5, duration: 500 });
      return;
    }
    const bounds = new LngLatBounds();
    pts.forEach((p) => bounds.extend([p.lng, p.lat]));
    map.fitBounds(bounds, {
      padding: { top: 90, bottom: 90, left: 340, right: 340 },
      maxZoom: 16,
      duration: 600,
    });
  }, [restPos, dropPos, activeOrderRiderPos, recenter]);

  const toggle3D = useCallback(() => {
    setIs3D((prev) => {
      const next = !prev;
      mapRef.current?.easeTo({ pitch: next ? 48 : 0, duration: 400 });
      return next;
    });
  }, []);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: 'var(--map-land)',
        overflow: 'hidden',
      }}
    >
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
        aria-label="Live dispatch city map"
      />

      {/* Bottom Controls: Left Status Pill + Right Uber-style Vertical FAB Stack */}
      <div className="map-controls">
        <div
          className="toolbar-pill"
          style={{
            padding: '5px 14px',
            gap: 12,
            minHeight: 38,
            fontSize: 12,
            color: 'var(--text-secondary)',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 600,
              color: 'var(--text)',
            }}
          >
            <Navigation size={13} color="var(--primary)" />
            Live Street Map · OSRM
          </span>
          <span style={{ width: 1, height: 14, background: 'var(--border)' }} />
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: '#10B981',
              }}
            />
            Free
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: 'var(--primary)',
              }}
            />
            Active
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: 'var(--idle)',
              }}
            />
            Offline
          </span>
        </div>

        <div className="map-fab-stack" aria-label="Map controls">
          <button
            type="button"
            className="map-fab-btn"
            data-active={!showOffline}
            title={showOffline ? 'Hide offline riders' : 'Show offline riders'}
            aria-label="Toggle offline riders"
            onClick={() => setShowOffline((v) => !v)}
          >
            {showOffline ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button
            type="button"
            className="map-fab-btn"
            data-active={is3D}
            title={is3D ? '2D top-down view' : '3D tilt view'}
            aria-label="Toggle 3D tilt"
            onClick={toggle3D}
          >
            <Compass size={16} />
          </button>
          <button
            type="button"
            className="map-fab-btn"
            title="Fit active route"
            aria-label="Fit active route"
            onClick={fitToRoute}
          >
            <Maximize2 size={15} />
          </button>
          <div
            style={{
              height: 1,
              background: 'var(--border)',
              margin: '2px 4px',
            }}
          />
          <button
            type="button"
            className="map-fab-btn"
            title="Zoom in"
            aria-label="Zoom in"
            onClick={() => mapRef.current?.zoomIn({ duration: 250 })}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className="map-fab-btn"
            title="Zoom out"
            aria-label="Zoom out"
            onClick={() => mapRef.current?.zoomOut({ duration: 250 })}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className="map-fab-btn"
            title="Recenter map"
            aria-label="Recenter map"
            onClick={recenter}
          >
            <LocateFixed size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
