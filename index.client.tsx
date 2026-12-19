import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DisplaySettings, messages } from "./client/display";
import { Panel } from "./client/panel";
import { SummaryBar } from "./client/summary-bar";

export default function contribute(client: PluginClientContext) {
  const settings = client.addSettingsScreen({
    id: "display",
    title: messages.message("title"),
    icon: "LayoutList",
    Component: DisplaySettings,
  });
  const screen = client.addScreen({
    id: "usage",
    title: "Poolside",
    Component: (props) => (
      <Panel {...props} openSettings={() => client.openSettings("display")} />
    ),
  });
  const header = client.addSidebarHeaderItem({
    id: "poolside-header",
    title: "Poolside (Header)",
    Component: SummaryBar,
  });
  // Retain the v0.1 footer ID so existing visibility preferences still apply.
  const footer = client.addSidebarFooterItem({
    id: "poolside",
    title: "Poolside (Footer)",
    Component: SummaryBar,
  });
  return () => {
    footer();
    header();
    screen();
    settings();
  };
}
