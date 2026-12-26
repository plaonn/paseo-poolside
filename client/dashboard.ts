// Adapted from paseo-usage-dashboard server/index.html (MIT, see NOTICE).
// Static HtmlFrame document. Report values arrive only via postMessage.
import { dashboardCss, dashboardScript } from "../shared/dashboard-core";

export const dashboard = `<meta name="color-scheme" content="dark">
<style>
${dashboardCss("frame")}
</style>
<div id="meta" role="status">Loading…</div>
<div id="app"></div>
<script>
${dashboardScript("frame")}
</script>`;
