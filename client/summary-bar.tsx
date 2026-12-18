import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { readView, type ViewData } from "../shared/report";
import { summary, percent } from "./summary";

export function SummaryBar({
  theme,
  host,
  openScreen,
  currentScreen,
}: PluginSidebarItemProps) {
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
        justifyContent: "center",
        gap: 4,
        backgroundColor:
          pressed || hover || selected ? c.surface2 : "transparent",
      })}
    >
      {rows.map((r, i) => {
        const hasRoom =
          r.values.every((v) => v.left !== null) &&
          width >= size * (r.values.length === 2 ? 23 : 16);
        const stacked = width > 0 && width < size * 17 && r.values.length > 1;
        return (
          <View
            key={i}
            style={{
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
                ...(!stacked ? { flexBasis: 0, flexGrow: 1 } : {}),
              }}
            >
              {r.name}
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 9,
                ...(hasRoom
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
                    ...(hasRoom ? { flex: 1 } : {}),
                  }}
                >
                  {hasRoom && (
                    <View
                      style={{
                        flex: 1,
                        borderRadius: 3,
                        height: 6,
                        overflow: "hidden",
                      }}
                    >
                      <View
                        style={{
                          position: "absolute",
                          inset: 0,
                          backgroundColor: c.foreground,
                          opacity: 0.09,
                        }}
                      />
                      {v.left !== null && (
                        <View
                          style={{
                            height: 6,
                            borderRadius: 3,
                            width: (v.left + "%") as `${number}%`,
                            backgroundColor: c.foreground,
                            opacity: 0.32,
                          }}
                        />
                      )}
                    </View>
                  )}
                  <Text
                    numberOfLines={1}
                    style={{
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
