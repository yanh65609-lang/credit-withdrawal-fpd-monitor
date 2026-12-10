import test from "node:test";
import assert from "node:assert/strict";
import {
  registrationMaturity,
  registrationPeriods,
  registrationSummary,
  registrationDistribution,
} from "../src/content/dashboard/registration-data.js";

function row(date, platform, registered, mature, t0, t7) {
  return {
    reg_date: date,
    platform,
    registration_customer_cnt: registered,
    t0_submit_denominator: registered,
    t0_submit_numerator: t0,
    t0_credit_pass_customer_cnt: 1,
    t7_submit_denominator: mature,
    t7_submit_numerator: t7,
  };
}

test("registration distribution retains immature periods and divides by each visible period total", () => {
  const source = [row("2026-12-04", "Android", 8, 0, 3, 0),
    row("2026-12-04", "iOS", 2, 0, 1, 0), row("2026-11-27", "Android", 5, 5, 2, 4)];
  const maturity = registrationMaturity(source, "week", "all");
  const result = registrationDistribution(registrationPeriods(source, "week", "platform", maturity.incompletePeriods));
  const latest = result.filter(row => row.period === "2026-12-04");
  assert.equal(latest.length, 2);
  assert.deepEqual(latest.map(row => row.registration_share), [0.8, 0.2]);
  assert.ok(latest.every(row => row.period_total === 10 && row.t7SubmitRate === null));
  assert.equal(result.find(row => row.period === "2026-11-27").registration_share, 1);
});

test("registration breakdowns share observed combinations and aggregate their underlying counts", () => {
  const source = [
    { ...row("2026-12-04", "Android", 1, 1, 1, 1), media: "Google" },
    { ...row("2026-12-05", "Android", 9, 9, 2, 3), media: "Google" },
    { ...row("2026-12-05", "iOS", 4, 4, 3, 4), media: "ASA" },
  ];
  const { incompletePeriods } = registrationMaturity(source, "week", "all");
  const groups = registrationPeriods(source, "week", ["platform", "media"], incompletePeriods);
  assert.deepEqual(groups.map(group => group.segment), ["Android × Google", "iOS × ASA"]);
  assert.deepEqual(groups[0].segmentValues, ["Android", "Google"]);
  assert.equal(groups[0].t0SubmitRate, 3 / 10);
  assert.equal(groups[0].t7SubmitRate, 4 / 10);
  assert.deepEqual(registrationDistribution(groups).map(group => group.registration_share), [10 / 14, 4 / 14]);
  const [overall] = registrationPeriods(source, "week", [], incompletePeriods);
  assert.equal(overall.t0SubmitRate, 6 / 14);
});

test("T7 maturity uses all segments and every source date in the visible period", () => {
  const selected = row("2026-12-04", "Android", 4, 4, 2, 3);
  const source = [selected, row("2026-12-05", "iOS", 5, 2, 4, 2)];
  const wholeWeek = registrationMaturity(source, "week", "all");
  const [immatureWeek] = registrationPeriods([selected], "week", "platform", wholeWeek.incompletePeriods);
  assert.equal(immatureWeek.t0SubmitRate, 0.5);
  assert.equal(immatureWeek.t7SubmitRate, null);
  assert.equal(immatureWeek.t7Mature, false);

  const clippedWeek = registrationMaturity(source, "week", "2026-12-04..2026-12-04");
  const [matureWeek] = registrationPeriods([selected], "week", "platform", clippedWeek.incompletePeriods);
  assert.equal(matureWeek.t7SubmitRate, 0.75);
});

test("registration cards use the latest registration date and separately find the latest fully mature day", () => {
  const older = row("2026-12-01", "Android", 4, 4, 2, 3);
  const olderSecond = row("2026-12-01", "iOS", 6, 6, 2, 2);
  const partial = row("2026-12-02", "Android", 10, 10, 3, 6);
  const last = row("2026-12-03", "Android", 7, 0, 4, 0);
  const source = [older, olderSecond, partial, row("2026-12-02", "iOS", 5, 3, 4, 2), last];
  const summary = registrationSummary([older, olderSecond, partial, last], registrationMaturity(source, "day", "all"));
  assert.equal(summary.latest.registration_customer_cnt, 7);
  assert.equal(summary.latest.t0SubmitRate, 4 / 7);
  assert.equal(summary.t7Date, "2026-12-01");
  assert.equal(summary.t7.t7SubmitRate, 5 / 10);

  const historical = registrationMaturity(source, "day", "2026-12-01..2026-12-02");
  assert.equal(registrationSummary([partial, older], historical).latest, null);
});
