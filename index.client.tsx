import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Panel } from "./client/panel";

function Row({ openScreen, currentScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ChartNoAxesColumn"
      label="Poolside"
      active={currentScreen?.screenId === "usage"}
      onPress={() => openScreen({ screenId: "usage" })}
    />
  );
}
export default function contribute(client: PluginClientContext) {
  const screen = client.addScreen({
    id: "usage",
    title: "Poolside",
    Component: Panel,
  });
  const item = client.addSidebarFooterItem({
    id: "poolside",
    title: "Poolside",
    Component: Row,
  });
  return () => {
    item();
    screen();
  };
}
