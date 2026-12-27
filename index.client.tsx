import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import {
  useRpc,
  useTranslation,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { DisplaySettings, OptionsPopover, messages } from "./client/display";
import { Panel } from "./client/panel";
import { SummaryBar } from "./client/summary-bar";
import { changes } from "./client/changes";
import { refreshUsage } from "./shared/report";
import { POOLSIDE_LOGO_SVG } from "./shared/brand";

function HeaderIconButton({
  icon,
  label,
  active,
  disabled,
  theme,
  onPress,
}: {
  icon: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  theme: PluginSidebarItemProps["theme"];
  onPress: () => void;
}) {
  const [hover, setHover] = useState(false);
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        width: 28,
        height: 28,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.45 : 1,
        backgroundColor:
          pressed || hover || active ? c.surface2 : "transparent",
      })}
    >
      <Icon
        name={icon}
        size={18}
        color={active ? c.foreground : c.foregroundMuted}
      />
    </Pressable>
  );
}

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
    const [menuOpen, setMenuOpen] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [refreshNotice, setRefreshNotice] = useState<
      { seq: number; ok: boolean } | undefined
    >();
    const refreshingRef = useRef(false);
    const refresh = useRpc(refreshUsage);

    const setBusy = (busy: boolean) => {
      refreshingRef.current = busy;
      setRefreshing(busy);
    };
    const close = () => {
      setMenuOpen(false);
      setOpen(false);
    };
    async function refreshAll() {
      if (refreshingRef.current) return;
      setBusy(true);
      let ok = false;
      try {
        ok = (await refresh({ target: "all" })).ok;
      } catch {}
      setBusy(false);
      setRefreshNotice((prev) => ({ seq: (prev?.seq ?? 0) + 1, ok }));
      changes.forEach((notify) => notify(host.id));
    }

    const headerActions = (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
        <HeaderIconButton
          icon="Settings"
          label={t("options")}
          active={menuOpen}
          theme={theme}
          onPress={() => setMenuOpen((v) => !v)}
        />
        <HeaderIconButton
          icon="RefreshCw"
          label={t("refreshAll")}
          disabled={refreshing}
          theme={theme}
          onPress={() => void refreshAll()}
        />
        {/* Preserve the leading spacing; keep the host modal title gap about half the button glyph gap. */}
        <View style={{ width: 24, height: 28, alignItems: "flex-end", justifyContent: "center", marginEnd: -1 }}>
          <Icon icon={{ svg: POOLSIDE_LOGO_SVG }} size={20} />
        </View>
      </View>
    );

    return (
      <>
        <SummaryBar
          host={host}
          theme={theme}
          selected={open}
          onPress={() => setOpen(true)}
        />
        <Modal
          title={t("brand")}
          icon={headerActions}
          open={open}
          onOpenChange={(next) => {
            if (!next) setMenuOpen(false);
            setOpen(next);
          }}
        >
          <Modal.Content
            scrollable={false}
            contentContainerStyle={{ padding: 0, gap: 0, flex: 1 }}
          >
            <View style={{ flex: 1, position: "relative" }}>
              <Panel
                key={host.id}
                host={host}
                theme={theme}
                onEscape={() => {
                  if (menuOpen) setMenuOpen(false);
                  else close();
                }}
                refreshing={refreshing}
                setRefreshing={setBusy}
                refreshNotice={refreshNotice}
              />
              {menuOpen && (
                <OptionsPopover
                  theme={theme}
                  close={() => setMenuOpen(false)}
                  openSettings={() => {
                    close();
                    client.openSettings("display");
                  }}
                />
              )}
            </View>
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
