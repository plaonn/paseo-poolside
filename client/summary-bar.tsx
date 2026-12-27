import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useRpc,
  useSettings,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { changes } from "./changes";
import { autoRefresh, display, pins } from "../shared/display";
import { readView, refreshActivity, type ViewData } from "../shared/report";
import { activityCatchUp } from "./activity-refresh";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import {
  inlineLayout,
  poolName,
  recordWidth,
  rowLayout,
  rowLabels,
  inlineLabels,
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
  selected,
  onPress,
}: Pick<PluginSidebarItemProps, "host" | "theme"> & {
  selected: boolean;
  onPress: () => void;
}) {
  // Warm the host's settings cache without delaying the sidebar or changing it.
  useSettings(autoRefresh);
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
  const refreshRunning = useRpc(refreshActivity);
  const [snapshot, setSnapshot] = useState<
    { host: string; data: ViewData } | undefined
  >();
  const [hover, setHover] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const catchUp = activityCatchUp(() => refreshRunning({}));
    async function update() {
      try {
        const data = await read({});
        if (active) {
          setSnapshot({ host: host.id, data });
          catchUp(data);
        }
      } catch {
        if (active)
          setSnapshot((previous) =>
            previous?.host === host.id
              ? { host: host.id, data: { ...previous.data, failed: true } }
              : undefined,
          );
      }
      if (active) timer = setTimeout(update, 15000);
    }
    void update();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [host.id, read, refreshRunning, generation]);
  const displayAs =
    settings.status === "ready" ? settings.values.displayAs : "remaining";
  const rows =
    snapshot?.host === host.id && selection.status === "ready"
      ? summary(
          snapshot.data,
          Date.now(),
          selection.values.overrides,
          displayAs,
        )
      : [];
  const empty = !rows.length;
  if (empty)
    rows.push({ name: "Poolside", values: [{ label: "", pct: null }] });
  const inline =
    !empty && settings.status === "ready" && settings.values.inline;
  const c = theme.colors,
    size = theme.fontSize?.sm ?? 12;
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
      onPress={onPress}
      accessibilityState={{ expanded: selected }}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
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
      {inline ? (
        <Measured size={size} colors={c} labels={inlineLabels(rows)}>
          {(widths, available, measured) => (
            <Inline
              rows={rows}
              size={size}
              colors={c}
              widths={widths}
              available={measured ? available : 0}
            />
          )}
        </Measured>
      ) : (
        <Measured size={size} colors={c} labels={rowLabels(rows)}>
          {(widths, available) => (
            <Rows
              rows={rows}
              size={size}
              colors={c}
              widths={widths}
              available={available}
            />
          )}
        </Measured>
      )}
    </Pressable>
  );
}

type ContentProps = {
  rows: Line[];
  size: number;
  colors: PluginSidebarItemProps["theme"]["colors"];
};

function Measured({
  size,
  colors,
  labels,
  children,
}: Pick<ContentProps, "size" | "colors"> & {
  labels: string[];
  children: (widths: Widths, available: number, measured: boolean) => ReactNode;
}) {
  const [available, setAvailable] = useState(0);
  // Measure using the same font and tabular digits as the visible values.
  const [metrics, setMetrics] = useState<Widths>(new Map());
  const ids = new Set(labels.map((label) => size + ":" + label));
  // An event from an old set of readings must not evict newer widths.
  const currentIds = useRef(ids);
  useLayoutEffect(() => {
    currentIds.current = ids;
  });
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
    <View onLayout={(e) => setAvailable(e.nativeEvent.layout.width)}>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
        style={{
          position: "absolute",
          opacity: 0,
          left: 0,
          right: 0,
          top: 0,
          flexDirection: "row",
          alignItems: "flex-start",
          overflow: "hidden",
        }}
      >
        {labels.map((label) => {
          const id = size + ":" + label;
          return (
            <View
              key={id}
              collapsable={false}
              style={{ flexShrink: 0 }}
              onLayout={(e) => {
                const w = e.nativeEvent.layout.width;
                const active = currentIds.current;
                setMetrics((old) => recordWidth(old, active, id, w));
              }}
            >
              {/* Keep leading spaces in inline period labels when measuring on web. */}
              <Text style={text}>{label}</Text>
            </View>
          );
        })}
      </View>
      {children(widths, available, measured)}
    </View>
  );
}

