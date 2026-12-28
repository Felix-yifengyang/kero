import type { ReactNode } from 'react';

interface ActionBarProps {
  centerX: number;
  winW: number;
  bottom: number;
  flat?: boolean;
  walkEnabled: boolean;
  onTalk: () => void;
  onHistory: () => void;
  onToggleWalk: () => void;
}

const ORB_SIZE = 26;

interface OrbProps {
  left: number;
  bottom: number;
  label: string;
  onClick: () => void;
  children: ReactNode;
}

function PixelOrb({ left, bottom, label, onClick, children }: OrbProps) {
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      title={label}
      aria-label={label}
      className="group absolute z-20 cursor-pointer border-0 bg-transparent p-0 transition-transform duration-100 hover:-translate-y-0.5 active:translate-y-0"
      style={{ left, bottom, width: ORB_SIZE, height: ORB_SIZE }}
    >
      <svg viewBox="0 0 13 13" width={ORB_SIZE} height={ORB_SIZE} shapeRendering="crispEdges">
        {/* 像素圆外框 */}
        <path
          d="M4 0h5v1h2v1h1v2h1v5h-1v2h-1v1H9v1H4v-1H2v-1H1V9H0V4h1V2h1V1h2V0z"
          fill="#1f3a2e"
        />
        {/* 像素球填充（悬停变浅薄荷绿） */}
        <path
          d="M4 1h5v1h2v2h1v5h-1v2H9v1H4v-1H2V9H1V4h1V2h2V1z"
          className="fill-[#fffef5] transition-colors duration-100 group-hover:fill-[#c7f4cb]"
        />
        {/* 右下弱阴影 */}
        <path d="M9 10h2V9h1v1h-1v1H9v-1zm-5 1h5v1H4v-1z" fill="#1f3a2e" opacity="0.14" />
        {/* 左上高光 */}
        <rect x="3" y="2" width="2" height="1" fill="#ffffff" />
        <rect x="2" y="3" width="1" height="1" fill="#ffffff" />
        {/* 居中像素图标 */}
        <g fill="#1f3a2e">{children}</g>
      </svg>
    </button>
  );
}

/** 悬停时浮在宠物头顶呈弧形排列的 3 个独立像素球（写信 / 信箱 / 散步）。 */
export function ActionBar({
  centerX,
  winW,
  bottom,
  flat = false,
  walkEnabled,
  onTalk,
  onHistory,
  onToggleWalk,
}: ActionBarProps) {
  const clampLeft = (dx: number) =>
    Math.max(4, Math.min(winW - ORB_SIZE - 4, centerX + dx - ORB_SIZE / 2));

  return (
    <>
      <PixelOrb left={clampLeft(-29)} bottom={bottom} label="写信" onClick={onTalk}>
        <path d="M3 4h7v5H3V4zm1 1v3h5V5H4zm0 0h1v1H4V5zm4 0h1v1H8V5zM5 6h1v1H5V6zm2 0h1v1H7V6zM6 7h1v1H6V7z" />
      </PixelOrb>

      <PixelOrb left={clampLeft(0)} bottom={flat ? bottom : bottom + 8} label="信箱" onClick={onHistory}>
        <path d="M4 4h5v1H4V4zm0 2h5v1H4V6zm0 2h4v1H4V8z" />
      </PixelOrb>

      <PixelOrb
        left={clampLeft(29)}
        bottom={bottom}
        label={walkEnabled ? '暂停散步' : '继续散步'}
        onClick={onToggleWalk}
      >
        {walkEnabled ? (
          <path d="M4 4h2v5H4V4zm3 0h2v5H7V4z" />
        ) : (
          <path d="M5 4h1v1h1v1h1v1H7v1H6v1H5V4z" />
        )}
      </PixelOrb>
    </>
  );
}
