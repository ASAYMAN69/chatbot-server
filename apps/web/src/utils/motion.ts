import { useLayoutEffect, type RefObject } from 'react';

interface PointerOrigin {
  x: number;
  y: number;
  has: boolean;
}

const lastPointer: PointerOrigin = { x: 0, y: 0, has: false };
let installed = false;

/**
 * Track the last pointer press (or keyboard navigation) so overlays can scale
 * out of the control that opened them. Keyboard-initiated dialogs stay centered.
 */
export function installPointerTracking(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  window.addEventListener(
    'pointerdown',
    (event) => {
      lastPointer.x = event.clientX;
      lastPointer.y = event.clientY;
      lastPointer.has = true;
    },
    { capture: true, passive: true },
  );

  window.addEventListener(
    'keydown',
    (event) => {
      if (
        event.key === 'Tab' ||
        event.key === 'Enter' ||
        event.key === ' ' ||
        event.key === 'Escape'
      ) {
        lastPointer.has = false;
      }
    },
    { capture: true, passive: true },
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Sets --origin-x / --origin-y CSS custom properties on an element from the
 * most recent pointer position. Pair with the `.origin-aware` class.
 */
export function useOriginAware<T extends HTMLElement>(
  ref: RefObject<T | null>,
  active = true,
): void {
  useLayoutEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const px = lastPointer.has ? lastPointer.x : rect.left + rect.width / 2;
    const py = lastPointer.has ? lastPointer.y : rect.top + rect.height / 2;
    const originX = clamp(((px - rect.left) / rect.width) * 100, -40, 140);
    const originY = clamp(((py - rect.top) / rect.height) * 100, -40, 140);

    el.style.setProperty('--origin-x', `${originX}%`);
    el.style.setProperty('--origin-y', `${originY}%`);
  }, [active, ref]);
}
