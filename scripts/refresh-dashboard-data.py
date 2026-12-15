import argparse
import csv
import io
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SHANGHAI = timezone(timedelta(hours=8))
LIMIT = 60000
DATASETS = {
    "withdrawal": (
        "xb904dccda30f4b37bdde470",
        "credit_pass_date",
        ("credit_pass_customer_cnt", "t0_withdraw_numerator", "t0_withdraw_denominator",
         "t7_withdraw_numerator", "t7_withdraw_denominator", "credit_pass_limit_amt_sum",
         "t0_withdraw_utilization_numerator", "t0_withdraw_utilization_denominator",
         "t0_loan_amt_sum", "t0_loan_customer_cnt"),
    ),
    "fpd": (
        "xcdf56cdcf3204513a04e131",
        "loan_date",
        ("loan_order_cnt", "loan_customer_cnt", "loan_amt_sum", "credit_limit_sum",
         *(f"{window}_{field}" for window in ("fpd0", "fpd10") for field in
           ("numerator", "denominator", "amt_numerator", "amt_denominator"))),
    ),
    "approval": (
        "f4ab9dbd6b82d4c519f39cd4", "withdrawal_apply_date",
        ("withdrawal_pass_numerator", "withdrawal_pass_denominator"),
    ),
    "registration": (
        "cf367ee4751eb4a07a1052cb",
        "reg_date",
        ("registration_customer_cnt", "t0_submit_numerator", "t0_submit_denominator",
         "t0_credit_pass_customer_cnt", "t7_submit_numerator", "t7_submit_denominator"),
    ),
}


DATASETS["fpd_rated"] = ("o6791dc000ff547a0ac4d823", *DATASETS["fpd"][1:])


def guancli(*args):
    result = subprocess.run(
        ["guancli", "--profile", "default", "ds", *args],
        capture_output=True, encoding="utf-8", timeout=90, check=False,
    )
    if result.returncode:
        raise ValueError(f"GuanCLI {args[0]} {args[1]} 失败（退出码 {result.returncode}）")
    return result.stdout


def inspect(csv_text, name, expected_rows=None, expected_date=None):
    _, date_key, fields = DATASETS[name]
    parsed = csv.DictReader(io.StringIO(csv_text.removeprefix("\ufeff")))
    required = {date_key, *fields, "platform", "media"}
    if name == "registration":
        required.update({"campaign", "applist_v8", "applist_bucket"})
    elif name == "approval":
        required.update({"credit_type", "product", "risk_level", "marketing_grade",
                         "credit_limit_bucket", "is_t0_credit_pass"})
    else:
        required.update({"credit_type", "product", "risk_level", "app_version"})
        required.update({"loan_type", "loan_utilization_bucket"} if name in {"fpd", "fpd_rated"} else
                        {"is_t0_registration", "credit_limit_bucket", "t0_utilization_bucket", "marketing_grade"})
    if name == "fpd_rated":
        required.add("marketing_grade")
    missing = required.difference(parsed.fieldnames or ())
    if missing:
        raise ValueError(f"{name} 缺少字段 {', '.join(sorted(missing))}")

    daily = defaultdict(Counter)
    dates = set()
    for count, row in enumerate(parsed, 1):
        if None in row or None in row.values():
            raise ValueError(f"{name} 第 {count} 行字段错位")
        day = date.fromisoformat(row[date_key])
        dates.add(day)
        if name == "withdrawal" and row["marketing_grade"] not in {"A", "B", "C", "FF", "未评级"}:
            raise ValueError(f"withdrawal {day} 营销评级无效")
        try:
            values = {field: Decimal(row[field]) for field in fields}
        except ArithmeticError as exc:
            raise ValueError(f"{name} {day} 存在空值或无效数值") from exc
        if any(not value.is_finite() or value < 0 for value in values.values()):
            raise ValueError(f"{name} {day} 存在无效数值")
        if name == "approval" and not (0 <= values["withdrawal_pass_numerator"] <= values["withdrawal_pass_denominator"]):
            raise ValueError(f"approval {day} 通过订单分子分母不一致")
        if name == "registration":
            total = values["registration_customer_cnt"]
            if not (0 < total == values["t0_submit_denominator"]
                    and values["t0_credit_pass_customer_cnt"] <= values["t0_submit_numerator"] <= total
                    and values["t7_submit_numerator"] <= values["t7_submit_denominator"] <= total):
                raise ValueError(f"{name} {day} 注册、交单或授信通过分子分母不一致")
        if name not in {"fpd", "fpd_rated"} or row["loan_type"] in {"首借", "01_首笔放款"}:
            daily[day].update(values)

    if not dates:
        raise ValueError(f"{name} 导出为空")
    if (name != "fpd_rated" and count >= LIMIT) or (expected_rows is not None and count != expected_rows):
        raise ValueError(f"{name} 行数 {count:,} 与预期 {expected_rows} 不符或达到导出上限")
    if expected_date is not None and max(dates) != expected_date:
        raise ValueError(f"{name} 最新业务日 {max(dates)}，预期 {expected_date}")
    start = expected_date or max(dates)
    source_month = (start + timedelta(days=1)).replace(day=1)
    first_month = (source_month - timedelta(days=1)).replace(day=1)
    first_month = (first_month - timedelta(days=1)).replace(day=1)
    days = {first_month + timedelta(days=i) for i in range((start - first_month).days + 1)}
    if (not days.issubset(dates) if name == "fpd_rated" else days != dates) or days.difference(daily):
        missing_days = sorted(days.difference(daily))
        raise ValueError(f"{name} 业务日覆盖异常，缺少日期 {', '.join(map(str, missing_days))}")

    for day, metrics in daily.items():
        if name == "withdrawal":
            total = metrics["credit_pass_customer_cnt"]
            if not (0 <= metrics["t0_withdraw_numerator"] <= metrics["t0_withdraw_denominator"] == total
                    and 0 <= metrics["t7_withdraw_numerator"] <= metrics["t7_withdraw_denominator"] <= total
                    and total > 0):
                raise ValueError(f"{name} {day} 提现分子分母不一致")
        elif name in {"fpd", "fpd_rated"}:
            for window in ("fpd0", "fpd10"):
                if not (0 <= metrics[f"{window}_numerator"] <= metrics[f"{window}_denominator"] <= metrics["loan_order_cnt"]
                        and 0 <= metrics[f"{window}_amt_numerator"] <= metrics[f"{window}_amt_denominator"]
                        and metrics["loan_order_cnt"] > 0):
                    raise ValueError(f"{name} {day} {window} 分子分母不一致")
    return daily


