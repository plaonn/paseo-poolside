import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useRpc, type PluginPopoverProps } from "@getpaseo/plugin/client";
import {
  fresh,
  readView,
  WEEK,
  type Meter,
  type ViewData,
} from "../shared/report";
import { geometry } from "./geometry";

const percent = (v: number): `${number}%` => `${v}%`;
function duration(ms: number) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  if (min < 60) return min + "m";
  if (min < 1440) return Math.floor(min / 60) + "h " + (min % 60) + "m";
  return Math.floor(min / 1440) + "d " + Math.floor((min % 1440) / 60) + "h";
}
type Palette = PluginPopoverProps["theme"]["colors"];
function Gauge({
  meter: m,
  now,
  live,
  c,
}: {
  meter: Meter;
  now: number;
  live: boolean;
  c: Palette;
}) {
  const { remaining, cuts, left, right, pace } = geometry(m, now);
  const expired = m.reset !== null && m.reset <= now;
  const valid = live && !expired && m.used !== null;
  const scale = valid ? m.scale : null;
  const color = !valid
    ? c.foregroundMuted
    : remaining < 15
      ? c.statusDanger
      : remaining < 35
        ? "#db9638"
        : "#18ad9a";
  const hint = expired
    ? "Reset passed"
    : !m.reset
      ? "No reset time"
      : duration(m.reset - now);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 13, color: c.foreground }}
        >
          {m.label}
        </Text>
        <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{hint}</Text>
        <Text
          style={{
            fontSize: 14,
            fontWeight: "700",
            color: c.foreground,
            fontVariant: ["tabular-nums"],
          }}
        >
          {m.used == null || expired ? "—" : Number(remaining.toFixed(1)) + "%"}
        </Text>
      </View>
      <View style={{ height: 12, justifyContent: "center" }}>
        <View
          style={{
            height: 8,
            borderRadius: 4,
            backgroundColor: c.border,
            overflow: "hidden",
          }}
        >
          {m.used !== null && !expired && (
            <View
              style={{
                height: 8,
                width: percent(remaining),
                backgroundColor: color,
                opacity: valid ? 1 : 0.45,
              }}
            />
          )}
          {scale && scale.quality !== "weak" && right > remaining && (
            <View
              style={{
                position: "absolute",
                height: 8,
                left: percent(remaining),
                width: percent(right - remaining),
                backgroundColor: color,
                opacity: 0.4,
              }}
            />
          )}
        </View>
        {valid &&
          cuts.map((x) => (
            <View
              key={x}
              style={{
                position: "absolute",
                height: 12,
                width: 1,
                left: percent(x),
                backgroundColor: c.foreground,
                opacity: scale?.quality === "precise" ? 0.78 : 0.44,
              }}
            />
          ))}
        {scale && scale.quality !== "weak" && scale.size >= 2 && right > 0 && (
          <View
            style={{
              position: "absolute",
              height: 12,
              left: percent(left),
              width: percent(right - left),
              borderWidth: 1,
              borderRadius: 3,
              borderColor: c.foreground,
            }}
          />
        )}
        {valid &&
          pace !== null &&
          pace >= 0 &&
          pace <= 100 &&
          scale?.quality !== "weak" && (
            <View
              style={{
                position: "absolute",
                height: 14,
                width: 3,
                left: percent(pace),
                marginLeft: -1.5,
                backgroundColor: "#9864ec",
                borderRadius: 2,
              }}
            />
          )}
      </View>
      {m.seconds === WEEK && valid && (
        <Text style={{ fontSize: 11, color: c.foregroundMuted }}>
          {scale
            ? `1 × 5h ≈ ${Number(scale.size.toFixed(2))}% of week · ${scale.quality}`
            : m.count
              ? "Learning weekly scale"
              : "No verified scale"}
          {m.count > 0
            ? ` · ${m.count} ${m.count === 1 ? "sample" : "samples"}`
            : ""}
        </Text>
      )}
    </View>
  );
}

export function Panel({ theme, host, layout }: PluginPopoverProps) {
  const read = useRpc(readView);
  const [data, setData] = useState<ViewData>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setData(undefined);
    async function update() {
      try {
        const result = await read({});
        if (!disposed) {
          setData(result);
          setOffline(false);
        }
      } catch {
        if (!disposed) setOffline(true);
      }
      if (!disposed) timer = setTimeout(update, 15000);
    }
    void update();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [read, host.id]);
  const c = theme.colors,
    now = Date.now();
  const failed =
    offline || data?.failed || !!(data?.checked && now - data.checked > 180000);
  return (
    <ScrollView
      style={{ maxHeight: 420 }}
      contentContainerStyle={{ padding: 16, gap: 15 }}
    >
      <View style={{ gap: 4 }}>
        {!layout.compact && (
          <Text
            style={{ fontWeight: "700", fontSize: 18, color: c.foreground }}
          >
            Poolside
          </Text>
        )}
        <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
          Remaining · purple marks time left
        </Text>
        {failed && (
          <Text style={{ color: c.statusDanger }}>
            Host reading unavailable
          </Text>
        )}
        {data?.storageError && (
          <Text style={{ color: c.statusDanger }}>
            History storage unavailable
          </Text>
        )}
      </View>
      {!failed && !data?.cards.length && (
        <Text style={{ color: c.foregroundMuted }}>
          {!data?.checked
            ? "Waiting for the first host reading…"
            : "No usage reports yet"}
        </Text>
      )}
      {data?.cards.map((card, i) => {
        const live = !failed && fresh(card.observed, now);
        const status =
          card.status === "pending"
            ? "Not fetched"
            : card.status !== "available"
              ? "Unavailable"
              : !card.observed
                ? "Undated"
                : !live
                  ? "Stale"
                  : now - card.observed < 60000
                    ? "Just now"
                    : duration(now - card.observed) + " ago";
        return (
          <View
            key={i}
            style={{
              gap: 11,
              borderTopColor: c.border,
              borderTopWidth: 1,
              paddingTop: 12,
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  color: c.foreground,
                  fontSize: 15,
                  fontWeight: "600",
                }}
              >
                {card.title}
                {data.cards.filter((x) => x.title === card.title).length > 1
                  ? " · " + (i + 1)
                  : ""}
              </Text>
              <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
                {status}
              </Text>
            </View>
            {!card.meters.length && card.status === "available" && (
              <Text style={{ color: c.foregroundMuted }}>No window data</Text>
            )}
            {card.meters.map((m, j) => (
              <Gauge key={j} c={c} meter={m} now={now} live={live} />
            ))}
          </View>
        );
      })}
    </ScrollView>
  );
}
