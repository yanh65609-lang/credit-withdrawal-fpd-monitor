import React, { useMemo, useState } from "react";
import { DataTable, MetricCard } from "../../data-app-public.jsx";
import { fixedDimensionOrder } from "./dimension-order.js";
import { displayPeriod } from "./period-granularity.js";
import {
  registrationBucketOrder,
  registrationDistribution,
  registrationMaturity,
  registrationPeriods,
  registrationQueryId,
  registrationSummary,
} from "./registration-data.js";

const q = registrationQueryId;
const dimensions = [
  { value: "overall", label: "整体" },
  { value: "platform", label: "平台" },
  { value: "media", label: "媒体" },
  { value: "applist_v8", label: "AppList V8" },
  { value: "applist_bucket", label: "AppList 分数桶" },
];
const appListNote = "AppList V8 取注册后至当日结束，各环节中最早一条有效全量均分。";
const wholePeriodNote = "T7 仅统计筛选范围内所有注册日均已整日成熟的周期。";
const dimensionOrders = {
  applist_v8: ["有有效分", "无有效分"],
  applist_bucket: registrationBucketOrder,
};
const metrics = [
  { rate: "t0SubmitRate", title: "T0交单率", numerator: "t0_submit_numerator", denominator: "t0_submit_denominator", color: "#00a0bf" },
  { rate: "t7SubmitRate", title: "T7交单率", numerator: "t7_submit_numerator", denominator: "t7_submit_denominator", color: "#d78700" },
];
const number = value => value == null ? "—" : value.toLocaleString("en-US");
const percent = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const ratioText = (row, metric) => `${number(row?.[metric.numerator])}/${number(row?.[metric.denominator])}`;

