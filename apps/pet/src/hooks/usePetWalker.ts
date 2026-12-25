import { useCallback, useEffect, useRef, useState } from 'react';
import { getPetStage, isTauri, movePetWindow, onToggleWalk, placePetWindow } from '../lib/desktop.ts';
import type { PetFacing } from '../components/PixelPet.tsx';

export const COMPACT_W = 108;
export const COMPACT_H = 118;
export const EXPANDED_W = 300;
export const EXPANDED_H = 276;
export const PET_BOX = 84;

export type AirState = 'ground' | 'grab' | 'fall';

const WALK_STEP_PX = 2.2;
const WALK_TICK_MS = 50;
const GRAVITY = 2400; // px/s^2
const MAX_VY = 1400; // px/s
const BROWSER_TASKBAR_H = 40;

interface WorkBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface WinPos {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DragAnchor {
  startScreenX: number;
  startScreenY: number;
  startWinX: number;
  startWinY: number;
  lastScreenX: number;
}

interface UsePetWalkerOptions {
  expanded: boolean;
  paused: boolean;
}

const randBetween = (min: number, max: number) => min + Math.random() * (max - min);

/** 管理宠物窗口底边锚定缩放、任务栏散步/坐下循环、抓起拖拽与重力降落。 */
export function usePetWalker({ expanded, paused }: UsePetWalkerOptions) {
  const [walkEnabled, setWalkEnabled] = useState(true);
  const [mode, setMode] = useState<'walk' | 'sit'>('sit');
  const [facing, setFacing] = useState<PetFacing>('right');
  const [airState, setAirState] = useState<AirState>('ground');
  const [petLocalX, setPetLocalX] = useState(COMPACT_W / 2);
  const [browserX, setBrowserX] = useState(0);
  const [browserY, setBrowserY] = useState(0); // 相对任务栏顶边的抬升高度（>=0）

  const boundsRef = useRef<WorkBounds>({ left: 0, top: 0, right: 800, bottom: 600 });
  const posRef = useRef<WinPos>({ x: 648, y: 496, width: COMPACT_W, height: COMPACT_H });
  const modeUntilRef = useRef<number>(Date.now() + 3_000);
  const dirRef = useRef<1 | -1>(1);
  const airStateRef = useRef<AirState>('ground');
  const dragAnchorRef = useRef<DragAnchor | null>(null);
  const fallRafRef = useRef<number | null>(null);
  const placingRef = useRef(false);
  const movingRef = useRef(false);
  const pendingMoveRef = useRef<{ x: number; y: number } | null>(null);
  const stateRef = useRef({ walkEnabled, paused, mode });

  stateRef.current = { walkEnabled, paused, mode };

  const setAir = useCallback((next: AirState) => {
    airStateRef.current = next;
    setAirState(next);
  }, []);

  const stopFall = useCallback(() => {
    if (fallRafRef.current !== null) {
      window.cancelAnimationFrame(fallRafRef.current);
      fallRafRef.current = null;
    }
  }, []);

  const flushMove = useCallback((x: number, y: number) => {
    pendingMoveRef.current = { x, y };
    if (movingRef.current) return;
    movingRef.current = true;
    const drain = () => {
      const target = pendingMoveRef.current;
      if (!target) {
        movingRef.current = false;
        return;
      }
      pendingMoveRef.current = null;
      void movePetWindow(target.x, target.y)
        .then((st) => {
          if (st) {
            boundsRef.current = { left: st.left, top: st.top, right: st.right, bottom: st.bottom };
            posRef.current = { ...posRef.current, x: st.winX, y: st.winY };
          }
        })
        .finally(drain);
    };
    drain();
  }, []);

  const syncWindowSize = useCallback(async (wantExpanded: boolean) => {
    if (airStateRef.current !== 'ground') return;
    const targetW = wantExpanded ? EXPANDED_W : COMPACT_W;
    const targetH = wantExpanded ? EXPANDED_H : COMPACT_H;
    const centerX = posRef.current.x + posRef.current.width / 2;
    if (!isTauri()) {
      posRef.current = {
        ...posRef.current,
        width: targetW,
        height: targetH,
        y: boundsRef.current.bottom - targetH,
      };
      setPetLocalX(targetW / 2);
      return;
    }
    const st = await placePetWindow(centerX, targetW, targetH);
    if (st) {
      boundsRef.current = { left: st.left, top: st.top, right: st.right, bottom: st.bottom };
      posRef.current = { x: st.winX, y: st.winY, width: targetW, height: targetH };
      setPetLocalX(st.petLocalX);
    }
  }, []);

  useEffect(() => {
    if (airState !== 'ground') return;
    void syncWindowSize(expanded);
  }, [expanded, airState, syncWindowSize]);

  // 初始化舞台边界 & 右键切换散步事件
  useEffect(() => {
    let active = true;
    let offWalk: (() => void) | undefined;

    if (isTauri()) {
      void getPetStage().then((st) => {
        if (!active || !st) return;
        boundsRef.current = { left: st.left, top: st.top, right: st.right, bottom: st.bottom };
        posRef.current = { x: st.winX, y: st.winY, width: COMPACT_W, height: COMPACT_H };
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
      const initH = Math.max(200, window.innerHeight - BROWSER_TASKBAR_H);
      const startCenter = Math.max(80, initW - 120);
      boundsRef.current = { left: 0, top: 0, right: initW, bottom: initH };
      posRef.current = {
        x: startCenter - COMPACT_W / 2,
        y: initH - COMPACT_H,
        width: COMPACT_W,
        height: COMPACT_H,
      };
      setBrowserX(startCenter);
      setBrowserY(0);
    }

    return () => {
      active = false;
      offWalk?.();
      stopFall();
    };
  }, [stopFall]);

  // 任务栏底边散步 / 坐下状态机（20fps）
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s.walkEnabled || s.paused || airStateRef.current !== 'ground') return;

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

      const bounds = boundsRef.current;
      const pos = posRef.current;
      const curCenter = pos.x + pos.width / 2;
      const minX = bounds.left + 56;
      const maxX = Math.max(minX, bounds.right - 56);
      let nextCenter = curCenter + dirRef.current * WALK_STEP_PX;
      if (nextCenter <= minX) {
        nextCenter = minX;
        dirRef.current = 1;
        setFacing('right');
      } else if (nextCenter >= maxX) {
        nextCenter = maxX;
        dirRef.current = -1;
        setFacing('left');
      }
      posRef.current = { ...pos, x: nextCenter - pos.width / 2 };

      if (isTauri()) {
        if (placingRef.current) return;
        placingRef.current = true;
        void placePetWindow(nextCenter, COMPACT_W, COMPACT_H)
          .then((st) => {
            if (st && airStateRef.current === 'ground') {
              boundsRef.current = { left: st.left, top: st.top, right: st.right, bottom: st.bottom };
              posRef.current = { x: st.winX, y: st.winY, width: COMPACT_W, height: COMPACT_H };
              setPetLocalX(st.petLocalX);
            }
          })
          .finally(() => {
            placingRef.current = false;
          });
      } else {
        setBrowserX(nextCenter);
      }
    }, WALK_TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  const beginGrab = useCallback(
    (screenX: number, screenY: number) => {
      stopFall();
      pendingMoveRef.current = null;
      setAir('grab');
      dragAnchorRef.current = {
        startScreenX: screenX,
        startScreenY: screenY,
        startWinX: posRef.current.x,
        startWinY: posRef.current.y,
        lastScreenX: screenX,
      };
    },
    [setAir, stopFall],
  );

  const updateGrab = useCallback((screenX: number, screenY: number) => {
    const anchor = dragAnchorRef.current;
    if (!anchor) return;
    const bounds = boundsRef.current;
    const pos = posRef.current;
    const dx = screenX - anchor.lastScreenX;
    if (Math.abs(dx) > 3) {
      setFacing(dx > 0 ? 'right' : 'left');
      anchor.lastScreenX = screenX;
    }
    const maxX = Math.max(bounds.left, bounds.right - pos.width);
    const maxY = Math.max(bounds.top, bounds.bottom - pos.height);
    const nextX = Math.max(bounds.left, Math.min(maxX, anchor.startWinX + (screenX - anchor.startScreenX)));
    const nextY = Math.max(bounds.top, Math.min(maxY, anchor.startWinY + (screenY - anchor.startScreenY)));
    posRef.current = { ...pos, x: nextX, y: nextY };

    if (isTauri()) {
      flushMove(nextX, nextY);
    } else {
      setBrowserX(nextX + pos.width / 2);
      setBrowserY(Math.max(0, maxY - nextY));
    }
  }, [flushMove]);

  const endGrab = useCallback(() => {
    dragAnchorRef.current = null;
    const bounds = boundsRef.current;
    const pos = posRef.current;
    const groundY = Math.max(bounds.top, bounds.bottom - pos.height);

    if (pos.y >= groundY - 2) {
      posRef.current = { ...pos, y: groundY };
      if (!isTauri()) setBrowserY(0);
      modeUntilRef.current = Date.now() + 2_000;
      setMode('sit');
      setAir('ground');
      return;
    }

    setAir('fall');
    let y = pos.y;
    let vy = 0;
    let lastTs = performance.now();
    const x = pos.x;

    const step = (ts: number) => {
      if (airStateRef.current !== 'fall') return;
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      vy = Math.min(MAX_VY, vy + GRAVITY * dt);
      y += vy * dt;

      if (y >= groundY) {
        y = groundY;
        posRef.current = { ...posRef.current, x, y: groundY };
        fallRafRef.current = null;
        if (isTauri()) {
          pendingMoveRef.current = null;
          void movePetWindow(x, groundY).then((st) => {
            if (st) {
              boundsRef.current = { left: st.left, top: st.top, right: st.right, bottom: st.bottom };
              posRef.current = { ...posRef.current, x: st.winX, y: st.winY };
            }
          });
        } else {
          setBrowserY(0);
        }
        modeUntilRef.current = Date.now() + 1_800;
        setMode('sit');
        setAir('ground');
        return;
      }

      posRef.current = { ...posRef.current, x, y };
      if (isTauri()) {
        flushMove(x, y);
      } else {
        setBrowserY(Math.max(0, groundY - y));
      }
      fallRafRef.current = window.requestAnimationFrame(step);
    };

    fallRafRef.current = window.requestAnimationFrame(step);
  }, [flushMove, setAir]);

  const toggleWalk = useCallback(() => {
    setWalkEnabled((v) => !v);
  }, []);

  return {
    walkEnabled,
    mode,
    facing,
    airState,
    petLocalX,
    browserX,
    browserY,
    beginGrab,
    updateGrab,
    endGrab,
    toggleWalk,
  };
}