def compare(label, daily, dates, numerator, denominator):
    if len(dates) < 2:
        raise ValueError(f"{label} 缺少前一可比日期")
    newest, previous = dates[:2]
    values = [(day, daily[day][numerator], daily[day][denominator]) for day in (newest, previous)]
    first, second = (n / d * 100 for _, n, d in values)
    detail = [f"{day} {n:,.0f}/{d:,.0f} = {value:.1f}%" for (day, n, d), value in zip(values, (first, second))]
    return f"- {label} · {detail[0]}，前一可比日 {detail[1]}，变化 {first - second:+.1f} 个百分点"


def report(datasets):
    withdrawal, fpd = datasets["withdrawal"], datasets["fpd"]
    latest = max(withdrawal)
    if latest != max(fpd):
        raise ValueError("两份数据集的最新业务日不一致")
    t7_dates = sorted((day for day, row in withdrawal.items()
                       if day <= latest - timedelta(days=7)
                       and row["t7_withdraw_denominator"] == row["credit_pass_customer_cnt"]), reverse=True)
    if len(t7_dates) < 2 or t7_dates[0] - t7_dates[1] != timedelta(days=1):
        raise ValueError("T7 缺少连续两个整日成熟的客户日期")
    yield compare("T0 提现发起率", withdrawal, (latest, latest - timedelta(days=1)),
                  "t0_withdraw_numerator", "t0_withdraw_denominator")
    yield compare("T7 提现发起率", withdrawal, t7_dates, "t7_withdraw_numerator", "t7_withdraw_denominator")
    yield f"- {t7_dates[0] + timedelta(days=1)} 至 {latest} 的 T7 客群尚未整日成熟"
    for window in ("fpd0", "fpd10"):
        mature = sorted((day for day, row in fpd.items() if
                         row[f"{window}_denominator"] > 0
                         and row[f"{window}_amt_denominator"] > 0), reverse=True)
        if len(mature) < 2 or mature[0] - mature[1] != timedelta(days=1):
            raise ValueError(f"首借 {window.upper()} 缺少连续两个有成熟订单的日期")
        yield compare(f"首借 {window.upper()} 金额（IDR）", fpd, mature,
                      f"{window}_amt_numerator", f"{window}_amt_denominator")
        yield compare(f"首借 {window.upper()} 订单", fpd, mature, f"{window}_numerator", f"{window}_denominator")
    registration = datasets["registration"]
    reg_latest = max(registration)
    if registration.keys() != withdrawal.keys():
        raise ValueError("注册交单与提现申请的业务日期范围不一致")
    reg_t7_dates = sorted((day for day, row in registration.items()
                           if day <= reg_latest - timedelta(days=7)
                           and row["t7_submit_denominator"] == row["registration_customer_cnt"]),
                          reverse=True)
    if len(reg_t7_dates) < 2 or reg_t7_dates[0] - reg_t7_dates[1] != timedelta(days=1):
        raise ValueError("注册交单 T7 缺少连续两个整日成熟日期")
    reg = registration[reg_latest]
    yield f"- 昨日注册 {reg_latest} · {reg['registration_customer_cnt']:,}，T0 授信通过 {reg['t0_credit_pass_customer_cnt']:,}"
    yield compare("注册 T0 交单率", registration, (reg_latest, reg_latest - timedelta(days=1)),
                  "t0_submit_numerator", "t0_submit_denominator")
    yield compare("注册 T7 交单率", registration, reg_t7_dates, "t7_submit_numerator", "t7_submit_denominator")


