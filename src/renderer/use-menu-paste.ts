import { useEffect, useState } from "react";
import type { SerpentShellApi } from "../shared/external-url";
import type { ContextMenuDescriptor } from "./context-menu";

export function useMenuPaste(active: { descriptor: ContextMenuDescriptor } | null) {
  const [owner, setOwner] = useState<typeof active>(null);
  useEffect(() => {
    if (!active || !["asset", "multi-asset", "folder", "workspace"].includes(active.descriptor.type)) return;
    const shell = (window as Window & { serpent?: { shell?: SerpentShellApi } }).serpent?.shell;
    let cancelled = false;
    const availability = shell?.canPasteIntoLibrary?.() ?? Promise.resolve(true);
    void availability.then(available => {
      if (!cancelled && available) setOwner(active);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [active]);
  return active !== null && active === owner;
}
