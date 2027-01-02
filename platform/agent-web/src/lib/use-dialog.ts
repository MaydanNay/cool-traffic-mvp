"use client";

import { useEffect, useRef, type RefObject } from "react";

// Открытые окна снизу вверх: Esc получает только верхнее
const openDialogs: object[] = [];

/**
 * Клавиатура для окна: фокус внутрь при открытии, Esc закрывает, после закрытия фокус возвращается.
 * Фокус получает элемент с data-autofocus, иначе само окно (ему нужен tabIndex={-1}).
 * onClose = null, пока закрывать нельзя (например, идёт сохранение).
 */
export function useDialog<T extends HTMLElement>(
  open: boolean,
  onClose: (() => void) | null,
  fallback?: RefObject<HTMLElement | null>
) {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (!open) return;
    openDialogs.push(ref);
    const opener = document.activeElement;
    const target = ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current;
    target?.focus({ preventScroll: true });
    return () => {
      openDialogs.splice(openDialogs.indexOf(ref), 1);
      const back =
        opener instanceof HTMLElement && opener !== document.body && opener.isConnected
          ? opener
          : // eslint-disable-next-line react-hooks/exhaustive-deps
            fallback?.current;
      // Доска могла перерисоваться, поэтому ссылку читаем в момент закрытия
      back?.focus({ preventScroll: true });
    };
  }, [open, fallback]);

  // Фаза перехвата: одно нажатие Esc закрывает только верхнее окно
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || openDialogs.at(-1) !== ref) return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  return ref;
}
