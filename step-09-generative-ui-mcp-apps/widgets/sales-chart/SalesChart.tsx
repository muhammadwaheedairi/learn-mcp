import "../styles.css";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

// ---------- Types ----------

type GroupBy = "month" | "product" | "customer";
type Metric = "revenue" | "orders" | "units";

interface SalesGroup {
  month?: string;
  product?: string;
  sku?: string;
  customer?: string;
  email?: string;
  revenue: number;
  orders: number;
  units?: number;
  average_order_value?: number;
}

interface SalesData {
  group_by: GroupBy;
  groups: SalesGroup[];
  totals: {
    revenue: number;
    orders: number;
    average_order_value: number | null;
  };
  groups_total: number;
}

interface Query {
  group_by: GroupBy;
  limit: number;
  from_date?: string;
  to_date?: string;
}

type Status = "waiting" | "loading" | "ready" | "error";

// ---------- Config (no more magic numbers or hard-coded strings) ----------

const LIMIT_STEP = 10;
const LIMIT_MAX = 36; // same cap as the server tool
const MIN_BAR_PERCENT = 2;
const FALLBACK_CURRENCY = "USD";
const FALLBACK_LOCALE = "en-US";

const GROUP_CONFIG: Record<
  GroupBy,
  { tab: string; title: string; label: keyof SalesGroup; sub?: keyof SalesGroup; subPrefix?: string }
> = {
  month: { tab: "Month", title: "Revenue by month", label: "month" },
  product: { tab: "Product", title: "Revenue by product", label: "product", sub: "sku", subPrefix: "SKU " },
  customer: { tab: "Customer", title: "Revenue by customer", label: "customer", sub: "email" },
};

const METRIC_LABEL: Record<Metric, string> = {
  revenue: "Revenue",
  orders: "Orders",
  units: "Units",
};

// ---------- Styles (tokens from design.md: Webflow Modern) ----------

const CSS = `
.sc {
  --primary: #146EF5;
  --primary-hover: #2F7CF6;
  --ink: #080808;
  --muted: #5C5C5C;
  --border: #E0E0E0;
  --bg: #FFFFFF;
  --surface: #F7F7F7;
  --error: #D92D20;
  font-family: "WF Visual Sans Variable", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--ink);
  background: var(--bg);
  padding: 24px;
  box-sizing: border-box;
  font-size: 14px;
  line-height: 20px;
}
.dark .sc {
  --primary: #5A98F7;
  --primary-hover: #7BB0FA;
  --ink: #F5F5F5;
  --muted: #A3A3A3;
  --border: #333333;
  --bg: #141414;
  --surface: #1F1F1F;
  --error: #F97066;
}
.sc * { box-sizing: border-box; }
.sc h2 { margin: 0; font-size: 18px; line-height: 22px; font-weight: 600; }
.sc-head { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
.sc-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sc-chip, .sc-btn, .sc select, .sc input {
  font: inherit; font-weight: 500; color: var(--ink);
}
.sc-chip {
  background: var(--surface); border: 1px solid var(--border); border-radius: 9999px;
  padding: 6px 12px; cursor: pointer; font-size: 12px; line-height: 16px;
}
.sc-chip[aria-pressed="true"] { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.sc select, .sc input[type="date"] {
  background: var(--bg); border: 1px solid var(--border); border-radius: 4px;
  padding: 6px 10px; font-size: 14px; line-height: 20px;
}
.sc-field { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; line-height: 16px; font-weight: 500; }
.sc :focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.sc-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 16px; margin: 24px 0; }
.sc-stat { border: 1px solid var(--border); border-radius: 8px; padding: 16px; }
.sc-stat dt { margin: 0; color: var(--muted); font-size: 12px; line-height: 16px; font-weight: 500; }
.sc-stat dd { margin: 6px 0 0; font-size: 24px; line-height: 30px; font-weight: 600; }
.sc-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 16px; transition: opacity 150ms; }
.sc-rows[data-busy="true"] { opacity: .5; }
.sc-row-top { display: flex; justify-content: space-between; gap: 16px; align-items: baseline; }
.sc-label { min-width: 0; }
.sc-label b { display: block; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-sub { display: block; color: var(--muted); font-size: 12px; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-value { text-align: right; white-space: nowrap; font-weight: 600; }
.sc-value small { display: block; color: var(--muted); font-size: 12px; line-height: 16px; font-weight: 400; }
.sc-track { height: 8px; margin-top: 6px; background: var(--surface); border-radius: 4px; overflow: hidden; }
.sc-fill { height: 100%; background: var(--primary); border-radius: 4px; transition: width 300ms; }
.sc-foot { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; margin-top: 24px; color: var(--muted); font-size: 12px; line-height: 16px; }
.sc-btn {
  background: transparent; border: 1px solid var(--border); border-radius: 4px;
  padding: 8px 16px; cursor: pointer; font-size: 14px; line-height: 20px;
}
.sc-btn:hover:not(:disabled) { border-color: var(--ink); }
.sc-btn:disabled { opacity: .4; cursor: default; }
.sc-note { padding: 24px 0; color: var(--muted); }
.sc-error { color: var(--error); margin: 16px 0 0; }
.sc-error button { margin-left: 8px; }
@media (prefers-reduced-motion: reduce) { .sc-fill, .sc-rows { transition: none; } }
`;

