import { useSyncExternalStore } from "react";

const STORAGE_KEY = "formscript-high-contrast";
const CLASS_NAME = "high-contrast-mode";

/** Runs in <head> before first paint, so a saved preference does not flash. */
export const contrastInitScript = `try{if(localStorage.getItem("${STORAGE_KEY}")==="1")document.documentElement.classList.add("${CLASS_NAME}")}catch{}`;

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isHighContrast() {
  return document.documentElement.classList.contains(CLASS_NAME);
}

function setHighContrast(enabled: boolean) {
  document.documentElement.classList.toggle(CLASS_NAME, enabled);
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Storage can be blocked. The mode still applies until the page is reloaded.
  }
  listeners.forEach((listener) => listener());
}

export function useHighContrast() {
  const enabled = useSyncExternalStore(subscribe, isHighContrast, () => false);
  return { enabled, toggle: () => setHighContrast(!enabled) };
}
