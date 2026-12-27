import { useState, useCallback, useRef, useEffect } from 'react';

/**
 * Pointer-drag resize hook for sidebars and composer panels.
 * direction: 'right' | 'left' | 'top'
 */
export function useResizable({ storageKey, defaultSize, min, max, direction = 'right' }) {
  const [size, setSize] = useState(() => {
    if (storageKey) {
      try {
        const saved = Number(localStorage.getItem(storageKey));
        if (Number.isFinite(saved) && saved >= min && saved <= max) {
          return saved;
        }
      } catch (_) {}
    }
    return defaultSize;
  });

  const sizeRef = useRef(size);
  sizeRef.current = size;
  const cleanupDragRef = useRef(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const onMouseDown = useCallback((e) => {
    e.preventDefault();
    cleanupDragRef.current?.();
    const startPos = direction === 'top' ? e.clientY : e.clientX;
    const startSize = sizeRef.current;
    const isHorizontal = direction === 'left' || direction === 'right';

    document.body.style.userSelect = 'none';
    document.body.style.cursor = isHorizontal ? 'col-resize' : 'row-resize';

    const onMouseMove = (moveEvent) => {
      const currentPos = direction === 'top' ? moveEvent.clientY : moveEvent.clientX;
      const delta =
        direction === 'right'
          ? currentPos - startPos
          : startPos - currentPos; // 'left' and 'top' grow when dragging negative
      const next = Math.min(max, Math.max(min, startSize + delta));
      sizeRef.current = next;
      setSize(next);
    };

    const cleanup = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      cleanupDragRef.current = null;
    };

    const onMouseUp = () => {
      cleanup();
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, String(sizeRef.current));
        } catch (_) {}
      }
    };

    cleanupDragRef.current = cleanup;
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [direction, max, min, storageKey]);

  return { size, onMouseDown };
}