function RegistrationTable({ rows, shownMetrics, dimension, title, copyText }) {
  const [copied, setCopied] = useState(false);
  const columns = [
    { field: "period", label: "统计周期" },
    ...(dimension !== "overall" ? [{ field: "segment", label: "分组" }] : []),
    ...shownMetrics.flatMap(metric => [
      { field: metric.rate, label: metric.title },
      { field: metric.numerator, label: `${metric.title.slice(0, 2)}交单客户数` },
      { field: metric.denominator, label: `${metric.title.slice(0, 2)}注册客户数` },
    ]),
    ...(shownMetrics.includes(metrics[1]) ? [{ field: "t7Status", label: "T7成熟状态" }] : []),
  ];
  const displayRows = [...rows].reverse().map(row => {
    const display = {
      ...row,
      period: displayPeriod(row.period),
      rowId: `${row.period}:${row.segment}`,
      t7Status: row.t7Mature ? "已成熟" : "未整期成熟",
      t7_submit_numerator: row.t7Mature ? row.t7_submit_numerator : null,
      t7_submit_denominator: row.t7Mature ? row.t7_submit_denominator : null,
    };
    for (const metric of shownMetrics) display[metric.rate] = percent(row[metric.rate]);
    return display;
  });
  const copy = async () => {
    const lines = [columns.map(column => column.label),
      ...displayRows.map(row => columns.map(column => row[column.field] ?? "—"))];
    try {
      await copyText(lines.map(line => line.join("\t")).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return <div className="chart-table-panel">
    <DataTable rows={displayRows} columns={columns} rowKey="rowId" caption={`${title}表格`}
      compactNumbers={false} searchable={displayRows.length > 8}
      toolbarControls={<button type="button" className="chart-table-copy-button" onClick={copy}>{copied ? "已复制" : "复制表格"}</button>} />
  </div>;
}

function RegistrationTooltip({ active, label, payload = [], rows, shownMetrics, grouped }) {
  if (!active || !payload.length) return null;
  const entries = payload.filter(entry => entry.value != null);
  if (!entries.length) return null;
  const visibleRows = rows.filter(row => row.label === label);
  return <div className="chart-tooltip dashboard-rate-tooltip">
    <strong>{String(label ?? "").replace(/\u2060/g, "")}</strong>
    {entries.map(entry => {
      const key = String(entry.dataKey ?? entry.name);
      const metric = grouped ? shownMetrics[0] : shownMetrics.find(item => `${item.rate} (%)` === key);
      if (!metric) return null;
      const row = grouped ? visibleRows.find(item => item.segment === key) : visibleRows[0];
      const name = grouped ? row?.segment ?? key : metric.title;
      const color = entry.color ?? metric.color;
      return <span key={key}>
        <i style={{ color, background: color }} />
        <span className="dashboard-rate-tooltip-label">{name}</span>
        <b>{`${Number(entry.value).toFixed(1)}%`}{row && <small>{ratioText(row, metric)}</small>}</b>
      </span>;
    })}
  </div>;
}

function RegistrationTrend({ id, title, rows, sourceRows, shownMetrics, dimension, chartProps, EvidenceChart, copyText }) {
  const grouped = dimension !== "overall";
  const showT0Heatmap = grouped && shownMetrics[0] === metrics[0];
  const fields = shownMetrics.map(metric => metric.rate);
  const labels = Object.fromEntries(shownMetrics.map(metric => [metric.rate, metric.title]));
  const colors = Object.fromEntries(shownMetrics.map(metric => [`${metric.rate} (%)`, metric.color]));
  const order = dimensionOrders[dimension] ?? [];
  const plotRows = rows.map(row => ({ ...row, label: `${displayPeriod(row.period)}\u2060` }));
  const description = [
    shownMetrics.includes(metrics[1]) ? wholePeriodNote : "",
    dimension.startsWith("applist_") ? appListNote : "",
  ].filter(Boolean).join(" ");
  const spec = {
    type: "line",
    x: "label",
    y: fields[0],
    ...(grouped
      ? { series: "segment", tooltipOrder: fixedDimensionOrder(rows.map(row => row.segment), order) }
      : { fields, legend: { labels }, colors }),
    yLabel: grouped ? shownMetrics[0].title : "交单率",
  };
  return <EvidenceChart id={id} queryId={q} title={title} description={description || undefined}
    spec={spec} rows={plotRows} sourceRows={sourceRows} height={340}
    rowHeatScale={showT0Heatmap}
    chartOptions={{ tooltipContent: props => <RegistrationTooltip {...props} rows={plotRows} shownMetrics={shownMetrics} grouped={grouped} /> }}
    renderTable={showT0Heatmap ? undefined : () => <RegistrationTable key={dimension} rows={rows} shownMetrics={shownMetrics}
      dimension={dimension} title={title} copyText={copyText} />}
    {...chartProps(id)} />;
}

function RegistrationDistribution({ rows, sourceRows, dimension, chartProps, EvidenceChart, copyText }) {
  const [copied, setCopied] = useState(false);
  const title = "各分组注册人数分布";
  const columns = [
    { field: "period", label: "统计周期" },
    { field: "segment", label: "分组" },
    { field: "registration_customer_cnt", label: "注册人数" },
    { field: "share", label: "人数占比" },
    { field: "period_total", label: "本期总人数" },
  ];
  const displayRows = registrationDistribution(rows)
    .sort((a, b) => b.period.localeCompare(a.period) || a.segment.localeCompare(b.segment, undefined, { numeric: true }))
    .map(row => ({ ...row, period: displayPeriod(row.period),
      rowId: `${row.period}:${row.segment}`, share: percent(row.registration_share),
      label: `${displayPeriod(row.period)}\u2060` }));
  const order = fixedDimensionOrder(rows.map(row => row.segment), dimensionOrders[dimension] ?? []);
  const copy = async () => {
    try {
      await copyText([columns.map(column => column.label),
        ...displayRows.map(row => columns.map(column => row[column.field] ?? "—"))]
        .map(line => line.join("\t")).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { setCopied(false); }
  };
  return <EvidenceChart id="registration-t7-trend" queryId={q} title={title}
    description="按当前筛选统计各组注册人数；人数占比为该组人数除以本期总人数。"
    spec={{ type: "stackedBar", x: "label", y: "registration_customer_cnt", series: "segment",
      yLabel: "注册人数", tooltipOrder: order }}
    rows={[...displayRows].reverse()} sourceRows={sourceRows} height={340}
    renderTable={() => <div className="chart-table-panel">
      <DataTable rows={displayRows} columns={columns} rowKey="rowId" caption={title}
        compactNumbers={false} searchable={displayRows.length > 8}
        toolbarControls={<button type="button" className="chart-table-copy-button" onClick={copy}>
          {copied ? "已复制" : "复制表格"}
        </button>} />
    </div>}
    {...chartProps("registration-t7-trend")} />;
}

export function RegistrationMonitor({
  sourceRows, rows, grain, dateSelection, chartProps, EvidenceChart, TrendDimensionSelector, copyText,
}) {
  const [dimension, setDimension] = useState("overall");
  const maturity = useMemo(() => registrationMaturity(sourceRows, grain, dateSelection), [sourceRows, grain, dateSelection]);
  const summary = useMemo(() => registrationSummary(rows, maturity), [rows, maturity]);
  const trendRows = useMemo(() => registrationPeriods(rows, grain, dimension, maturity.incompletePeriods),
    [rows, grain, dimension, maturity]);
  const { latest, latestRows, t7, t7Rows, t7Date } = summary;
  const latestNote = latest ? maturity.latestDate : "当前日期范围未包含最新注册日";
  const kpis = [
    { id: "registration-count", title: "昨日注册量", value: number(latest?.registration_customer_cnt), note: latestNote, rows: latestRows },
    { id: "registration-t0-submit", title: "T0交单率", value: percent(latest?.t0SubmitRate),
      note: latest ? `${latestNote} · ${ratioText(latest, metrics[0])}` : latestNote, rows: latestRows },
    { id: "registration-t0-credit", title: "T0授信通过量", value: number(latest?.t0_credit_pass_customer_cnt), note: latestNote, rows: latestRows },
    { id: "registration-t7-submit", title: "T7交单率", value: percent(t7?.t7SubmitRate),
      note: t7 ? `最新成熟日 ${t7Date} · ${ratioText(t7, metrics[1])}` : "当前筛选没有成熟注册日", rows: t7Rows },
  ];
  const trends = dimension === "overall"
    ? [{ id: "registration-trend", title: "T0 / T7交单率趋势", shownMetrics: metrics }]
    : [metrics[0]].map(metric => ({
      id: metric === metrics[0] ? "registration-t0-trend" : "registration-t7-trend",
      title: `各分组${metric.title}趋势`,
      shownMetrics: [metric],
    }));
  const changeDimension = value => {
    for (const id of ["registration-t0-trend", "registration-t7-trend"]) {
      chartProps(id).onVisibleSeriesChange(undefined);
    }
    setDimension(value);
  };
  return <>
    <header className="monitor-hero">
      <h1>注册交单率</h1>
      <p>以注册日期统计。T0 观察注册后至当日结束，T7 观察注册后 7×24 小时。</p>
    </header>
    {rows.length > 0 ? <>
      <section className="metric-grid metric-grid--four">
        {kpis.map(({ id, title, value, note, rows: metricRows }) =>
          <MetricCard key={id} variant="card" id={id} queryId={q} title={title} value={value}
            description={note} sourceRows={metricRows} />)}
      </section>
      <section className="trend-section">
        <TrendDimensionSelector value={dimension} onChange={changeDimension} options={dimensions} />
        {trends.map(trend => <RegistrationTrend key={trend.id} {...trend} rows={trendRows}
          sourceRows={rows} dimension={dimension} chartProps={chartProps} EvidenceChart={EvidenceChart} copyText={copyText} />)}
        {dimension !== "overall" && <RegistrationDistribution rows={trendRows} sourceRows={rows}
          dimension={dimension} chartProps={chartProps} EvidenceChart={EvidenceChart} copyText={copyText} />}
      </section>
    </> : <p className="empty-state">当前筛选范围没有注册数据。</p>}
  </>;
}
