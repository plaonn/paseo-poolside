import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  defineTranslations,
  useSettings,
  useTranslation,
  type PluginSidebarItemProps,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  activity,
  autoRefresh,
  display,
  type DisplayAs,
  type EstimateBasis,
} from "../shared/display";
import { WebViewSettings } from "./web-settings";

export const messages = defineTranslations({
  resources: {
    en: {
      brand: "Poolside",
      title: "Display",
      options: "Options",
      refreshAll: "Refresh all",
      closeOptions: "Close options",
      displayAs: "Percentages",
      remaining: "Remaining",
      used: "Used",
      estimateBasis: "Forecast",
      cumulative: "Cumulative",
      recent: "Recent",
      sidebar: "Sidebar",
      inline: "One-line summary",
      pluginSettings: "Plugin settings",
      refresh: "Refresh",
      afterReset: "Refresh after a limit resets",
      afterResetHint:
        "Reads an account once, just after its 5-hour or weekly limit resets. Includes accounts that otherwise refresh only on request. Applies to this host.",
      activity: "Activity",
      running: "Running agent counts",
      runningHint:
        "Shows running foreground (FG) and background (BG) agents per provider here and in the web view. Applies to this host.",
      loading: "Loading…",
      retry: "Retry",
      hint: "Show pools side by side when they fit. Applies to both sidebar entries on this host.",
    },
    ko: {
      brand: "Poolside",
      title: "표시",
      options: "옵션",
      refreshAll: "전체 갱신",
      closeOptions: "옵션 닫기",
      displayAs: "백분율",
      remaining: "남음",
      used: "사용됨",
      estimateBasis: "예측 기준",
      cumulative: "누적",
      recent: "최근",
      sidebar: "사이드바",
      inline: "한 줄 요약",
      pluginSettings: "플러그인 설정",
      refresh: "새로고침",
      afterReset: "리셋 직후 자동 새로고침",
      afterResetHint:
        "5시간·주간 한도가 리셋된 직후 해당 계정을 한 번 조회합니다. 요청할 때만 갱신하던 계정도 포함합니다. 이 호스트에 적용됩니다.",
      activity: "활동",
      running: "실행 중인 에이전트 수",
      runningHint:
        "제공자별 실행 중인 FG·BG 에이전트 수를 이 화면과 웹 보기에 표시합니다. 이 호스트에 적용됩니다.",
      loading: "불러오는 중…",
      retry: "다시 시도",
      hint: "공간이 있으면 여러 풀을 한 줄에 표시합니다. 이 호스트의 상·하단에 함께 적용됩니다.",
    },
  },
});

function DisplayFeedback<
  Schema extends
    typeof display.schema | typeof autoRefresh.schema | typeof activity.schema,
>({ settings, label }: { settings: SettingsState<Schema>; label: string }) {
  const { t } = useTranslation(messages);
  if (settings.status === "loading")
    return <SettingsRow label={t("loading")} />;
  return (
    <SettingsAction
      label={label}
      error={settings.status === "ready" ? settings.saveError : settings.error}
      actionLabel={t("retry")}
      onPress={() => void settings.reload()}
    />
  );
}

