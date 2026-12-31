export interface TimelineDateItem {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

interface Props {
  readonly dates: readonly TimelineDateItem[];
  readonly activeKey: string;
  readonly onSelect: (key: string) => void;
}

/** 右侧垂直时间轴：随滚动高亮当前日期，点击跳转对应日期分组。 */
export function DateTimeline({ dates, activeKey, onSelect }: Props) {
  if (dates.length === 0) return null;
  return (
    <aside
      aria-label="日期时间轴"
      className="pointer-events-none fixed right-2 top-1/2 z-20 flex -translate-y-1/2 flex-col items-end sm:right-3"
    >
      <div className="pointer-events-auto relative flex flex-col gap-3 rounded-card px-2 py-3 sm:px-2.5">
        <span aria-hidden className="absolute bottom-5 right-[12px] top-5 w-px bg-line-strong sm:right-[15px]" />
        {dates.map((d) => {
          const active = d.key === activeKey;
          return (
            <button
              key={d.key}
              type="button"
              onClick={() => onSelect(d.key)}
              title={`${d.label} · ${d.count} 条`}
              className="group relative flex cursor-pointer items-center justify-end gap-2.5 text-right"
            >
              <span
                className={`text-[11px] leading-none transition ${
                  active
                    ? 'font-semibold text-accent'
                    : 'text-ink-muted group-hover:text-ink'
                }`}
              >
                {d.label}
              </span>
              <span
                className={`relative z-10 shrink-0 rounded-full transition-all duration-200 ${
                  active
                    ? 'h-2.5 w-2.5 bg-accent shadow-[0_0_0_3px_var(--k-accent-soft)]'
                    : 'h-1.5 w-1.5 bg-ink-muted/50 group-hover:scale-125 group-hover:bg-ink'
                }`}
              />
            </button>
          );
        })}
      </div>
    </aside>
  );
}