function PoolIdentity({
  row,
  size,
  color,
  text,
}: {
  row: Line;
  size: number;
  color: string;
  text?: string;
}) {
  const full = poolName(row);
  const name = text ?? full;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: qualifierGap,
        maxWidth: "100%",
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {(row.icon || row.provider) && (
        <View style={{ width: iconSize, height: iconSize, flexShrink: 0 }}>
          {row.icon ? (
            <Icon icon={{ svg: row.icon }} size={iconSize} color={color} />
          ) : (
            <ProviderIcon
              provider={row.provider!}
              size={iconSize}
              color={color}
            />
          )}
        </View>
      )}
      {!!name && (
        <Text
          accessibilityLabel={full}
          numberOfLines={1}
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
}: ContentProps & { widths: Widths; available: number }) {
  const { mode, track, texts } = inlineLayout(rows, widths, available);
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
              opacity: row.retained ? 0.65 : 1,
              flexDirection: "row",
              alignItems: "center",
              maxWidth: "100%",
              flexWrap: wrap ? "wrap" : "nowrap",
              gap: iconGap,
            }}
          >
            <PoolIdentity
              row={row}
              size={size}
              color={c.foregroundMuted}
              text={texts[i]}
            />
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
                    {track > 0 && v.pct !== null && (
                      <Meter pct={v.pct} color={c.foreground} width={track} />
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

// If a native layout event is delayed or missing, let the text engine
// reserve the widest pending name in every row, without another callback.
function PendingNames({ names, size }: { names: string[]; size: number }) {
  if (!names.length) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{
        height: 0,
        overflow: "hidden",
        marginLeft: iconSize + qualifierGap + 1,
      }}
    >
      <Text style={{ fontSize: size, fontVariant: ["tabular-nums"] }}>
        {names.join("\n")}
      </Text>
    </View>
  );
}

function Rows({
  rows,
  size,
  colors: c,
  widths,
  available,
}: ContentProps & { widths: Widths; available: number }) {
  const slots = rowLayout(rows, size, widths, available);
  const text = {
    fontSize: size,
    color: c.foreground,
    fontVariant: ["tabular-nums"] as ["tabular-nums"],
    flexShrink: 0,
  };
  return (
    <View style={{ gap: 4 }}>
      {rows.map((row, i) => (
        <View
          key={i}
          style={{
            opacity: row.retained ? 0.65 : 1,
            flexDirection: "row",
            alignItems: slots.wrapped || !available ? "flex-start" : "center",
            flexWrap: "wrap",
            columnGap: iconGap,
            rowGap: 2,
          }}
        >
          <View style={slots.identityStyle}>
            <PendingNames names={slots.pending} size={size} />
            <PoolIdentity
              row={row}
              size={size}
              color={c.foregroundMuted}
              text={slots.texts[i]}
            />
          </View>
          <View
            style={{
              flexDirection: "row",
              ...slots.flex(slots.groupBasis[i]),
              flexWrap: "wrap",
              columnGap: valueGap,
              rowGap: 2,
            }}
          >
            {row.values.map((v, j) => {
              const cell = slots.cells[i][j];
              return (
                <View
                  key={j}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: slots.meter ? "flex-start" : "flex-end",
                    ...slots.flex(slots.wrapped ? "100%" : cell.basis),
                    gap: meterGap,
                  }}
                >
                  {slots.meter > 0 &&
                    (v.pct !== null ? (
                      <Meter pct={v.pct} color={c.foreground} />
                    ) : !v.amount ? (
                      <View style={{ flex: 1 }} />
                    ) : null)}
                  <Text
                    style={{
                      ...text,
                      minWidth: v.amount ? undefined : cell.percentage,
                      maxWidth: v.amount ? "100%" : undefined,
                      textAlign: "right",
                    }}
                  >
                    {readingText(v)}
                  </Text>
                  {!!cell.label && (
                    <Text
                      style={{
                        ...text,
                        minWidth: slots.period,
                        color: c.foregroundMuted,
                      }}
                    >
                      {cell.label}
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
  pct,
  color,
  width,
}: {
  pct: number;
  color: string;
  width?: number;
}) {
  return (
    <View
      style={{
        width,
        flex: width === undefined ? 1 : undefined,
        height: 6,
        borderRadius: 3,
        overflow: "hidden",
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
          width: (pct + "%") as `${number}%`,
          backgroundColor: color,
          opacity: 0.32,
        }}
      />
    </View>
  );
}
