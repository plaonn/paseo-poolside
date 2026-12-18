import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Panel } from "./client/panel";

function Row({ openPopover }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ChartNoAxesColumn"
      label="Poolside"
      onPress={() => openPopover(Panel)}
    />
  );
}
export default function contribute(client: PluginClientContext) {
  return client.addSidebarFooterItem({
    id: "poolside",
    title: "Poolside",
    Component: Row,
  });
}
