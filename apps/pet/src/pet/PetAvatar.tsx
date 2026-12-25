export type PetState = 'idle' | 'thinking' | 'speaking' | 'approval' | 'offline';

interface Props {
  readonly state: PetState;
}

/** v1 极简 SVG 形象（后续可整体替换为 Live2D / 精灵图）。 */
export function PetAvatar({ state }: Props) {
  const anim = `kero-${state}`;
  const accent =
    state === 'approval' ? '#f59e0b' : state === 'thinking' ? '#38bdf8' : state === 'speaking' ? '#34d399' : state === 'offline' ? '#94a3b8' : '#10b981';

  return (
    <div className={`relative select-none ${anim}`}>
      <svg viewBox="0 0 128 128" className="h-28 w-28 drop-shadow-[0_8px_16px_rgba(0,0,0,0.22)]">
        {/* 小耳朵 */}
        <path d="M30 48 C22 24, 38 14, 48 34 Z" fill="#f8fafc" stroke="#0f172a" strokeWidth="4" strokeLinejoin="round" />
        <path d="M98 48 C106 24, 90 14, 80 34 Z" fill="#f8fafc" stroke="#0f172a" strokeWidth="4" strokeLinejoin="round" />
        <path d="M33 43 C29 29, 38 24, 44 35 Z" fill="#fecdd3" />
        <path d="M95 43 C99 29, 90 24, 84 35 Z" fill="#fecdd3" />

        {/* 圆润身体 */}
        <ellipse cx="64" cy="70" rx="44" ry="40" fill="#f8fafc" stroke="#0f172a" strokeWidth="4" />

        {/* 腮红 */}
        <ellipse cx="38" cy="76" rx="7" ry="4" fill="#fda4af" opacity="0.65" />
        <ellipse cx="90" cy="76" rx="7" ry="4" fill="#fda4af" opacity="0.65" />

        {/* 眼睛 */}
        {state === 'offline' ? (
          <>
            <path d="M41 64 L51 64" stroke="#334155" strokeWidth="4" strokeLinecap="round" />
            <path d="M77 64 L87 64" stroke="#334155" strokeWidth="4" strokeLinecap="round" />
          </>
        ) : state === 'thinking' ? (
          <>
            <circle cx="46" cy="61" r="5.5" fill="#0f172a" />
            <circle cx="82" cy="61" r="5.5" fill="#0f172a" />
            <circle cx="48" cy="59" r="2" fill="#fff" />
            <circle cx="84" cy="59" r="2" fill="#fff" />
          </>
        ) : (
          <>
            <ellipse cx="46" cy="64" rx="5.5" ry="7" fill="#0f172a" />
            <ellipse cx="82" cy="64" rx="5.5" ry="7" fill="#0f172a" />
            <circle cx="48" cy="61" r="2.2" fill="#fff" />
            <circle cx="84" cy="61" r="2.2" fill="#fff" />
          </>
        )}

        {/* 嘴巴 */}
        {state === 'speaking' ? (
          <ellipse cx="64" cy="80" rx="7" ry="5.5" fill="#0f172a" />
        ) : state === 'approval' ? (
          <circle cx="64" cy="80" r="4.5" fill="none" stroke="#0f172a" strokeWidth="3.5" />
        ) : state === 'thinking' ? (
          <path d="M58 80 Q64 77 70 80" fill="none" stroke="#0f172a" strokeWidth="3.5" strokeLinecap="round" />
        ) : state === 'offline' ? (
          <path d="M57 81 L71 81" fill="none" stroke="#475569" strokeWidth="3.5" strokeLinecap="round" />
        ) : (
          <path d="M55 77 Q64 85 73 77" fill="none" stroke="#0f172a" strokeWidth="3.5" strokeLinecap="round" />
        )}

        {/* 状态小灯 */}
        <circle cx="64" cy="24" r="5" fill={accent} stroke="#0f172a" strokeWidth="2.5" />
      </svg>

      {state === 'approval' && (
        <span className="absolute -right-1 top-3 flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-white shadow">
          !
        </span>
      )}
    </div>
  );
}