// ---------- Formatting helpers ----------

function makeMoney(locale: string, currency: string) {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency });
  } catch {
    // Unknown currency code or locale: fall back instead of crashing the widget.
    return new Intl.NumberFormat(FALLBACK_LOCALE, { style: "currency", currency: FALLBACK_CURRENCY });
  }
}

function formatMonth(value: string, locale: string): string {
  // "2026-03" -> "March 2026"
  const date = new Date(`${value}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(date);
  } catch {
    return value;
  }
}

function metricValue(group: SalesGroup, metric: Metric): number {
  return metric === "units" ? (group.units ?? 0) : group[metric];
}

function errorTextFrom(result: { content?: Array<{ type: string; text?: string }> }): string {
  const text = result.content?.find((c) => c.type === "text")?.text;
  return text ?? "The sales data could not be loaded.";
}

// ---------- Widget ----------

function SalesChartWidget() {
  const appRef = useRef<App | null>(null);
  const requestId = useRef(0);

  const [data, setData] = useState<SalesData | null>(null);
  const [query, setQuery] = useState<Query>({ group_by: "month", limit: LIMIT_STEP });
  const [metric, setMetric] = useState<Metric>("revenue");
  const [status, setStatus] = useState<Status>("waiting");
  const [errorText, setErrorText] = useState("");
  const [locale, setLocale] = useState(FALLBACK_LOCALE);
  const [currency, setCurrency] = useState(FALLBACK_CURRENCY);

  const applyTheme = (theme?: string) => {
    if (theme) document.documentElement.className = theme;
  };

  useEffect(() => {
    const app = new App({ name: "SalesChart", version: "1.0.0" }, {}, { autoResize: true });
    appRef.current = app;

    // Arguments the model used for the call (group_by, limit, dates).
    app.ontoolinput = (params) => {
      const args = (params.arguments ?? {}) as Partial<Query>;
      setQuery((q) => ({ ...q, ...args }));
    };

    app.ontoolresult = (result) => {
      if (result.isError) {
        setErrorText(errorTextFrom(result as never));
        setStatus("error");
        return;
      }
      if (result.structuredContent) {
        const next = result.structuredContent as unknown as SalesData;
        setData(next);
        setQuery((q) => ({ ...q, group_by: next.group_by }));
        setStatus("ready");
      }
    };

    app.onhostcontextchanged = (context) => {
      applyTheme(context.theme);
      if (context.locale) setLocale(context.locale);
    };

    app.connect().then(async () => {
      const context = app.getHostContext();
      applyTheme(context?.theme);
      if (context?.locale) setLocale(context.locale);
      // Currency comes from the existing get_company_settings tool (no server change).
      try {
        const settings = await app.callServerTool({ name: "get_company_settings", arguments: {} });
        const code = (settings.structuredContent as { currency?: string } | undefined)?.currency;
        if (code) setCurrency(code);
      } catch {
        /* keep the fallback currency */
      }
    });
  }, []);

  // Ask the server for a new view of the data (other grouping, dates, more rows).
  const load = useCallback(async (next: Query) => {
    const app = appRef.current;
    if (!app) return;
    const id = ++requestId.current;
    setStatus("loading");
    try {
      const args: Record<string, unknown> = { group_by: next.group_by, limit: next.limit };
      if (next.from_date) args.from_date = next.from_date;
      if (next.to_date) args.to_date = next.to_date;

      const result = await app.callServerTool({ name: "get_sales_summary", arguments: args });
      if (id !== requestId.current) return; // a newer request replaced this one

      if (result.isError || !result.structuredContent) {
        setErrorText(errorTextFrom(result as never));
        setStatus("error");
        return;
      }
      setData(result.structuredContent as unknown as SalesData);
      setQuery(next);
      setStatus("ready");
    } catch (error) {
      if (id !== requestId.current) return;
      setErrorText(error instanceof Error ? error.message : "The sales data could not be loaded.");
      setStatus("error");
    }
  }, []);

  const change = (patch: Partial<Query>) => {
    const next = { ...query, ...patch };
    if (next.from_date && next.to_date && next.from_date > next.to_date) {
      setErrorText("The start date is after the end date.");
      setStatus("error");
      return;
    }
    void load(next);
  };

  const groupBy = (data?.group_by ?? query.group_by) as GroupBy;
  const config = GROUP_CONFIG[groupBy] ?? GROUP_CONFIG.month;
  const hasUnits = groupBy === "product";
  const activeMetric: Metric = metric === "units" && !hasUnits ? "revenue" : metric;
  const busy = status === "loading";

  // ----- Header (always visible, so the person can change the view even when empty) -----
  const header = (
    <div className="sc-head">
      <h2>{config.title}</h2>
      <div className="sc-controls" role="group" aria-label="Group sales by">
        {(Object.keys(GROUP_CONFIG) as GroupBy[]).map((key) => (
          <button
            key={key}
            type="button"
            className="sc-chip"
            aria-pressed={groupBy === key}
            disabled={busy}
            onClick={() => groupBy !== key && change({ group_by: key, limit: LIMIT_STEP })}
          >
            {GROUP_CONFIG[key].tab}
          </button>
        ))}
      </div>
    </div>
  );

  const filters = (
    <div className="sc-controls" style={{ marginTop: 16 }}>
      <label className="sc-field">
        Metric
        <select value={activeMetric} onChange={(e) => setMetric(e.target.value as Metric)}>
          <option value="revenue">{METRIC_LABEL.revenue}</option>
          <option value="orders">{METRIC_LABEL.orders}</option>
          {hasUnits && <option value="units">{METRIC_LABEL.units}</option>}
        </select>
      </label>
      <label className="sc-field">
        From
        <input
          type="date"
          value={query.from_date ?? ""}
          max={query.to_date || undefined}
          onChange={(e) => change({ from_date: e.target.value || undefined, limit: LIMIT_STEP })}
        />
      </label>
      <label className="sc-field">
        To
        <input
          type="date"
          value={query.to_date ?? ""}
          min={query.from_date || undefined}
          onChange={(e) => change({ to_date: e.target.value || undefined, limit: LIMIT_STEP })}
        />
      </label>
    </div>
  );

  // ----- First load -----
  if (!data && status !== "error") {
    return (
      <div className="sc">
        <style>{CSS}</style>
        <p className="sc-note" role="status">Loading sales…</p>
      </div>
    );
  }

  // Error before any data arrived.
  if (!data) {
    return (
      <div className="sc">
        <style>{CSS}</style>
        <p className="sc-error" role="alert">
          {errorText}
          <button type="button" className="sc-btn" onClick={() => void load(query)}>Try again</button>
        </p>
      </div>
    );
  }

  // ----- Data -----
  const money = makeMoney(locale, currency);
  const integer = new Intl.NumberFormat(locale);

  const labelOf = (g: SalesGroup): string => {
    const raw = g[config.label];
    if (typeof raw === "string" && raw) return groupBy === "month" ? formatMonth(raw, locale) : raw;
    // Unknown grouping: use the first text field the row has.
    const first = Object.values(g).find((v) => typeof v === "string" && v);
    return (first as string | undefined) ?? "Unknown";
  };
  const subOf = (g: SalesGroup): string | null => {
    if (!config.sub) return null;
    const raw = g[config.sub];
    return typeof raw === "string" && raw ? `${config.subPrefix ?? ""}${raw}` : null;
  };
  const show = (value: number) => (activeMetric === "revenue" ? money.format(value) : integer.format(value));

  // Months stay in time order; products and customers are ranked by the chosen metric.
  const rows =
    groupBy === "month"
      ? data.groups
      : [...data.groups].sort((a, b) => metricValue(b, activeMetric) - metricValue(a, activeMetric));
  const max = Math.max(...rows.map((g) => metricValue(g, activeMetric)), 0);
  const canShowMore = data.groups.length < data.groups_total && query.limit < LIMIT_MAX;

  return (
    <div className="sc" aria-busy={busy}>
      <style>{CSS}</style>
      {header}
      {filters}

      <dl className="sc-stats">
        <div className="sc-stat">
          <dt>Total revenue</dt>
          <dd>{money.format(data.totals.revenue)}</dd>
        </div>
        <div className="sc-stat">
          <dt>Orders</dt>
          <dd>{integer.format(data.totals.orders)}</dd>
        </div>
        {data.totals.average_order_value !== null && (
          <div className="sc-stat">
            <dt>Average order</dt>
            <dd>{money.format(data.totals.average_order_value)}</dd>
          </div>
        )}
      </dl>

      {status === "error" && (
        <p className="sc-error" role="alert">
          {errorText}
          <button type="button" className="sc-btn" onClick={() => void load(query)}>Try again</button>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="sc-note">No sales match these filters. Try a wider date range.</p>
      ) : (
        <ul className="sc-rows" data-busy={busy}>
          {rows.map((g, i) => {
            const value = metricValue(g, activeMetric);
            const width = max > 0 ? Math.max((value / max) * 100, MIN_BAR_PERCENT) : 0;
            const sub = subOf(g);
            const share =
              activeMetric === "revenue" && data.totals.revenue > 0
                ? `${((g.revenue / data.totals.revenue) * 100).toFixed(1)}% of total`
                : null;
            const detail = [
              activeMetric !== "orders" ? `${integer.format(g.orders)} ${g.orders === 1 ? "order" : "orders"}` : null,
              activeMetric !== "units" && g.units !== undefined ? `${integer.format(g.units)} units` : null,
              share,
            ]
              .filter(Boolean)
              .join(", ");

            return (
              <li key={`${labelOf(g)}-${i}`}>
                <div className="sc-row-top">
                  <div className="sc-label">
                    <b title={labelOf(g)}>{labelOf(g)}</b>
                    {sub && <span className="sc-sub">{sub}</span>}
                  </div>
                  <div className="sc-value">
                    {show(value)}
                    {detail && <small>{detail}</small>}
                  </div>
                </div>
                <div
                  className="sc-track"
                  role="img"
                  aria-label={`${labelOf(g)}: ${show(value)}`}
                >
                  <div className="sc-fill" style={{ width: `${width}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="sc-foot">
        <span role="status">
          Showing {data.groups.length} of {data.groups_total}
          {data.groups_total === 1 ? " group" : " groups"}
          {busy ? " · updating…" : ""}
        </span>
        {canShowMore && (
          <button
            type="button"
            className="sc-btn"
            disabled={busy}
            onClick={() => change({ limit: Math.min(query.limit + LIMIT_STEP, LIMIT_MAX) })}
          >
            Show more
          </button>
        )}
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<SalesChartWidget />);
}