import { useEffect, useRef, useState } from "react";
import {
  defineTranslations,
  useRpc,
  useSettings,
  useTranslation,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_WEB_PORT,
  MAX_WEB_PORT,
  MIN_WEB_PORT,
  WEB_HOST,
  parseWebPort,
  readWebStatus,
  webSettings,
  type WebStatus,
} from "../shared/web";

export const webMessages = defineTranslations({
  resources: {
    en: {
      section: "Read-only web view",
      enable: "Local HTTP server",
      enableHint:
        "Serves an anonymized usage page and /usage.json on 127.0.0.1 only using the plugin's in-memory readings. Off by default.",
      port: "Loopback port",
      embed: "Allow embedding in other pages",
      embedHint:
        "Lets any website or browser extension show the read-only page in a frame, including a public address that forwards to it. Embedding pages cannot read its contents. Off by default.",
      portHint: `Unprivileged port (${MIN_WEB_PORT}–${MAX_WEB_PORT}) on ${WEB_HOST}.`,
      portInvalid: `Enter a port number from ${MIN_WEB_PORT} to ${MAX_WEB_PORT}.`,
      applyPort: "Apply port",
      status: "Server status",
      listening: "Listening on 127.0.0.1",
      portInUse: "Selected port is already in use.",
      portDenied: "Permission denied for the selected port.",
      configInvalid: "Web view settings are invalid.",
      statusFailed: "Could not check the local web server status.",
      bindFailed: "Could not start the local web server.",
      loading: "Loading…",
      retry: "Retry",
    },
    ko: {
      section: "읽기 전용 웹 보기",
      enable: "로컬 HTTP 서버",
      enableHint:
        "플러그인의 메모리 수집 결과만으로 127.0.0.1에서 익명화된 사용량 페이지와 /usage.json을 제공합니다. 기본값은 꺼짐입니다.",
      port: "루프백 포트",
      embed: "다른 페이지에 삽입 허용",
      embedHint:
        "모든 웹사이트와 브라우저 확장이 읽기 전용 페이지를 프레임에 표시할 수 있게 합니다. 이 서버로 연결한 공개 주소에도 적용됩니다. 삽입한 페이지는 내용을 읽을 수 없습니다. 기본값은 꺼짐입니다.",
      portHint: `${WEB_HOST}에서 사용할 비특권 포트(${MIN_WEB_PORT}–${MAX_WEB_PORT}).`,
      portInvalid: `${MIN_WEB_PORT}부터 ${MAX_WEB_PORT} 사이의 포트 번호를 입력하세요.`,
      applyPort: "포트 적용",
      status: "서버 상태",
      listening: "127.0.0.1에서 수신 중",
      portInUse: "선택한 포트가 이미 사용 중입니다.",
      portDenied: "선택한 포트에 바인딩할 권한이 없습니다.",
      configInvalid: "웹 보기 설정이 올바르지 않습니다.",
      statusFailed: "로컬 웹 서버 상태를 확인하지 못했습니다.",
      bindFailed: "로컬 웹 서버를 시작하지 못했습니다.",
      loading: "불러오는 중…",
      retry: "다시 시도",
    },
  },
});

function WebFeedback({
  settings,
  label,
}: {
  settings: SettingsState<typeof webSettings.schema>;
  label: string;
}) {
  const { t } = useTranslation(webMessages);
  if (settings.status === "loading") return <SettingsRow label={t("loading")} />;
  return (
    <SettingsAction
      label={label}
      error={settings.status === "ready" ? settings.saveError : settings.error}
      actionLabel={t("retry")}
      onPress={() => void settings.reload()}
    />
  );
}

