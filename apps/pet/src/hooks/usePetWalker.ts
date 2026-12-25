import { useCallback, useEffect, useRef, useState } from 'react';
import { getPetStage, isTauri, onToggleWalk, placePetWindow } from '../lib/desktop.ts';
import type { PetFacing } from '../components/PixelPet.tsx';

export const COMPACT_W = 104;
export const COMPACT_H = 104;
export const EXPANDED_W = 300;
export const EXPANDED_H = 276;
export const PET_BOX = 84;

const WALK_STEP_PX = 2.2;
const WALK_TICK_MS = 50;

interface StageBounds {
  left: number;
  right: number;
  centerX: number;
}

interface UsePetWalkerOptions {
  expanded: boolean;
  paused: boolean;
}

const randBetween = (min: number, max: number) => min + Math.random() * (max - min);

/** 管理宠物窗口底边锚定缩放、任务栏散步/坐下循环、拖拽回落与右键散步开关。 */
export function usePetWalker({ expanded, paused }: UsePetWalkerOptions) {
  const [walkEnabled, setWalkEnabled] = useState(true);
  const [mode, setMode] = useState<'walk' | 'sit'>('sit');
  const [facing, setFacing] = useState<PetFacing>('right');
  const [petLocalX, setPetLocalX] = useState(COMPACT_W / 2);
  const [browserX, setBrowserX] = useState(0);

  const stageRef = useRef<StageBounds>({ left: 0, right: 800, centerX: 700 });
  const modeUntilRef = useRef<number>(Date.now() + 3_000);
  const dirRef = useRef<1 | -1>(1);
  const draggingRef = useRef(false);
  const expandedRef = useRef(expanded);
  const placingRef = useRef(false);
  const stateRef = useRef({ walkEnabled, paused, mode });

  expandedRef.current = expanded;
  stateRef.current = { walkEnabled, paused, mode };

  const syncWindowSize = useCallback(async (wantExpanded: boolean) => {
    const targetW = wantExpanded ? EXPANDED_W : COMPACT_W;
    const targetH = wantExpanded ? EXPANDED_H : COMPACT_H;
    if (!isTauri()) {
      setPetLocalX(targetW / 2);
      return;
    }
    const st = await placePetWindow(stageRef.current.centerX, targetW, targetH);
    if (st) {
      stageRef.current = { left: st.left, right: st.right, centerX: st.centerX };
      setPetLocalX(st.petLocalX);
    }
  }, []);

  useEffect(() => {
    void syncWindowSize(expanded);
  }, [expanded, syncWindowSize]);

  // 初始化舞台边界 & 右键切换散步事件
  useEffect(() => {
    let active = true;
    let offWalk: (() => void) | undefined;

    if (isTauri()) {
      void getPetStage().then((st) => {
        if (!active || !st) return;
        stageRef.current = { left: st.left, right: st.right, centerX: st.centerX };
        setPetLocalX(st.petLocalX);
      });
      void onToggleWalk(() => {
        if (active) setWalkEnabled((v) => !v);
      }).then((fn) => {
        if (active) offWalk = fn;
        else fn();
      });
    } else {
      const initW = window.innerWidth;
      stageRef.current = { left: 0, right: initW, centerX: Math.max(80, initW - 120) };
      setBrowserX(stageRef.current.centerX);
    }

    return () => {
      active = false;
      offWalk?.();
    };
  }, []);

  // 拖拽结束后重读位置并吸附回任务栏底边
  useEffect(() => {
    const snapBack = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      if (!isTauri()) return;
      void getPetStage()
        .then((st) => {
          if (!st) return null;
          stageRef.current = { left: st.left, right: st.right, centerX: st.centerX };
          const w = expandedRef.current ? EXPANDED_W : COMPACT_W;
          const h = expandedRef.current ? EXPANDED_H : COMPACT_H;
          return placePetWindow(st.centerX, w, h);
        })
        .then((placed) => {
          if (!placed) return;
          stageRef.current = { left: placed.left, right: placed.right, centerX: placed.centerX };
          setPetLocalX(placed.petLocalX);
        });
    };
    window.addEventListener('pointerup', snapBack);
    window.addEventListener('blur', snapBack);
    return () => {
      window.removeEventListener('pointerup', snapBack);
      window.removeEventListener('blur', snapBack);
    };
  }, []);

  // 任务栏底边散步 / 坐下状态机（20fps）
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s.walkEnabled || s.paused || draggingRef.current) return;

      const now = Date.now();
      if (now >= modeUntilRef.current) {
        const nextMode = s.mode === 'walk' ? 'sit' : 'walk';
        setMode(nextMode);
        if (nextMode === 'walk') {
          dirRef.current = Math.random() < 0.5 ? -1 : 1;
          setFacing(dirRef.current === 1 ? 'right' : 'left');
          modeUntilRef.current = now + randBetween(3_000, 7_000);
        } else {
          modeUntilRef.current = now + randBetween(4_000, 9_000);
        }
        return;
      }
      if (s.mode !== 'walk') return;

      const bounds = stageRef.current;
      const minX = bounds.left + 56;
      const maxX = Math.max(minX, bounds.right - 56);
      let nextX = bounds.centerX + dirRef.current * WALK_STEP_PX;
      if (nextX <= minX) {
        nextX = minX;
        dirRef.current = 1;
        setFacing('right');
      } else if (nextX >= maxX) {
        nextX = maxX;
        dirRef.current = -1;
        setFacing('left');
      }
      bounds.centerX = nextX;

      if (isTauri()) {
        if (placingRef.current) return;
        placingRef.current = true;
        void placePetWindow(nextX, COMPACT_W, COMPACT_H)
          .then((st) => {
            if (st) {
              stageRef.current = { left: st.left, right: st.right, centerX: st.centerX };
              setPetLocalX(st.petLocalX);
            }
          })
          .finally(() => {
            placingRef.current = false;
          });
      } else {
        setBrowserX(nextX);
      }
    }, WALK_TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  const markDragging = useCallback(() => {
    draggingRef.current = true;
  }, []);

  return { walkEnabled, mode, facing, petLocalX, browserX, markDragging };
}
