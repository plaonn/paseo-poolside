import {
  defineTranslations,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  SettingsRow,
  SettingsAction,
} from "@getpaseo/plugin/client/ui";
import { display } from "../shared/display";

export const messages = defineTranslations({
  resources: {
    en: {
      usage: "Usage",
      title: "Display",
      displayAs: "Percentages",
      remaining: "Remaining",
      used: "Used",
      inline: "One-line summary",
      loading: "Loading…",
      retry: "Retry",
      displayAsHint:
        "Show remaining or used percentages across the sidebar and usage dialog on this host.",
      hint: "Show pools side by side when they fit. Applies to both sidebar entries on this host.",
    },
    ko: {
      usage: "사용량",
      title: "표시",
      displayAs: "백분율",
      remaining: "남음",
      used: "사용됨",
      inline: "한 줄 요약",
      loading: "불러오는 중…",
      retry: "다시 시도",
      displayAsHint:
        "이 호스트의 사이드바와 사용량 화면에서 백분율을 남음 또는 사용됨으로 표시합니다.",
      hint: "공간이 있으면 여러 풀을 한 줄에 표시합니다. 이 호스트의 상·하단에 함께 적용됩니다.",
    },
  },
});

export function DisplaySettings() {
  const settings = useSettings(display);
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        {settings.status === "loading" ? (
          <SettingsRow label={t("loading")} />
        ) : settings.status !== "ready" || settings.saveError ? (
          <SettingsAction
            label={t("title")}
            error={
              settings.status === "ready" ? settings.saveError : settings.error
            }
            actionLabel={t("retry")}
            onPress={() => void settings.reload()}
          />
        ) : (
          <>
            <SettingsSelect
              label={t("displayAs")}
              hint={t("displayAsHint")}
              value={settings.values.displayAs}
              options={[
                { value: "remaining", label: t("remaining") },
                { value: "used", label: t("used") },
              ]}
              disabled={settings.saving}
              onValueChange={(displayAs) =>
                void settings.save(
                  { ...settings.values, displayAs },
                  settings.revision,
                )
              }
            />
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
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
