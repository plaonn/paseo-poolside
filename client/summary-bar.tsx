import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useRpc,
  useSettings,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { changes } from "./changes";
import { display, pins } from "../shared/display";
import { readView, type ViewData } from "../shared/report";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import {
  inlineLayout,
  poolName,
  rowLayout,
  measureLabels,
  period,
  iconSize,
  iconGap,
  qualifierGap,
  poolGap,
  valueGap,
  meterGap,
  type Widths,
} from "./layout";
import { summary, readingText, type Line } from "./summary";

export function SummaryBar({
  theme,
  host,
  openScreen,
  currentScreen,
}: PluginSidebarItemProps) {
  const selection = useSettings(pins);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const reload = (id: string) => {
      if (id === host.id) setGeneration((n) => n + 1);
    };
    changes.add(reload);
    return () => {
      changes.delete(reload);
    };
  }, [host.id]);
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
  }, [host.id, read, generation]);
  const rows =
    snapshot?.host === host.id && selection.status === "ready"
      ? summary(snapshot.data, Date.now(), selection.values.overrides)
      : [];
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
          .map((v) => [v.label, readingText(v)].filter(Boolean).join(" "))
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
        backgroundColor:
          pressed || hover || selected ? c.surface2 : "transparent",
      })}
    >
      <SummaryContent
        rows={rows}
        inline={inline}
        available={Math.max(0, width - 16)}
        size={size}
        colors={c}
      />
    </Pressable>
  );
}

type ContentProps = {
  rows: Line[];
  inline: boolean;
  available: number;
  size: number;
  colors: PluginSidebarItemProps["theme"]["colors"];
};

function SummaryContent(props: ContentProps) {
  const { rows, inline, size, available, colors } = props;
  const labels = measureLabels(rows, inline);
  // Measure using the same font and tabular digits as the visible values.
  const [metrics, setMetrics] = useState<Widths>(new Map());
  const ids = new Set(labels.map((label) => size + ":" + label));
  const measured = labels.every((label) => metrics.has(size + ":" + label));
  const widths = new Map(
    labels.map((label) => [label, metrics.get(size + ":" + label) ?? 0]),
  );
  const text = {
    fontSize: size,
    color: colors.foreground,
    fontVariant: ["tabular-nums"] as ["tabular-nums"],
  };
  return (
    <>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
        style={{
          position: "absolute",
          opacity: 0,
          height: 0,
          overflow: "hidden",
          width: "100%",
        }}
      >
        <View style={{ width: 10000, alignItems: "flex-start" }}>
          {labels.map((label) => {
            const id = size + ":" + label;
            return (
              <Text
                key={id}
                style={text}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (!w) return;
                  setMetrics((old) => {
                    if (old.get(id) === w) return old;
                    const next = new Map([...old].filter(([k]) => ids.has(k)));
                    next.set(id, w);
                    return next;
                  });
                }}
              >
                {label}
              </Text>
            );
          })}
        </View>
      </View>
      {inline ? (
        <Inline
          {...props}
          widths={widths}
          available={measured ? available : 0}
        />
      ) : (
        <Rows {...props} widths={widths} />
      )}
    </>
  );
}

function PoolIdentity({
  row,
  size,
  color,
}: {
  row: Line;
  size: number;
  color: string;
}) {
  const name = poolName(row);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: qualifierGap,
        maxWidth: "100%",
      }}
    >
      {row.icon ? (
        <Icon icon={{ svg: row.icon }} size={iconSize} color={color} />
      ) : row.provider ? (
        <ProviderIcon provider={row.provider} size={iconSize} color={color} />
      ) : null}
      {!!name && (
        <Text
          style={{
            fontSize: size,
            color,
            fontVariant: ["tabular-nums"],
            flexShrink: 1,
          }}
        >
          {name}
        </Text>
      )}
    </View>
  );
}

function Inline({
  rows,
  available,
  widths,
  size,
  colors: c,
}: ContentProps & { widths: Widths }) {
  const { mode, track } = inlineLayout(rows, widths, available);
  const wrap = mode === "wrapped";
  const text = {
    fontSize: size,
    color: c.foreground,
    fontVariant: ["tabular-nums"] as ["tabular-nums"],
  };
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: poolGap,
        rowGap: 4,
      }}
    >
      {rows.map((row, i) => {
        return (
          <View
            key={i}
            style={{
              flexDirection: "row",
              alignItems: "center",
              maxWidth: "100%",
              flexWrap: wrap ? "wrap" : "nowrap",
              gap: iconGap,
            }}
          >
            <PoolIdentity row={row} size={size} color={c.foreground} />
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: valueGap,
                flexWrap: wrap ? "wrap" : "nowrap",
                maxWidth: "100%",
              }}
            >
              {row.values.map((v, j) => {
                const label = period(v.label, row.values.length, mode);
                return (
                  <View
                    key={j}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: meterGap,
                    }}
                  >
                    {track > 0 && v.left !== null && (
                      <Meter left={v.left} color={c.foreground} width={track} />
                    )}
                    <Text style={text}>
                      {readingText(v)}
                      {!!label && (
                        <Text style={{ color: c.foregroundMuted }}>
                          {" " + label}
                        </Text>
                      )}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Rows({
  rows,
  widths,
  available,
  size,
  colors: c,
}: ContentProps & { widths: Widths }) {
  const { area, stacked, number, unit, showMeters } = rowLayout(
    rows,
    widths,
    available,
  );
  return (
    <View style={{ gap: 4 }}>
      {rows.map((row, i) => (
        <View
          key={i}
          style={{
            flexDirection: stacked ? "column" : "row",
            alignItems: stacked ? "stretch" : "center",
            gap: stacked ? 2 : iconGap,
          }}
        >
          <View style={stacked ? undefined : { flex: 1 }}>
            <PoolIdentity row={row} size={size} color={c.foreground} />
          </View>
          <View
            style={{
              width: area,
              flexDirection: "row",
              gap: valueGap,
              flexWrap: "wrap",
              justifyContent: "flex-end",
            }}
          >
            {row.values.map((v, j) => {
              const slot = Math.floor(
                (area - valueGap * (row.values.length - 1)) / row.values.length,
              );
              const meter = slot - number - (v.label ? unit + 4 : 0) - meterGap;
              return (
                <View
                  key={j}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    justifyContent: "flex-end",
                    width: Math.min(area, Math.max(slot, number + unit + 4)),
                  }}
                >
                  {v.left !== null &&
                    meter > 0 &&
                    (showMeters || row.values.length === 1) && (
                      <Meter width={meter} left={v.left} color={c.foreground} />
                    )}
                  <Text
                    numberOfLines={v.amount ? undefined : 1}
                    style={{
                      minWidth: v.amount ? 0 : number,
                      maxWidth: "100%",
                      fontSize: size,
                      color: c.foreground,
                      fontVariant: ["tabular-nums"],
                      textAlign: "right",
                    }}
                  >
                    {readingText(v)}
                  </Text>
                  {!!v.label && (
                    <Text
                      style={{
                        width: unit,
                        fontSize: size,
                        color: c.foregroundMuted,
                      }}
                    >
                      {v.label}
                    </Text>
                  )}
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

function Meter({
  left,
  color,
  width,
}: {
  left: number;
  color: string;
  width: number;
}) {
  return (
    <View style={{ width, height: 6, borderRadius: 3, overflow: "hidden" }}>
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
