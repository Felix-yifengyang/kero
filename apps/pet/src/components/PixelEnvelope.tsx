export const ENVELOPE_W = 30;
export const ENVELOPE_H = 22;

interface PixelEnvelopeProps {
  left: number;
  bottom: number;
  count: number;
  floating?: boolean;
  onOpen: () => void;
}

/** 浮在宠物头顶等待拆开的像素信封（带火漆印与未读封数角标）。 */
export function PixelEnvelope({ left, bottom, count, floating = true, onOpen }: PixelEnvelopeProps) {
  const label = count > 1 ? `拆信（${count} 封未读）` : '拆信';
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onOpen}
      title={label}
      aria-label={label}
      className={`absolute z-30 cursor-pointer border-0 bg-transparent p-0 transition-all duration-150 hover:scale-110 active:scale-95 ${floating ? 'pixel-float' : ''}`}
      style={{ left, bottom, width: ENVELOPE_W, height: ENVELOPE_H }}
    >
      <svg viewBox="0 0 15 11" width={ENVELOPE_W} height={ENVELOPE_H} shapeRendering="crispEdges">
        <rect width="15" height="11" fill="#1f3a2e" />
        <rect x="1" y="1" width="13" height="8" fill="#fffef5" />
        <rect x="1" y="9" width="13" height="1" fill="#e6dcc0" />
        <path d="M2 1h11v1h-1v1h-1v1h-1v1H9v1H6V5H5V4H4V3H3V2H2z" fill="#f4ebd0" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <g key={i} fill="#1f3a2e">
            <rect x={1 + i} y={1 + i} width={1} height={1} />
            <rect x={13 - i} y={1 + i} width={1} height={1} />
          </g>
        ))}
        <path d="M7 4h1v1h1v1H8v1H7V6H6V5h1z" fill="#e06c75" />
      </svg>
      {count > 1 && (
        <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-sm border border-[#1f3a2e] bg-[#e06c75] px-0.5 text-[10px] font-bold leading-none text-white">
          {count > 9 ? '9+' : count}
        </span>
      )}
    </button>
  );
}