export function WebViewSettings() {
  const settings = useSettings(webSettings);
  const fetchStatus = useRpc(readWebStatus);
  const { t } = useTranslation(webMessages);
  const inputRef = useRef<SettingsInputHandle>(null);
  const [draftPort, setDraftPort] = useState(String(DEFAULT_WEB_PORT));
  const [status, setStatus] = useState<WebStatus | undefined>();
  const [statusLoadFailed, setStatusLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const statusRequestRef = useRef(0);

  const savedEnabled =
    settings.status === "ready" ? settings.values.enabled : false;
  const savedPort =
    settings.status === "ready" ? settings.values.port : DEFAULT_WEB_PORT;
  const revision = settings.status === "ready" ? settings.revision : "";

  useEffect(() => {
    if (settings.status !== "ready") return;
    const text = String(settings.values.port);
    setDraftPort(text);
    inputRef.current?.replaceText(text);
  }, [settings.status, savedPort]);

  const loadStatus = async (retry: boolean) => {
    const req = ++statusRequestRef.current;
    setRetrying(retry);
    try {
      const next = await fetchStatus(retry ? { retry: true } : {});
      if (statusRequestRef.current === req) {
        setStatus(next);
        setStatusLoadFailed(false);
      }
    } catch {
      if (statusRequestRef.current === req) setStatusLoadFailed(true);
    } finally {
      if (statusRequestRef.current === req) setRetrying(false);
    }
  };

  useEffect(() => {
    if (settings.status !== "ready") return;
    void loadStatus(false);
    return () => {
      statusRequestRef.current++;
    };
  }, [fetchStatus, settings.status, savedEnabled, savedPort, revision]);

  const parsedPort = parseWebPort(draftPort);
  const portError = parsedPort === null ? t("portInvalid") : undefined;
  const portDirty =
    settings.status === "ready" &&
    parsedPort !== null &&
    parsedPort !== settings.values.port;

  const statusError =
    status?.error === "EADDRINUSE"
      ? t("portInUse")
      : status?.error === "EACCES"
        ? t("portDenied")
        : status?.error === "invalid_port"
          ? t("portInvalid")
          : status?.error === "invalid_config"
            ? t("configInvalid")
            : status?.error
              ? t("bindFailed")
              : undefined;

  return (
    <SettingsSection title={t("section")}>
      <SettingsCard>
        {settings.status !== "ready" || settings.saveError ? (
          <WebFeedback settings={settings} label={t("enable")} />
        ) : (
          <>
            <SettingsSwitch
              label={t("enable")}
              hint={t("enableHint")}
              value={settings.values.enabled}
              disabled={settings.saving}
              onValueChange={(enabled) =>
                void settings.save(
                  { ...settings.values, enabled },
                  settings.revision,
                )
              }
            />
            <SettingsSwitch
              label={t("embed")}
              hint={t("embedHint")}
              value={settings.values.allowEmbed}
              disabled={settings.saving}
              onValueChange={(allowEmbed) =>
                void settings.save(
                  { ...settings.values, allowEmbed },
                  settings.revision,
                )
              }
            />
            <SettingsInput
              ref={inputRef}
              label={t("port")}
              hint={t("portHint")}
              error={portError}
              initialValue={String(settings.values.port)}
              placeholder={String(DEFAULT_WEB_PORT)}
              disabled={settings.saving}
              onChangeText={setDraftPort}
            />
            {portDirty && (
              <SettingsAction
                label={t("port")}
                hint={`http://${WEB_HOST}:${parsedPort}/`}
                actionLabel={t("applyPort")}
                disabled={settings.saving}
                onPress={() =>
                  void settings.save(
                    { ...settings.values, port: parsedPort },
                    settings.revision,
                  )
                }
              />
            )}
            {settings.values.enabled && statusLoadFailed && (
              <SettingsAction
                label={t("status")}
                error={t("statusFailed")}
                actionLabel={t("retry")}
                disabled={retrying || settings.saving}
                onPress={() => void loadStatus(true)}
              />
            )}
            {settings.values.enabled && !statusLoadFailed && !status && (
              <SettingsRow label={t("status")} hint={t("loading")} />
            )}
            {settings.values.enabled &&
              !statusLoadFailed &&
              status &&
              (status.listening && status.port ? (
                <SettingsRow
                  label={t("status")}
                  hint={`${t("listening")} · http://${WEB_HOST}:${status.port}/ · /usage.json`}
                />
              ) : (
                <SettingsAction
                  label={t("status")}
                  error={statusError ?? t("bindFailed")}
                  actionLabel={t("retry")}
                  disabled={retrying || settings.saving}
                  onPress={() => void loadStatus(true)}
                />
              ))}
            {!settings.values.enabled &&
              !statusLoadFailed &&
              status?.error === "invalid_config" && (
                <SettingsAction
                  label={t("status")}
                  error={t("configInvalid")}
                  actionLabel={t("retry")}
                  disabled={retrying || settings.saving}
                  onPress={() => void loadStatus(true)}
                />
              )}
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
