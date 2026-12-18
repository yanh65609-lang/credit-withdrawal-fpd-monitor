import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registrationBucketOrder } from '../src/content/dashboard/registration-data.js';
const withdrawalInput=fileURLToPath(new URL('../data/withdrawal.csv',import.meta.url)).replaceAll('\\','/');
const fpdInput=fileURLToPath(new URL('../data/fpd_rated.csv',import.meta.url)).replaceAll('\\','/');
const fpdWindowInput=fileURLToPath(new URL('../data/fpd.csv',import.meta.url)).replaceAll('\\','/');
const registrationInput=fileURLToPath(new URL('../data/registration.csv',import.meta.url)).replaceAll('\\','/');
const output=new URL('../withdrawal-fpd-snapshot.json',import.meta.url),appOutput=new URL('../src/data.json',import.meta.url);
function parseLine(line){const cells=[];let value='',quoted=false;for(let i=0;i<line.length;i+=1){const c=line[i];if(c==='"'){if(quoted&&line[i+1]==='"'){value+='"';i+=1;}else quoted=!quoted;}else if(c===','&&!quoted){cells.push(value);value='';}else value+=c;}cells.push(value);return cells;}
function readCsv(file){const [header,...lines]=fs.readFileSync(file,'utf8').trim().split(/\r?\n/),fields=parseLine(header);const numeric=new Set(fields.filter(f=>f.endsWith('_cnt')||f.endsWith('_numerator')||f.endsWith('_denominator')||f.endsWith('_sum')));return lines.filter(Boolean).map(line=>{const values=parseLine(line);return Object.fromEntries(fields.map((field,i)=>[field,numeric.has(field)?Number(values[i]||0):(values[i]??'')]))});}
function productGroup(code){if(['CL_01','CL_06'].includes(code))return'等本';if(['CL_07','CL_09'].includes(code))return'小等本';if(['CL_03','CL_04','CL_05'].includes(code))return'灵活产品';if(code==='CL_08')return'营销产品';return'其他产品';}
function gradeSinceLaunch(row,dateField){const platform=String(row.platform??'').trim().toLowerCase();const cutoff=platform==='ios'?'2026-11-26':platform==='android'?'2026-12-04':null;return {...row,marketing_grade:cutoff&&row[dateField]>=cutoff?row.marketing_grade:'未评级'};}
const approvalInput=fileURLToPath(new URL('../data/approval.csv',import.meta.url)).replaceAll('\\','/');
const approvalRows=readCsv(approvalInput).map(row=>({...gradeSinceLaunch(row,'withdrawal_apply_date'),credit_pass_date:row.withdrawal_apply_date,
  original_product:row.product,product:productGroup(row.product)}));
const withdrawalRows=readCsv(withdrawalInput).map(row=>({...gradeSinceLaunch(row,'credit_pass_date'),original_product:row.product,product:productGroup(row.product)})).sort((a,b)=>String(a.credit_pass_date).localeCompare(String(b.credit_pass_date)));
// The original FPD dataset defines the rolling three-natural-month reporting window.
const fpdReportDates = new Set(readCsv(fpdWindowInput).map(row => row.loan_date));
const fpdRows=readCsv(fpdInput)
  .filter(row => fpdReportDates.has(row.loan_date) && ['01_首笔放款','首借'].includes(row.loan_type))
  .map(row=>({...gradeSinceLaunch(row,'loan_date'),
  loan_type:row.loan_type==='01_首笔放款'?'首借':row.loan_type==='02_非首笔放款'?'复借':row.loan_type,
  original_product:row.product,
  product:productGroup(row.product),
  credit_pass_date:row.loan_date
})).sort((a,b)=>String(a.loan_date).localeCompare(String(b.loan_date)));
const registrationRows=readCsv(registrationInput)
  .map(row=>row.platform.trim().toUpperCase()==='UNKNOWN'?{...row,platform:'未知'}:row)
  .sort((a,b)=>a.reg_date.localeCompare(b.reg_date));
