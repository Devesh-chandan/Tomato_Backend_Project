import { useRef, useState } from 'react';
import { Plus, Minus, LocateFixed } from 'lucide-react';
import type { OverviewOrder, OverviewRider } from '../types.ts';

interface MapCanvasProps {
  riders: OverviewRider[];
  orders: OverviewOrder[];
  selectedOrder: OverviewOrder | null;
  selectedRiderId: string | null;
  liveRiderPos: { lat: number; lng: number } | null;
  onSelectOrder: (orderId: string) => void;
  onSelectRider: (riderId: string) => void;
}

const CENTER_LAT = 12.9716;
const CENTER_LNG = 77.5946;

function project(lat: number, lng: number): { x: number; y: number } {
  // ~111km/deg scale mapped into SVG viewBox centered at (500, 360)
  const scale = 22000;
  return {
    x: 500 + (lng - CENTER_LNG) * scale,
    y: 360 - (lat - CENTER_LAT) * scale,
  };
}

export function MapCanvas({
  riders,
  orders,
  selectedOrder,
  selectedRiderId,
  liveRiderPos,
  onSelectOrder,
  onSelectRider,
}: MapCanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as HTMLElement).closest('[data-marker]')) return;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX) / zoom,
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY) / zoom,
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const recenter = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const activeOrderRiderPos =
    selectedOrder && selectedOrder.rider_id
      ? liveRiderPos ??
        (() => {
          const r = riders.find((x) => x.id === selectedOrder.rider_id);
          return r && r.lat !== null && r.lng !== null
            ? { lat: r.lat, lng: r.lng }
            : null;
        })()
      : null;

  const restPt = selectedOrder
    ? project(selectedOrder.rest_lat, selectedOrder.rest_lng)
    : null;
  const dropPt =
    selectedOrder &&
    selectedOrder.drop_lat !== null &&
    selectedOrder.drop_lng !== null
      ? project(selectedOrder.drop_lat, selectedOrder.drop_lng)
      : null;
  const riderPt = activeOrderRiderPos
    ? project(activeOrderRiderPos.lat, activeOrderRiderPos.lng)
    : null;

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
      <svg
        viewBox="0 0 1000 720"
        preserveAspectRatio="xMidYMid slice"
        style={{
          width: '100%',
          height: '100%',
          cursor: dragRef.current ? 'grabbing' : 'grab',
          userSelect: 'none',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        role="img"
        aria-label="Live dispatch city map"
      >
        <g
          transform={`translate(500,360) scale(${zoom}) translate(${-500 + pan.x},${-360 + pan.y})`}
        >
          {/* Base city land */}
          <rect x="-1000" y="-1000" width="3000" height="2720" fill="#E9E6DF" />

          {/* Parks */}
          <rect x="340" y="150" width="130" height="105" rx="14" fill="#D8E5D1" />
          <rect x="575" y="420" width="145" height="110" rx="16" fill="#D8E5D1" />
          <circle cx="240" cy="480" r="55" fill="#D8E5D1" />

          {/* River / Water */}
          <path
            d="M -200 620 Q 180 560, 460 610 T 1180 550"
            fill="none"
            stroke="#C4DDE7"
            strokeWidth="36"
            strokeLinecap="round"
          />

          {/* City Building Blocks */}
          {[
            [180, 120, 90, 70],
            [290, 120, 40, 70],
            [490, 140, 110, 85],
            [620, 140, 95, 85],
            [200, 280, 110, 90],
            [340, 280, 130, 90],
            [500, 275, 95, 95],
            [620, 275, 115, 95],
            [340, 410, 110, 90],
            [475, 410, 80, 90],
          ].map(([x, y, w, h], idx) => (
            <rect
              key={idx}
              x={x}
              y={y}
              width={w}
              height={h}
              rx="6"
              fill="#DEDAD2"
            />
          ))}

          {/* Road Grid (outer casing + white road) */}
          <g stroke="#D0CDC5" strokeWidth="13" strokeLinecap="round" fill="none">
            <path d="M -100 265 L 1100 265" />
            <path d="M -100 390 L 1100 390" />
            <path d="M -100 520 L 1100 520" />
            <path d="M 325 -100 L 325 820" />
            <path d="M 485 -100 L 485 820" />
            <path d="M 605 -100 L 605 820" />
            <path d="M 120 80 L 820 560" />
          </g>
          <g stroke="#FFFFFF" strokeWidth="10" strokeLinecap="round" fill="none">
            <path d="M -100 265 L 1100 265" />
            <path d="M -100 390 L 1100 390" />
            <path d="M -100 520 L 1100 520" />
            <path d="M 325 -100 L 325 820" />
            <path d="M 485 -100 L 485 820" />
            <path d="M 605 -100 L 605 820" />
            <path d="M 120 80 L 820 560" />
          </g>

          {/* Street labels */}
          <text x="510" y="254" fill="#72766F" fontSize="10" fontWeight="500">
            MG ROAD
          </text>
          <text x="510" y="379" fill="#72766F" fontSize="10" fontWeight="500">
            RESIDENCY RD
          </text>
          <text x="492" y="120" fill="#72766F" fontSize="10" fontWeight="500">
            BRIGADE RD
          </text>

          {/* Selected Order Route */}
          {restPt && dropPt && (
            <g>
              {riderPt && (
                <>
                  <line
                    x1={riderPt.x}
                    y1={riderPt.y}
                    x2={
                      selectedOrder?.status === 'PICKED_UP'
                        ? dropPt.x
                        : restPt.x
                    }
                    y2={
                      selectedOrder?.status === 'PICKED_UP'
                        ? dropPt.y
                        : restPt.y
                    }
                    stroke="#FFFFFF"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                  <line
                    x1={riderPt.x}
                    y1={riderPt.y}
                    x2={
                      selectedOrder?.status === 'PICKED_UP'
                        ? dropPt.x
                        : restPt.x
                    }
                    y2={
                      selectedOrder?.status === 'PICKED_UP'
                        ? dropPt.y
                        : restPt.y
                    }
                    stroke="#F04416"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                </>
              )}

              {selectedOrder?.status !== 'PICKED_UP' && (
                <>
                  <line
                    x1={restPt.x}
                    y1={restPt.y}
                    x2={dropPt.x}
                    y2={dropPt.y}
                    stroke="#FFFFFF"
                    strokeWidth="6"
                    strokeLinecap="round"
                  />
                  <line
                    x1={restPt.x}
                    y1={restPt.y}
                    x2={dropPt.x}
                    y2={dropPt.y}
                    stroke="#7A807C"
                    strokeWidth="3"
                    strokeDasharray="6 6"
                    strokeLinecap="round"
                  />
                </>
              )}
            </g>
          )}

          {/* Active Order Pins */}
          {orders
            .filter(
              (o) =>
                o.status !== 'DELIVERED' &&
                o.status !== 'CANCELLED' &&
                o.drop_lat !== null &&
                o.drop_lng !== null
            )
            .slice(0, 25)
            .map((o) => {
              const pt = project(o.drop_lat!, o.drop_lng!);
              const isSel = selectedOrder?.id === o.id;
              return (
                <g
                  key={o.id}
                  data-marker="true"
                  transform={`translate(${pt.x},${pt.y})`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectOrder(o.id)}
                >
                  <circle
                    r={isSel ? 11 : 7}
                    fill={isSel ? '#202321' : '#FFFFFF'}
                    stroke={isSel ? '#FFFFFF' : '#7A807C'}
                    strokeWidth="2.5"
                  />
                  {isSel && (
                    <text
                      y="3.5"
                      textAnchor="middle"
                      fill="#FFFFFF"
                      fontSize="9"
                      fontWeight="700"
                    >
                      2
                    </text>
                  )}
                </g>
              );
            })}

          {/* Selected Restaurant Stop 1 */}
          {restPt && (
            <g transform={`translate(${restPt.x},${restPt.y})`}>
              <circle
                r="11"
                fill="#FFFFFF"
                stroke="#F04416"
                strokeWidth="3"
              />
              <text
                y="3.5"
                textAnchor="middle"
                fill="#F04416"
                fontSize="10"
                fontWeight="700"
              >
                1
              </text>
            </g>
          )}

          {/* Rider Markers */}
          {riders.map((r) => {
            if (r.lat === null || r.lng === null) return null;
            const useLive =
              selectedOrder?.rider_id === r.id && liveRiderPos !== null;
            const pt = project(
              useLive ? liveRiderPos.lat : r.lat,
              useLive ? liveRiderPos.lng : r.lng
            );
            const isSelected =
              selectedRiderId === r.id || selectedOrder?.rider_id === r.id;

            const fill = isSelected
              ? '#F04416'
              : !r.online
                ? '#646A66'
                : r.load > 0
                  ? '#C83B0B'
                  : '#147D64';

            return (
              <g
                key={r.id}
                data-marker="true"
                transform={`translate(${pt.x},${pt.y})`}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectRider(r.id)}
              >
                {isSelected && (
                  <circle r="22" fill="rgb(240 68 22 / 18%)" />
                )}
                <circle
                  r={isSelected ? 14 : 9}
                  fill={fill}
                  stroke="#FFFFFF"
                  strokeWidth="2.5"
                />
                <circle r={isSelected ? 4 : 2.5} fill="#FFFFFF" />
              </g>
            );
          })}
        </g>
      </svg>

      {/* Bottom-left Map Controls & Legend */}
      <div className="map-controls">
        <div
          className="toolbar-pill"
          style={{ padding: '4px 6px', gap: 4, minHeight: 38 }}
        >
          <button
            type="button"
            className="icon-btn"
            style={{ border: 'none', width: 30, height: 30 }}
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ border: 'none', width: 30, height: 30 }}
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.25).toFixed(2)))}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ border: 'none', width: 30, height: 30 }}
            aria-label="Recenter map"
            onClick={recenter}
          >
            <LocateFixed size={15} />
          </button>
        </div>

        <div
          className="toolbar-pill"
          style={{
            padding: '4px 12px',
            gap: 12,
            minHeight: 38,
            fontSize: 12,
            color: 'var(--text-secondary)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: 'var(--success)',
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
            Selected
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
      </div>
    </div>
  );
}
