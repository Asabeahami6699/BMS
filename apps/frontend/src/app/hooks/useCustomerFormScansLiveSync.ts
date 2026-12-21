import { useEffect } from "react";
import { useCustomerFormScansStore } from "../stores/customerFormScansStore";

export function useCustomerFormScansLiveSync(enabled = true): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const store = useCustomerFormScansStore.getState();
    store.hydrate();
    store.startLiveSync();
    return () => store.stopLiveSync();
  }, [enabled]);
}
