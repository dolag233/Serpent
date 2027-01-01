import { useSyncExternalStore } from "react";

const key = "serpent.show-menu-group-labels";
const changed = "serpent:menu-group-labels";

function read() {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useMenuGroupLabels() {
  return useSyncExternalStore(subscribe, read, () => false);
}

export function toggleMenuGroupLabels() {
  localStorage.setItem(key, String(!read()));
  window.dispatchEvent(new Event(changed));
}
