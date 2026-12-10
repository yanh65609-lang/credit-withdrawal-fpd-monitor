import { periodKey } from "./period-granularity.js";

const countFields = [
  "registration_customer_cnt",
  "t0_submit_numerator",
  "t0_submit_denominator",
  "t0_credit_pass_customer_cnt",
  "t7_submit_numerator",
  "t7_submit_denominator",
];

export const registrationQueryId = "registration_monitor";
export const registrationFilterIds = ["reg_date", "registration_platform", "registration_media", "campaign", "registration_applist_bucket"];
export const registrationBucketOrder = [
  "B0[0.405-0.429)", "B1[0.429-0.433)", "B2[0.433-0.440)",
  "B3[0.440-0.449)", "B4[0.449-0.462]", "-8887", "未知",
];

function totalCounts(rows) {
  const totals = Object.fromEntries(countFields.map(field => [field, 0]));
  for (const row of rows) {
    for (const field of countFields) totals[field] += Number(row[field] ?? 0);
  }
  return totals;
}

export function registrationRates(rows, t7Mature) {
  const counts = totalCounts(rows);
  const t0Denominator = counts.t0_submit_denominator;
  const t7Denominator = counts.t7_submit_denominator;
  return {
    ...counts,
    t0SubmitRate: t0Denominator > 0 ? counts.t0_submit_numerator / t0Denominator : null,
    t7SubmitRate: t7Mature && t7Denominator > 0 ? counts.t7_submit_numerator / t7Denominator : null,
    t7Mature,
  };
}

function inDateScope(date, selection) {
  if (!selection || selection === "all") return true;
  const [start, end] = selection.split("..");
  return end ? start <= date && date <= end : date <= start;
}

export function registrationMaturity(rows, grain, dateSelection) {
  const daily = new Map();
  for (const row of rows) {
    const date = row.reg_date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) continue;
    const counts = daily.get(date) ?? { registered: 0, mature: 0 };
    counts.registered += Number(row.registration_customer_cnt ?? 0);
    counts.mature += Number(row.t7_submit_denominator ?? 0);
    daily.set(date, counts);
  }
  const dates = [...daily.keys()].sort();
  const completeDays = new Set(dates.filter(date => {
    const counts = daily.get(date);
    return counts.registered > 0 && counts.registered === counts.mature;
  }));
  const incompletePeriods = new Set(dates
    .filter(date => inDateScope(date, dateSelection) && !completeDays.has(date))
    .map(date => periodKey(date, grain)));
  const latestDate = dates.at(-1);
  return {
    completeDays,
    incompletePeriods,
    latestDate,
    includesLatestDate: latestDate != null && inDateScope(latestDate, dateSelection),
  };
}

export function registrationSummary(rows, { completeDays, latestDate, includesLatestDate }) {
  const latestRows = includesLatestDate ? rows.filter(row => row.reg_date === latestDate) : [];
  const t7Date = rows.reduce((latest, row) => completeDays.has(row.reg_date)
    && Number(row.t7_submit_denominator) > 0 && row.reg_date > latest ? row.reg_date : latest, "");
  const t7Rows = t7Date ? rows.filter(row => row.reg_date === t7Date) : [];
  return {
    latest: includesLatestDate ? registrationRates(latestRows, false) : null,
    latestRows,
    t7: t7Date ? registrationRates(t7Rows, true) : null,
    t7Date,
    t7Rows,
  };
}

export function registrationPeriods(rows, grain, dimension, incompletePeriods) {
  const dimensions = Array.isArray(dimension) ? dimension : dimension === "overall" ? [] : [dimension];
  const periods = new Map();
  for (const row of rows) {
    const period = periodKey(row.reg_date, grain);
    const segments = periods.get(period) ?? new Map();
    const values = dimensions.map(field => String(row[field] || "未知"));
    const segment = values.length ? values.join(" × ") : "整体";
    const group = segments.get(segment) ?? { values, entries: [] };
    group.entries.push(row);
    segments.set(segment, group);
    periods.set(period, segments);
  }
  return [...periods].sort(([a], [b]) => a.localeCompare(b)).flatMap(([period, segments]) =>
    [...segments].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([segment, { values, entries }]) => ({
      period,
      segment,
      segmentValues: values,
      ...registrationRates(entries, !incompletePeriods.has(period)),
    })));
}

export function registrationDistribution(rows) {
  const totals = new Map();
  for (const row of rows) {
    totals.set(row.period, (totals.get(row.period) ?? 0) + row.registration_customer_cnt);
  }
  return rows.map(row => ({
    ...row,
    registration_share: totals.get(row.period) > 0
      ? row.registration_customer_cnt / totals.get(row.period) : null,
    period_total: totals.get(row.period),
  }));
}
