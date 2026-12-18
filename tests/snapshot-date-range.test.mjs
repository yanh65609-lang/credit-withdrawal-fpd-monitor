import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

test("dashboard FPD uses the original reporting dates even when rated history is wider", (t) => {
  const tempRoot = path.resolve(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tempRoot, "fpd-reporting-window-"));
  t.after(() => {
    assert.ok(root.startsWith(path.join(tempRoot, "fpd-reporting-window-")));
    fs.rmSync(root, { recursive: true, force: true });
  });

  for (const dir of ["data", "scripts", "src/content/dashboard"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const file of [
    "scripts/build-dashboard-snapshot.mjs",
    "src/content/dashboard/registration-data.js",
    "src/content/dashboard/period-granularity.js",
  ]) {
    fs.copyFileSync(new URL("../" + file, import.meta.url), path.join(root, file));
  }
  fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  const fixtures = {
    "fpd.csv": "loan_date,loan_type,loan_order_cnt\n2026-10-01,首借,3\n2026-12-17,首借,5\n",
    "fpd_rated.csv": [
      "loan_date,loan_type,loan_order_cnt,product,platform,marketing_grade",
      "2026-01-01,首借,1,CL_05,Android,A",
      "2026-10-01,首借,3,CL_05,Android,A",
      "2026-12-17,首借,5,CL_05,Android,B",
      "2026-12-17,复借,8,CL_05,Android,A",
      "2026-12-18,首借,2,CL_05,Android,A",
    ].join("\n") + "\n",
    "withdrawal.csv": "credit_pass_date,product,platform,marketing_grade\n2026-10-01,CL_05,Android,A\n2026-12-17,CL_05,Android,B\n",
    "approval.csv": "withdrawal_apply_date,product,platform,marketing_grade\n2026-12-17,CL_05,Android,B\n",
    "registration.csv": "reg_date,platform,applist_bucket\n2026-10-01,Android,B0[0.405-0.429)\n2026-12-17,Android,B0[0.405-0.429)\n",
  };
  for (const [name, content] of Object.entries(fixtures)) {
    fs.writeFileSync(path.join(root, "data", name), content);
  }

  execFileSync(process.execPath, [path.join(root, "scripts/build-dashboard-snapshot.mjs")]);
  const snapshot = JSON.parse(fs.readFileSync(path.join(root, "src/data.json"), "utf8"));
  assert.equal(snapshot.filters.find(filter => filter.id === "credit_pass_date").defaultValue, "2026-10-01..2026-12-17");
  const rows = snapshot.queries.loan_fpd_monitor.rows;
  assert.deepEqual(rows.map(row => row.loan_date), ["2026-10-01", "2026-12-17"]);
  assert.deepEqual(rows.map(row => row.loan_order_cnt), [3, 5]);
  assert.deepEqual(rows.map(row => row.marketing_grade), ["未评级", "B"]);
});

