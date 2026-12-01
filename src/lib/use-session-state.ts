"use client";

import { useEffect, useRef, useState } from "react";

/**
 * useState que sobrevive a la navegación dentro de la pestaña (sessionStorage).
 * Se usa para que, al volver de una ficha (p. ej. Tracking → Backlog), el
 * usuario encuentre la pantalla como la dejó (filtros, grupos abiertos).
 *
 * El valor guardado se lee recién después de montar (no en el render del
 * servidor), así no hay diferencias de hidratación. `validate` permite
 * descartar o corregir un valor guardado que ya no aplica.
 */
export function useSessionState<T>(
  key: string,
  initial: T | (() => T),
  validate?: (stored: T) => T | null
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [value, setValue] = useState<T>(initial);
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (raw != null) {
        const parsed = JSON.parse(raw) as T;
        const ok = validate ? validate(parsed) : parsed;
        if (ok !== null) setValue(ok);
      }
    } catch {
      // sessionStorage no disponible o valor corrupto: seguimos con el inicial.
    }
    loaded.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!loaded.current) return;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignorar
    }
  }, [key, value]);

  return [value, setValue];
}