const registrationDates=[registrationRows[0].reg_date,registrationRows.at(-1).reg_date];
const dates=[...withdrawalRows.map(r=>r.credit_pass_date),...fpdRows.map(r=>r.loan_date)].sort();
const products=[...new Set([...withdrawalRows,...fpdRows].map(r=>r.product).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
const originalProducts=[...new Set([...withdrawalRows,...fpdRows].map(r=>r.original_product).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
const risks=[...new Set([...withdrawalRows,...fpdRows].map(r=>r.risk_level).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
const appVersions=[...new Set([...withdrawalRows,...fpdRows].map(r=>r.app_version).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
const observedBuckets=new Set(registrationRows.map(row=>row.applist_bucket));
const registrationBuckets=registrationBucketOrder.filter(bucket=>observedBuckets.has(bucket));
const filterRows=Array.from({length:Math.max(originalProducts.length,products.length,appVersions.length,risks.length,registrationBuckets.length)},(_,i)=>({
  original_product:originalProducts[i]??'',product:products[i]??'',app_version:appVersions[i]??'',
  risk_level:risks[i]??'',applist_bucket:registrationBuckets[i]??''
}));
const snapshot={id:'credit-withdrawal-fpd-monitor-clear-defaults-v1',surface:'dashboard',title:'授信后提现与FPD监控',generatedAt:new Date().toISOString(),status:'reviewed',buildStatus:'complete',
  dashboardNavigation:{legacyTabOrder:['withdrawal','fpd','registration'],defaultTabId:'withdrawal'},
  filters:[
  {id:'reg_date',label:'日期范围',field:'reg_date',mode:'through',defaultValue:registrationDates.join('..'),queryIds:['registration_monitor']},
  {id:'registration_platform',label:'平台',field:'platform',multiple:true,defaultValue:[],queryIds:['registration_monitor']},
  {id:'registration_media',label:'媒体渠道',field:'media',multiple:true,defaultValue:[],queryIds:['registration_monitor']},
  {id:'campaign',label:'Campaign',field:'campaign',multiple:true,searchable:true,defaultValue:[],queryIds:['registration_monitor']},
  {id:'registration_applist_bucket',label:'V8 分桶',field:'applist_bucket',multiple:true,defaultValue:[],queryIds:['filter_options','registration_monitor']},
  {id:'credit_pass_date',label:'日期范围',field:'credit_pass_date',mode:'through',defaultValue:`${dates[0]}..${dates.at(-1)}`},
  {id:'original_product',label:'原始产品',field:'original_product',multiple:true,defaultValue:[]},
  {id:'product',label:'产品',field:'product',multiple:true,defaultValue:[]},{id:'risk_level',label:'风险等级',field:'risk_level',multiple:true,defaultValue:[]},
  {id:'credit_type',label:'授信类型',field:'credit_type',multiple:true,defaultValue:[]},{id:'is_t0_registration',label:'是否T0注册',field:'is_t0_registration',multiple:true,defaultValue:[],queryIds:['withdrawal_monitor']},{id:'platform',label:'手机系统',field:'platform',multiple:true,defaultValue:[],queryIds:['withdrawal_monitor','withdrawal_approval','loan_fpd_monitor']},{id:'app_version',label:'App版本',field:'app_version',multiple:true,defaultValue:[]},
  {id:'media',label:'媒体渠道',field:'media',multiple:true,defaultValue:[],queryIds:['withdrawal_monitor','withdrawal_approval','loan_fpd_monitor']},
  {id:'marketing_grade',label:'营销评级',field:'marketing_grade',multiple:true,defaultValue:[],queryIds:['withdrawal_monitor','withdrawal_approval','loan_fpd_monitor']},
  {id:'loan_type',label:'首复借',field:'loan_type',multiple:true,defaultValue:[],queryIds:['loan_fpd_monitor']}],queries:{
  withdrawal_approval:{rows:approvalRows,source:{label:'新客首笔提现申请通过 · 观远每日聚合',files:[approvalInput],metricDefinitions:[]}},
  filter_options:{rows:filterRows,source:{label:'筛选项升序辅助维度',metricDefinitions:[]}},
  registration_monitor:{rows:registrationRows,source:{label:'注册交单率监控（T0/T7） · 观远每日聚合',files:[registrationInput],metricDefinitions:[
    {label:'昨日注册量',definition:'来自 ods_t_user_info_mif，按雅加达时间取昨日的有效注册客户，一人计一次。'},
    {label:'T0交单率',definition:'注册自然日内首笔申请满足投放大盘交单状态的客户数 / 当日注册客户数。'},
    {label:'T0授信通过量',definition:'首笔申请状态为 06，且实际授信通过时间落在注册自然日的客户数。'},
    {label:'T7交单率',definition:'满 7×24 小时的注册客户中，首笔申请在注册后 7×24 小时内且满足交单状态的客户数 / 同期已成熟注册客户数。'},
    {label:'AppList V8',definition:'按雅加达时间，取客户从注册到当日结束前各环节里最早一条有效全量均分。无有效分时保留无效分标记或归未知，区间之外依底表归 -8887。'}
  ]}},
  withdrawal_monitor:{rows:withdrawalRows,source:{label:'withdrawal.csv · 授信后提现每日聚合',files:[withdrawalInput],metricDefinitions:[
    {label:'T0/T7提现申请率',definition:'窗口内首笔提现申请客户数 / 授信通过客户数；T7仅成熟客群进入分母。'},
    {label:'营销评级',definition:'按授信申请号匹配该笔授信通过时的评级。iOS 自 2026/11/26、Android 自 2026/12/04 起展示；此前归未评级。提现页按授信通过日、FPD页按放款日判定生效日期；未匹配到评级的客户仍归未评级。'},
    {label:'T0额度使用率',definition:'T0第一笔提现申请金额 / 对应授信额度。'},
    {label:'授信通过客户人均授信额度',definition:'授信通过额度合计 / 授信通过客户数。'},
    {label:'T0提现申请客户人均授信额度',definition:'T0提现申请客户对应授信额度合计 / T0提现申请客户数。'},
    {label:'T0客户人均放款金额',definition:'仅统计ods.ods_t_payment_order_mif中is_delete=N的正式放款订单；实际放款金额合计 / 实际放款客户数。'},
    {label:'各授信额度分桶T0提现申请率',definition:'各授信额度档位T0提现申请客户数 / 对应授信通过客户数。'},
    {label:'授信通过客户额度分桶结构',definition:'各授信额度档位授信通过客户数 / 全部授信通过客户数，每期合计100%。'},
    {label:'各风险等级人均授信额度',definition:'各风险等级授信通过额度合计 / 对应授信通过客户数。'},
    {label:'T0额度使用率分桶占比',definition:'T0提现申请客户按申请金额除以授信额度划分为100%以下、100%及以上，汇总占比合计100%。'}]}},
  loan_fpd_monitor:{rows:fpdRows,source:{label:'fpd_rated.csv · 正式放款订单FPD每日聚合',files:[fpdInput,fpdWindowInput],metricDefinitions:[
    {label:'FPD0和FPD10订单逾期率',definition:'逾期订单数除以已到相应观察期的全部正式放款订单数。'},
    {label:'FPD0和FPD10金额逾期率',definition:'逾期订单loan_amt除以已到相应观察期订单loan_amt。'},
    {label:'放款额度使用率',definition:'正式放款loan_amt加总除以对应授信额度加总。'}]}}
}};
fs.writeFileSync(output,JSON.stringify(snapshot,null,2));fs.writeFileSync(appOutput,JSON.stringify(snapshot,null,2));
console.log(JSON.stringify({withdrawalRows:withdrawalRows.length,fpdRows:fpdRows.length,registrationRows:registrationRows.length,registrationDates,start:dates[0],end:dates.at(-1)},null,2));
