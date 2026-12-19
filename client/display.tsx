import {
  defineTranslations,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  SettingsRow,
  SettingsAction,
} from "@getpaseo/plugin/client/ui";
import { display } from "../shared/display";

export const messages = defineTranslations({
  resources: {
    en: {
      usage: "Usage",
      title: "Summary bar",
      inline: "One-line summary",
      loading: "Loading…",
      retry: "Retry",
      hint: "Show pools side by side when they fit. Applies to both sidebar entries on this host.",
    },
    ko: {
      usage: "사용량",
      title: "요약 바",
      inline: "한 줄 요약",
      loading: "불러오는 중…",
      retry: "다시 시도",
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
            label={t("inline")}
            error={
              settings.status === "ready" ? settings.saveError : settings.error
            }
            actionLabel={t("retry")}
            onPress={() => void settings.reload()}
          />
        ) : (
          <SettingsSwitch
            label={t("inline")}
            hint={t("hint")}
            value={settings.values.inline}
            disabled={settings.saving}
            onValueChange={(inline) =>
              void settings.save({ inline }, settings.revision)
            }
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
