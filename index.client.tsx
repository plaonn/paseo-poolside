import { useState } from "react";
import {
  useTranslation,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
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
  function SidebarItem({ host, theme }: PluginSidebarItemProps) {
    const { t } = useTranslation(messages);
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return (
      <>
        <SummaryBar
          host={host}
          theme={theme}
          selected={open}
          onPress={() => setOpen(true)}
        />
        <Modal title={t("usage")} open={open} onOpenChange={setOpen}>
          <Modal.Content
            scrollable={false}
            contentContainerStyle={{ padding: 0, gap: 0, flex: 1 }}
          >
            <Panel
              key={host.id}
              host={host}
              theme={theme}
              close={close}
              openSettings={() => {
                close();
                client.openSettings("display");
              }}
            />
          </Modal.Content>
        </Modal>
      </>
    );
  }
  const header = client.addSidebarHeaderItem({
    id: "poolside-header",
    title: "Poolside (Header)",
    Component: SidebarItem,
  });
  // Retain the v0.1 footer ID so existing visibility preferences still apply.
  const footer = client.addSidebarFooterItem({
    id: "poolside",
    title: "Poolside (Footer)",
    Component: SidebarItem,
  });
  return () => {
    footer();
    header();
    settings();
  };
}
