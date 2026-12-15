WITH params AS (
    SELECT CAST(DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '2 month' AS TIMESTAMP) AS start_time,
           CAST(CURRENT_DATE AS TIMESTAMP) AS end_time
), credit_history_ranked AS (
    SELECT ca.id,
           ROW_NUMBER() OVER(PARTITION BY ca.user_id ORDER BY ca.created_time ASC,ca.id ASC) AS credit_rn
    FROM ods.ods_t_credit_apply_mif ca
), application_ranked AS (
    SELECT a.order_id, a.user_id, a.created_time AS application_time, a.state,
           ROW_NUMBER() OVER (
               PARTITION BY a.order_id ORDER BY a.created_time DESC, a.id DESC
           ) AS rn
    FROM dwd.dwd_t_payment_order_apply_new_df a
    CROSS JOIN params p
    WHERE a.created_time >= p.start_time AND a.created_time < p.end_time
      AND a.order_id IS NOT NULL
), first_application_in_range AS (
    SELECT order_id, user_id, application_time, state,
           ROW_NUMBER() OVER (
               PARTITION BY user_id ORDER BY application_time, order_id
           ) AS application_rn
    FROM application_ranked
    WHERE rn=1 AND user_id IS NOT NULL
      AND state NOT IN ('1','WAIT_SIGN_CONTRACT','DAILY_LOAN_LIMIT_REFUSE')
), prior_applicants AS (
    SELECT DISTINCT a.user_id
    FROM dwd.dwd_t_payment_order_apply_new_df a
    JOIN first_application_in_range f ON f.user_id=a.user_id AND f.application_rn=1
    CROSS JOIN params p
    WHERE a.created_time < p.start_time
      AND a.order_id IS NOT NULL
      AND a.state NOT IN ('1','WAIT_SIGN_CONTRACT','DAILY_LOAN_LIMIT_REFUSE')
), prior_borrowers AS (
    SELECT DISTINCT f.user_id
    FROM first_application_in_range f
    JOIN ods.ods_t_payment_order_mif po
      ON po.user_id=f.user_id AND po.created_time < f.application_time
     AND po.order_id::TEXT<>f.order_id::TEXT
     AND po.is_delete='N'
    WHERE f.application_rn=1
), applications AS (
    SELECT f.order_id, f.user_id, f.application_time, f.state
    FROM first_application_in_range f
    LEFT JOIN prior_applicants a ON a.user_id=f.user_id
    LEFT JOIN prior_borrowers b ON b.user_id=f.user_id
    WHERE f.application_rn=1 AND a.user_id IS NULL AND b.user_id IS NULL
), credit_base AS (
    SELECT ca.id,ca.user_id,ca.apply_id,ca.pass_time AS credit_pass_time,CAST(ca.pass_time AS DATE) AS credit_pass_date,
           CAST(ca.loan_amt AS NUMERIC(38,6)) AS credit_limit,
           CASE WHEN chr.credit_rn=1 THEN '01_首次授信' ELSE '02_非首次授信' END AS credit_type,
           CASE WHEN ca.credit_level IN ('RG1','L1') THEN 'RG1' WHEN ca.credit_level IN ('RG2','L2') THEN 'RG2'
                WHEN ca.credit_level IN ('RG3','L3') THEN 'RG3' WHEN ca.credit_level IN ('RG4','L4-1') THEN 'RG4'
                WHEN ca.credit_level IN ('RG4-2','L4-2') THEN 'RG4-2' WHEN ca.credit_level IN ('RG5','L5') THEN 'RG5'
                ELSE COALESCE(NULLIF(TRIM(ca.credit_level),''),'UNKNOWN') END AS risk_level,
           COALESCE(NULLIF(TRIM(ca.sub_product_type),''),'UNKNOWN') AS product
    FROM ods.ods_t_credit_apply_mif ca
    JOIN credit_history_ranked chr ON chr.id=ca.id
    JOIN (SELECT DISTINCT user_id FROM applications) u ON u.user_id=ca.user_id
    WHERE ca.state='06'
), attributed AS (
    SELECT a.*, cb.id AS credit_row_id,
           ROW_NUMBER() OVER (
               PARTITION BY a.order_id ORDER BY cb.credit_pass_time DESC NULLS LAST, cb.id DESC
           ) AS credit_match
    FROM applications a
    LEFT JOIN credit_base cb ON cb.user_id=a.user_id AND cb.credit_pass_time<=a.application_time
), matched_credit AS (
    SELECT cb.*
    FROM credit_base cb
    JOIN (SELECT DISTINCT credit_row_id FROM attributed WHERE credit_match=1) matched
      ON matched.credit_row_id=cb.id
), source_media AS (
    SELECT ci.user_id,MAX(NULLIF(TRIM(ci.media_source),'')) AS media_source
    FROM ods.ods_t_channel_info_mif ci
    JOIN (SELECT DISTINCT user_id FROM applications) u ON u.user_id::TEXT=ci.user_id::TEXT
    GROUP BY ci.user_id
), h5_agency_ranked AS (
    SELECT ci.user_id,LOWER(NULLIF(TRIM(ci.agency),'')) AS agency,
           ROW_NUMBER() OVER(PARTITION BY ci.user_id ORDER BY ci.created_time DESC,ci.id DESC) AS rn
    FROM ods.ods_t_channel_info_mif ci
    JOIN source_media sm ON sm.user_id::TEXT=ci.user_id::TEXT AND LOWER(sm.media_source)='h5_landing'
    WHERE LOWER(TRIM(ci.media_source))='h5_landing'
), media_dim AS (
    SELECT sm.user_id,
      CASE WHEN LOWER(sm.media_source)='rupiahcepat' THEN '摩比'
           WHEN LOWER(sm.media_source)='h5_landing' AND h.agency='bingjian' THEN '冰鉴'
           WHEN LOWER(sm.media_source)='h5_landing' AND h.agency='ruixiaoyun' THEN '瑞小云'
           WHEN sm.media_source IS NULL THEN '空值'
           WHEN LOWER(sm.media_source) LIKE '%facebook%' THEN 'Facebook'
           WHEN LOWER(sm.media_source) LIKE '%organic%' THEN 'Organic'
           WHEN LOWER(sm.media_source) LIKE '%google%' THEN 'Google'
           WHEN LOWER(sm.media_source) LIKE '%tiktok%' THEN 'Tiktok'
           WHEN LOWER(sm.media_source) LIKE '%apple%' THEN 'ASA'
           ELSE '其他' END AS media
    FROM source_media sm
    LEFT JOIN h5_agency_ranked h ON h.user_id::TEXT=sm.user_id::TEXT AND h.rn=1
), platform_dim AS (
    SELECT p.user_id,CASE WHEN LOWER(TRIM(MAX(p.platform)))='android' THEN 'Android'
      WHEN LOWER(TRIM(MAX(p.platform)))='ios' THEN 'iOS' ELSE '未知' END AS platform
    FROM dwd.dwd_t_user_platform_map_hf p JOIN (SELECT DISTINCT user_id FROM applications) u ON u.user_id=p.user_id GROUP BY p.user_id
), marketing_grade_platform_ranked AS (
    SELECT cb.id,
           LOWER(TRIM(d.platform)) AS platform,
           ROW_NUMBER() OVER (PARTITION BY cb.id ORDER BY d.created_time DESC, d.id DESC) AS rn
    FROM matched_credit cb
    JOIN ods.ods_t_device_info_mif d
      ON d.user_id=cb.user_id AND d.created_time<=cb.credit_pass_time
     AND NULLIF(TRIM(d.platform),'') IS NOT NULL
    WHERE cb.credit_pass_date>=DATE '2026-11-26'
), marketing_grade_ranked AS (
    SELECT cb.id,
           NULLIF(UPPER(TRIM(r.rule_result)), '') AS marketing_grade,
           ROW_NUMBER() OVER (
               PARTITION BY cb.id
               ORDER BY r.rule_set_time DESC, r.log_id DESC NULLS LAST,
                        r.etl_dt DESC NULLS LAST, r.rule_result DESC NULLS LAST
           ) AS rn
    FROM matched_credit cb
    JOIN marketing_grade_platform_ranked mp ON mp.id=cb.id AND mp.rn=1
      AND ((mp.platform IN ('ios','iphone') AND cb.credit_pass_date>=DATE '2026-11-26')
        OR (mp.platform='android' AND cb.credit_pass_date>=DATE '2026-12-04'))
    JOIN dwd.dwd_t_idn_indonesia_kreditok_ruleset_run_log_p0_wide_hf r
      ON r.uid=cb.user_id AND r.biz_no::TEXT=cb.apply_id::TEXT
     AND r.step='grant'
     AND r.ru_nm=CASE WHEN mp.platform='android' THEN '*mktGroup'
                      WHEN mp.platform IN ('ios','iphone') THEN '*limitGroup' END
     AND r.rule_set_time<=cb.credit_pass_time
    WHERE r.ru_nm IN ('*mktGroup','*limitGroup')
), detail AS (
    SELECT CAST(a.application_time AS DATE) AS withdrawal_apply_date,
           COALESCE(cb.credit_type,'未知') AS credit_type,
           COALESCE(cb.risk_level,'未知') AS risk_level,
           COALESCE(cb.product,'未知') AS product,
           COALESCE(pd.platform,'未知') AS platform,
           COALESCE(md.media,'空值') AS media,
           CASE WHEN cb.credit_pass_date IS NULL THEN '03_授信日期缺失'
                WHEN cb.credit_pass_date=CAST(a.application_time AS DATE) THEN '01_是'
                ELSE '02_否' END AS is_t0_credit_pass,
           CASE WHEN cb.credit_pass_date IS NULL OR mg.marketing_grade IS NULL THEN '未评级'
                WHEN mg.marketing_grade IN ('A','B','C') THEN mg.marketing_grade
                ELSE 'FF' END AS marketing_grade,
           CASE WHEN cb.credit_limit IS NULL OR cb.credit_limit=0 THEN '00_无额度/异常'
                WHEN cb.credit_limit=300000 THEN '01_30万' WHEN cb.credit_limit=400000 THEN '02_40万'
                WHEN cb.credit_limit=500000 THEN '03_50万' WHEN cb.credit_limit=600000 THEN '04_60万'
                WHEN cb.credit_limit=800000 THEN '05_80万' WHEN cb.credit_limit=1000000 THEN '06_100万'
                WHEN cb.credit_limit=1200000 THEN '07_120万' WHEN cb.credit_limit=1500000 THEN '08_150万'
                WHEN cb.credit_limit=1800000 THEN '09_180万' WHEN cb.credit_limit>=2000000 THEN '10_200万及以上'
                ELSE '99_其他额度' END AS credit_limit_bucket,
           CASE WHEN a.state NOT IN ('2-2','WITHDRAW_DECISION','7','8','3-1','3-2') THEN 1 ELSE 0 END AS passed
    FROM attributed a
    LEFT JOIN matched_credit cb ON cb.id=a.credit_row_id
    LEFT JOIN platform_dim pd ON pd.user_id=a.user_id
    LEFT JOIN media_dim md ON md.user_id=a.user_id
    LEFT JOIN marketing_grade_ranked mg ON mg.id=cb.id AND mg.rn=1
    WHERE a.credit_match=1
)
SELECT withdrawal_apply_date, credit_type, risk_level, product, platform, media,
       is_t0_credit_pass, marketing_grade, credit_limit_bucket,
       SUM(passed) AS withdrawal_pass_numerator,
       COUNT(*) AS withdrawal_pass_denominator
FROM detail
GROUP BY withdrawal_apply_date, credit_type, risk_level, product, platform, media,
         is_t0_credit_pass, marketing_grade, credit_limit_bucket
ORDER BY withdrawal_apply_date;
