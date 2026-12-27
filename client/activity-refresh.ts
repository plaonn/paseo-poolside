import type { ViewData } from "../shared/report";

// Fire-and-forget from the existing usage read loop. Neither a slow listing
// nor a failed optional RPC holds the usage read or its next scheduled update.
// The next ordinary view read sees the same updated cache as the web view.
export function activityCatchUp(refresh: () => Promise<unknown>) {
  let pending = false;
  return (data: ViewData) => {
    if (!data.activity || pending) return;
    pending = true;
    void Promise.resolve().then(refresh).catch(() => {}).finally(() => {
      pending = false;
    });
  };
}