function RefreshSettings() {
  const settings = useSettings(autoRefresh);
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("refresh")}>
      <SettingsCard>
        {settings.status !== "ready" || settings.saveError ? (
          <DisplayFeedback settings={settings} label={t("afterReset")} />
        ) : (
          <SettingsSwitch
            label={t("afterReset")}
            hint={t("afterResetHint")}
            value={settings.values.afterReset}
            disabled={settings.saving}
            onValueChange={(afterReset) =>
              void settings.save({ afterReset }, settings.revision)
            }
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function ActivitySettings() {
  const settings = useSettings(activity);
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("activity")}>
      <SettingsCard>
        {settings.status !== "ready" || settings.saveError ? (
          <DisplayFeedback settings={settings} label={t("running")} />
        ) : (
          <SettingsSwitch
            label={t("running")}
            hint={t("runningHint")}
            value={settings.values.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) =>
              void settings.save({ enabled }, settings.revision)
            }
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

export function DisplaySettings() {
  const settings = useSettings(display);
  const { t } = useTranslation(messages);
  return (
    <>
      <SettingsSection title={t("sidebar")}>
        <SettingsCard>
          {settings.status !== "ready" || settings.saveError ? (
            <DisplayFeedback settings={settings} label={t("inline")} />
          ) : (
            <SettingsSwitch
              label={t("inline")}
              hint={t("hint")}
              value={settings.values.inline}
              disabled={settings.saving}
              onValueChange={(inline) =>
                void settings.save(
                  { ...settings.values, inline },
                  settings.revision,
                )
              }
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <RefreshSettings />
      <ActivitySettings />
      <WebViewSettings />
    </>
  );
}

function Choice<V extends string>({
  theme,
  label,
  options,
  selected,
  disabled,
  onSelect,
}: {
  theme: PluginSidebarItemProps["theme"];
  label: string;
  options: { value: V; text: string }[];
  selected: V;
  disabled: boolean;
  onSelect: (value: V) => void;
}) {
  const c = theme.colors;
  const size = theme.fontSize?.sm ?? 13;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
      }}
    >
      <Text style={{ color: c.foreground, fontSize: size, fontWeight: "500" }}>
        {label}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{
          flexDirection: "row",
          backgroundColor: c.surface0,
          borderRadius: 7,
          padding: 2,
          borderWidth: 1,
          borderColor: c.border,
        }}
      >
        {options.map((option) => {
          const active = selected === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              disabled={disabled}
              onPress={() => onSelect(option.value)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 5,
                backgroundColor: active ? c.surface2 : "transparent",
              }}
            >
              <Text
                style={{
                  fontSize: size - 1,
                  fontWeight: active ? "600" : "400",
                  color: active ? c.foreground : c.foregroundMuted,
                }}
              >
                {option.text}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function OptionsPopover({
  theme,
  close,
  openSettings,
}: {
  theme: PluginSidebarItemProps["theme"];
  close: () => void;
  openSettings: () => void;
}) {
  const settings = useSettings(display);
  const { t } = useTranslation(messages);
  const [settingsHover, setSettingsHover] = useState(false);
  const c = theme.colors;
  const size = theme.fontSize?.sm ?? 13;
  const ready = settings.status === "ready";

  const saveDisplayAs = (displayAs: DisplayAs) => {
    if (!ready || settings.saving || settings.values.displayAs === displayAs)
      return;
    void settings.save({ ...settings.values, displayAs }, settings.revision);
  };
  const saveBasis = (estimateBasis: EstimateBasis) => {
    if (
      !ready ||
      settings.saving ||
      settings.values.estimateBasis === estimateBasis
    )
      return;
    void settings.save(
      { ...settings.values, estimateBasis },
      settings.revision,
    );
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("closeOptions")}
        onPress={close}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 10,
        }}
      />
      <View
        style={{
          position: "absolute",
          top: 6,
          left: 16,
          width: 312,
          maxWidth: "92%",
          backgroundColor: c.surface1,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 10,
          overflow: "hidden",
          zIndex: 11,
          shadowColor: "#000",
          shadowOpacity: 0.35,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 6 },
        }}
      >
        {!ready || settings.saveError ? (
          <DisplayFeedback settings={settings} label={t("options")} />
        ) : (
          <>
            <Choice
              theme={theme}
              label={t("displayAs")}
              options={(["remaining", "used"] as const).map((value) => ({
                value,
                text: t(value),
              }))}
              selected={settings.values.displayAs}
              disabled={settings.saving}
              onSelect={saveDisplayAs}
            />
            <Choice
              theme={theme}
              label={t("estimateBasis")}
              options={(["cumulative", "recent"] as const).map((value) => ({
                value,
                text: t(value),
              }))}
              selected={settings.values.estimateBasis}
              disabled={settings.saving}
              onSelect={saveBasis}
            />
          </>
        )}
        <View style={{ height: 1, backgroundColor: c.border }} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("pluginSettings")}
          onPress={openSettings}
          onHoverIn={() => setSettingsHover(true)}
          onHoverOut={() => setSettingsHover(false)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 11,
            backgroundColor:
              pressed || settingsHover ? c.surface2 : "transparent",
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="Settings" size={14} color={c.foregroundMuted} />
            <Text
              style={{
                color: c.foreground,
                fontSize: size,
                fontWeight: "500",
              }}
            >
              {t("pluginSettings")}
            </Text>
          </View>
          <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
    </>
  );
}