def log_summary(message):
    print(message)
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(message + "\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-snapshot", action="store_true", help="Validate the checked-in CSV snapshot.")
    parser.add_argument(
        "--confirmed-early-refresh", action="store_true",
        help="Allow a newer same-day refresh after independently verifying that both sources finished by 09:25.",
    )
    options = parser.parse_args()
    today = datetime.now(SHANGHAI).date()
    yesterday = today - timedelta(days=1)
    cutoff = datetime.combine(today, time(9, 25), tzinfo=SHANGHAI)
    exports, datasets, source_times = {}, {}, []
    if options.check_snapshot:
        for name in DATASETS:
            datasets[name] = inspect((ROOT / "data" / f"{name}.csv").read_text(encoding="utf-8-sig"), name)
    else:
        metadata = {name: json.loads(guancli("get", dataset_id, "--raw"))["data"]
                    for name, (dataset_id, _, _) in DATASETS.items()}
        invalid = []
        for name, meta in metadata.items():
            recorded = meta.get("last_exec_end_time")
            finished = datetime.fromisoformat(recorded).astimezone(SHANGHAI) if recorded else None
            source_times.append(f"{meta['name']} {finished.isoformat() if finished else '更新时间缺失'}")
            if (meta["status"] != "FINISHED" or not finished or finished.date() != today
                    or (name in {"withdrawal", "fpd"} and finished > cutoff and not options.confirmed_early_refresh)):
                invalid.append(name)
        log_summary(" · ".join(source_times))
        if invalid:
            cutoff_label = "今日注册交单或订单通过数据未更新，或提现/FPD 在北京时间 09:25 前未完成更新"
            raise ValueError(cutoff_label + " · " + ", ".join(invalid))
        if options.confirmed_early_refresh:
            log_summary("手动复核已确认两份数据集在北京时间 09:25 前完成更新，本次读取当天最新快照。")
        for name, (dataset_id, _, _) in DATASETS.items():
            if name == "fpd_rated":
                first = guancli("preview", dataset_id, "--sort-asc", "loan_date",
                                "--columns", "loan_date", "--limit", "1", "-f", "csv")
                earliest = date.fromisoformat(next(csv.DictReader(io.StringIO(first)))["loan_date"])
                month = earliest.replace(day=1)
                parts = []
                while month < today:
                    next_index = month.year * 12 + month.month - 1 + 3
                    next_month = date(next_index // 12, next_index % 12 + 1, 1)
                    part = guancli("preview", dataset_id, "--limit", str(LIMIT), "-f", "csv",
                                   "--filter", f"loan_date GE {month}",
                                   "--filter", f"loan_date LT {next_month}")
                    lines = part.splitlines()
                    if len(lines) - 1 >= LIMIT:
                        raise ValueError(f"FPD 营销评级 {month} 分月导出达到上限")
                    if parts and lines[0] != parts[0][0]:
                        raise ValueError("FPD 营销评级分月导出字段不一致")
                    parts.append(lines)
                    month = next_month
                exports[name] = "\n".join([*parts[0], *(line for part in parts[1:] for line in part[1:])]) + "\n"
            else:
                exports[name] = guancli("preview", dataset_id, "--limit", str(LIMIT), "-f", "csv")
            datasets[name] = inspect(exports[name], name, int(metadata[name]["rowCount"]), yesterday)
    rated = datasets["fpd_rated"]
    original = datasets["fpd"]
    fields = ("loan_order_cnt", *(field for field in DATASETS["fpd"][2] if field.startswith("fpd")))
    if not original.keys() <= rated.keys() or any(
        rated[day][field] != original[day][field] for day in original for field in fields
    ):
        raise ValueError("FPD 营销评级拆分与原数据集每日订单数或 FPD 分子分母不一致")
    readout = list(report(datasets))
    for name, csv_text in exports.items():
        (ROOT / "data" / f"{name}.csv").write_text(csv_text, encoding="utf-8")
    log_summary("\n".join([f"数据验证通过，业务日截至 {max(datasets['withdrawal'])}", "", *readout]))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.TimeoutExpired, ZeroDivisionError) as exc:
        log_summary(f"监控异常 · {exc}")
        sys.exit(1)
