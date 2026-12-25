import { useEffect, useMemo, useState } from 'react';

export type PetAction = 'idle' | 'walk' | 'sit' | 'talk' | 'think' | 'grab' | 'fall';
export type PetFacing = 'left' | 'right';

export interface PetSpriteProps {
  action: PetAction;
  facing: PetFacing;
  offline?: boolean;
  hasApproval?: boolean;
  size?: number;
  onApprovalClick?: () => void;
}

const PALETTE: Record<string, string> = {
  o: '#1f3a2e', // outline
  g: '#5ecb75', // green body
  h: '#98ea9c', // highlight
  d: '#399e56', // shadow green
  b: '#e9f7d6', // belly
  w: '#ffffff', // eye white
  k: '#1b2420', // pupil / mouth line
  p: '#f48fb1', // blush
  m: '#e06c75', // open mouth
};

const IDLE_FRAME = [
  '..ooo....ooo....',
  '.owwwo..owwwo...',
  '.owkwo..owkwo...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggkggkggpo...',
  'oggdbbbbbbdgo...',
  'odgbbbbbbbbdo...',
  '.odbbbbbbbdo....',
  '.oggdbbbbdggo...',
  '.ogdo.oo.odgo...',
  '.ooo......ooo...',
];

const IDLE_BLINK = [
  '..ooo....ooo....',
  '.ogggo..ogggo...',
  '.okkko..okkko...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggkggkggpo...',
  'oggdbbbbbbdgo...',
  'odgbbbbbbbbdo...',
  '.odbbbbbbbdo....',
  '.oggdbbbbdggo...',
  '.ogdo.oo.odgo...',
  '.ooo......ooo...',
];

const SIT_FRAME = [
  '................',
  '..ooo....ooo....',
  '.owwwo..owwwo...',
  '.owkwo..owkwo...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggkggkggpo...',
  'oggdbbbbbbdgo...',
  'odgbbbbbbbbdo...',
  'odgbbbbbbbbdo...',
  '.ooddbbbbddoo...',
  '..oooooooooo....',
];

const SIT_BLINK = [
  '................',
  '..ooo....ooo....',
  '.ogggo..ogggo...',
  '.okkko..okkko...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggkggkggpo...',
  'oggdbbbbbbdgo...',
  'odgbbbbbbbbdo...',
  'odgbbbbbbbbdo...',
  '.ooddbbbbddoo...',
  '..oooooooooo....',
];

const WALK_FRAMES = [
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggkggkggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.odbbbbbbbdo....',
    'oggd.oooo.dgo...',
    'ooo........ooo..',
    '................',
  ],
  [
    '................',
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggkggkggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.odbbbbbbbdo....',
    '.oggdo..odggo...',
    '.ooo......ooo...',
  ],
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggkggkggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.odbbbbbbbdo....',
    '.ogd.oooo.dgdo..',
    '..ooo......ooo..',
    '................',
  ],
  [
    '................',
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggkggkggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.odbbbbbbbdo....',
    '..oggd..dggo....',
    '..ooo....ooo....',
  ],
];

const TALK_OPEN = [
  '..ooo....ooo....',
  '.owwwo..owwwo...',
  '.owkwo..owkwo...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggmmmgggpo...',
  'oggdbmkmbbdgo...',
  'odgbbbbbbbbdo...',
  '.odbbbbbbbdo....',
  '.oggdbbbbdggo...',
  '.ogdo.oo.odgo...',
  '.ooo......ooo...',
];

const THINK_FRAME = [
  '..ooo....ooo....',
  '.owkwo..owkwo...',
  '.owwwo..owwwo...',
  '.ohggooohggo....',
  'oghhgggggggho...',
  'ogpggkggkggpo...',
  'oggdbbbbbbdgo...',
  'odgbbbbbbbbdo...',
  '.odbbbbbbbdo....',
  '.oggdbbbbdggo...',
  '.ogdo.oo.odgo...',
  '.ooo......ooo...',
];

const GRAB_FRAMES = [
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owowo..owowo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggmmmgggpo...',
    '.oggdbbbbdggo...',
    '.odgbbbbbbgdo...',
    '.odgbbbbbbgdo...',
    '..ogdo..odgo....',
    '..ogo....ogo....',
    '..oo......oo....',
  ],
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owowo..owowo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggmmmgggpo...',
    '.oggdbbbbdggo...',
    '.odgbbbbbbgdo...',
    '.odgbbbbbbgdo...',
    '.ogo.o..o.ogo...',
    '.oo........oo...',
    '................',
  ],
];

