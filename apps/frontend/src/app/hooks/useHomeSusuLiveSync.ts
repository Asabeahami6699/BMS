import { useEffect } from "react";
import { useHomeSusuStore } from "../stores/homeSusuStore";

export function useHomeSusuLiveSync(enabled = true): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const store = useHomeSusuStore.getState();
    store.hydrate();
    store.startLiveSync();
    return () => store.stopLiveSync();
  }, [enabled]);
}
