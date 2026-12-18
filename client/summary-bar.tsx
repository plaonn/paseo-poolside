import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useRpc,
  useSettings,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { display } from "../shared/display";
import { readView, type ViewData } from "../shared/report";
import { summary, percent } from "./summary";

export function SummaryBar({
  theme,
  host,
  openScreen,
  currentScreen,
}: PluginSidebarItemProps) {
  const settings = useSettings(display);
  const read = useRpc(readView);
  const [snapshot, setSnapshot] = useState<
    { host: string; data: ViewData } | undefined
  >();
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const data = await read({});
        if (active) setSnapshot({ host: host.id, data });
      } catch {
        if (active) setSnapshot(undefined);
      }
      if (active) timer = setTimeout(update, 15000);
    }
    void update();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [host.id, read]);
  const rows =
    snapshot?.host === host.id ? summary(snapshot.data, Date.now()) : [];
  const empty = !rows.length;
  if (empty)
    rows.push({ name: "Poolside", values: [{ label: "", left: null }] });
  const inline =
    !empty && settings.status === "ready" && settings.values.inline;
  const c = theme.colors,
    size = theme.fontSize?.sm ?? 12;
  const selected = currentScreen?.screenId === "usage";
  const description = rows
    .map(
      (r) =>
        r.name +
        " " +
        r.values
          .map((v) => [v.label, percent(v.left)].filter(Boolean).join(" "))
          .join(", "),
    )
    .join("; ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={empty ? "Poolside · —" : "Poolside · " + description}
      onPress={() => openScreen({ screenId: "usage" })}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={({ pressed }) => ({
        paddingHorizontal: 8,
        paddingVertical: 7,
        borderRadius: 7,
        minHeight: 32,
        justifyContent: inline ? "flex-start" : "center",
        flexDirection: inline ? "row" : "column",
        flexWrap: inline ? "wrap" : "nowrap",
        columnGap: 14,
        rowGap: 4,
        backgroundColor:
          pressed || hover || selected ? c.surface2 : "transparent",
      })}
    >
      {rows.map((r, i) => {
        const hasRoom =
          r.values.every((v) => v.left !== null) &&
          (inline || width >= size * (r.values.length === 2 ? 23 : 16));
        const stacked =
          !inline && width > 0 && width < size * 17 && r.values.length > 1;
        return (
          <View
            key={i}
            style={{
              maxWidth: "100%",
              ...(inline ? { flexGrow: 1, flexWrap: "wrap" as const } : {}),
              flexDirection: stacked ? "column" : "row",
              alignItems: stacked ? "stretch" : "center",
              gap: stacked ? 2 : 6,
            }}
          >
            <Text
              style={{
                fontSize: size,
                color: c.foreground,
                flexShrink: 1,
                maxWidth: "100%",
                ...(!inline && !stacked ? { flexBasis: 0, flexGrow: 1 } : {}),
              }}
            >
              {r.name}
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: inline ? 6 : 9,
                maxWidth: "100%",
                ...(inline
                  ? { flexGrow: 1, flexWrap: "wrap" as const }
                  : hasRoom
                    ? { width: "56%" as const }
                    : { justifyContent: "flex-end" }),
              }}
            >
              {r.values.map((v, j) => (
                <View
                  key={j}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    maxWidth: "100%",
                    ...(inline ? { flexGrow: 1 } : hasRoom ? { flex: 1 } : {}),
                  }}
                >
                  {hasRoom && v.left !== null && (
                    <Meter
                      key={inline ? "inline" : "row"}
                      left={v.left}
                      color={c.foreground}
                      limit={inline ? size * 2 : undefined}
                    />
                  )}
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: size,
                      fontVariant: ["tabular-nums"],
                      color: c.foreground,
                    }}
                  >
                    {percent(v.left)}
                    <Text style={{ color: c.foregroundMuted }}>
                      {v.label ? " " + v.label : ""}
                    </Text>
                  </Text>
                </View>
              ))}
            </View>
          </View>
        );
      })}
    </Pressable>
  );
}

// The text determines line breaks. A track grows into spare space only,
// and a few leftover pixels should not look like a status dot.
function Meter({
  left,
  color,
  limit,
}: {
  left: number;
  color: string;
  limit?: number;
}) {
  const [fits, setFits] = useState(false);
  return (
    <View
      onLayout={
        limit
          ? (e) => setFits(e.nativeEvent.layout.width >= limit / 2)
          : undefined
      }
      style={{
        flexBasis: 0,
        flexGrow: 1,
        maxWidth: limit,
        height: 6,
        borderRadius: 3,
        overflow: "hidden",
        opacity: !limit || fits ? 1 : 0,
      }}
    >
      <View
        style={{
          position: "absolute",
          inset: 0,
          backgroundColor: color,
          opacity: 0.09,
        }}
      />
      <View
        style={{
          height: 6,
          borderRadius: 3,
          width: (left + "%") as `${number}%`,
          backgroundColor: color,
          opacity: 0.32,
        }}
      />
    </View>
  );
}