const FALL_FRAMES = [
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggkggkggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.oggdbbbbdggo...',
    'ogo..oooo..ogo..',
    'oo..........oo..',
    '................',
  ],
  [
    '..ooo....ooo....',
    '.owwwo..owwwo...',
    '.owkwo..owkwo...',
    '.ohggooohggo....',
    'oghhgggggggho...',
    'ogpggmggmggpo...',
    'oggdbbbbbbdgo...',
    'odgbbbbbbbbdo...',
    '.oggdbbbbdggo...',
    'ogdo.oooo.odgo..',
    'ooo........ooo..',
    '................',
  ],
];

function renderRuns(rows: readonly string[]) {
  const rects: { x: number; y: number; w: number; fill: string }[] = [];
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y]!;
    let x = 0;
    while (x < row.length) {
      const ch = row[x]!;
      const fill = PALETTE[ch];
      if (!fill) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < row.length && row[end] === ch) end++;
      rects.push({ x, y: y + 3, w: end - x, fill });
      x = end;
    }
  }
  return rects;
}

/** 可替换像素精灵渲染组件（当前为内置 16×16 小青蛙 Kero）。 */
export function PixelPet({
  action,
  facing,
  offline = false,
  hasApproval = false,
  size = 76,
  onApprovalClick,
}: PetSpriteProps) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ms =
      action === 'grab'
        ? 140
        : action === 'fall'
          ? 150
          : action === 'walk'
            ? 160
            : action === 'talk'
              ? 180
              : action === 'think'
                ? 320
                : 280;
    const id = window.setInterval(() => setTick((t) => (t + 1) % 24), ms);
    return () => window.clearInterval(id);
  }, [action]);

  const frameRows = useMemo(() => {
    if (action === 'grab') return GRAB_FRAMES[tick % GRAB_FRAMES.length]!;
    if (action === 'fall') return FALL_FRAMES[tick % FALL_FRAMES.length]!;
    if (action === 'walk') return WALK_FRAMES[tick % WALK_FRAMES.length]!;
    if (action === 'talk') return tick % 2 === 0 ? TALK_OPEN : IDLE_FRAME;
    if (action === 'think') return THINK_FRAME;
    if (action === 'sit') return tick % 16 === 0 ? SIT_BLINK : SIT_FRAME;
    return tick % 13 === 0 ? IDLE_BLINK : IDLE_FRAME;
  }, [action, tick]);

  const rects = useMemo(() => renderRuns(frameRows), [frameRows]);
  const bobY = (action === 'talk' && tick % 2 === 0) || (action === 'idle' && tick % 8 < 4) ? -1 : 0;
  const airborne = action === 'grab' || action === 'fall';

  return (
    <div
      className={`relative flex items-end justify-center select-none ${
        offline ? 'opacity-55 grayscale' : ''
      }`}
      style={{ width: size, height: size }}
    >
      {hasApproval && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onApprovalClick?.();
          }}
          title="待审批"
          className="absolute -top-1 right-1 z-10 flex h-5 w-5 animate-bounce items-center justify-center rounded-sm border-2 border-[#1f3a2e] bg-amber-300 text-[11px] font-black leading-none text-[#1f3a2e] shadow-sm"
        >
          !
        </button>
      )}

      {action === 'think' && (
        <div className="pointer-events-none absolute top-0 left-1/2 flex -translate-x-1/2 gap-1">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className={`h-1.5 w-1.5 border border-[#1f3a2e] bg-white transition-opacity ${
                tick % 4 > i ? 'opacity-100' : 'opacity-25'
              }`}
            />
          ))}
        </div>
      )}

      <svg
        viewBox="-1 0 16 16"
        width={size}
        height={size}
        shapeRendering="crispEdges"
        style={{
          transform: `${facing === 'left' ? 'scaleX(-1) ' : ''}translateY(${bobY}px)`,
        }}
      >
        {/* 脚下像素阴影（空中隐藏） */}
        {!airborne && <rect x="1" y="14" width="11" height="1" fill="#1f3a2e" opacity="0.22" />}
        {rects.map((r, i) => (
          <rect key={i} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />
        ))}
      </svg>
    </div>
  );
}
