import test from "node:test";
import assert from "node:assert/strict";
import {
  registrationMaturity,
  registrationPeriods,
  registrationSummary,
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
