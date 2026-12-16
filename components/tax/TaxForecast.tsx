"use client";

import { useMemo, type Dispatch, type SetStateAction } from "react";
import type { Store } from "../../lib/types.ts";
import { DEFAULT_REGION, moneyFormatter } from "../../lib/region.ts";
import { months, reserveCapacity, taxComparison, type AmountKey, type CodingNotice, type TaxPlan } from "../../lib/tax/forecast.ts";
import { forecastYear, guidance, round, ruleVersion } from "../../lib/tax/planning-rules.ts";
import type { taxOverview } from "../../lib/tax/overview.ts";

const fmt=moneyFormatter(DEFAULT_REGION,true);
const money=(value?:number)=>value===undefined?"—":fmt.format(value);
const date=(iso:string)=>new Date(iso+"T12:00:00Z").toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
const checklist=["Final payslip for each job","P45 for leavers","P60 for continuing employment","Pension statements and relief method","P11D and payrolled benefits","Rental receipts, costs and loan interest","Interest, dividends, share awards and VCT certificates","Coding notices and earlier-year collections","HMRC payments, credits and coding out"];
type Props = {store:Store;setStore:Dispatch<SetStateAction<Store>>;view:ReturnType<typeof taxOverview>;surplus:number;today:string};

export default function TaxForecast({store,setStore,view,surplus,today}:Props) {
  const plan=store.taxPlans?.[forecastYear]??{};
  const {base:b,variant:v,withBonus,bonusNet,scenarioNet,pensionSaving,change}=useMemo(()=>taxComparison(store,today,view),[store,today,view]);
  const {tax,sa,funding:f,pension:p,assumptions:a}=b;
  const notices=Array.isArray(plan.notices)?plan.notices:[], checked=Array.isArray(plan.checked)?plan.checked:[];
  const scenarioReady=b.canEstimateBalance && v.pension.reliefConfirmed;
  const show=b.canEstimateBalance, closed=view.position.taxYearStatus==="closed";
  const recordedPaye=view.activeFacts.some(f=>f.type==="income-tax-deducted")?b.payePaid:undefined;
  const capacity=reserveCapacity(b,(store.profile?.planning?.income??0)-surplus);
  const apply=(patch:Partial<TaxPlan>)=>setStore(s=>({...s,updatedAt:today,
    taxPlans:{...s.taxPlans,[forecastYear]:{...s.taxPlans?.[forecastYear],...patch}}}));
  const entry=(key:AmountKey,label:string,placeholder?:number)=>
    <label key={key}>{label}<input type="number" min="0" step="0.01" max={key.endsWith("Rate")?100:1e10}
      placeholder={placeholder===undefined?"Not supplied":String(round(placeholder))}
      value={plan[key]??""} onChange={e=>apply({[key]:e.target.value===""?undefined:Number(e.target.value)})}/></label>;
  const month=(key:"from"|"until"|"bonusMonth",label:string)=><label>{label}
    <select value={plan[key]??""} onChange={e=>apply({[key]:e.target.value})}><option value="">Choose month</option>
    {months.map(m=><option key={m} value={m}>{m}</option>)}</select></label>;
  const values=(rows:Record<string,number|undefined>)=><dl className="forecast-values">{Object.entries(rows).map(([k,n])=>
    <div key={k}><dt>{k}</dt><dd>{money(n)}</dd></div>)}</dl>;
  const updateNotice=(i:number,patch:Partial<CodingNotice>)=>apply({notices:notices.map((n,j)=>i===j?{...n,...patch}:n)});
  function download() {
    const summary={year:forecastYear,jurisdiction:"Northern Ireland",ruleVersion,asOf:today,
      purpose:"Income tax planning only, GBP. Excludes CGT, pension charges and unverified relief. Not a return.",
      forecast:b,assumptions:plan,whatIf:v,facts:view.activeFacts,documents:view.documents,
      readiness:view.position.readiness,checklist:checklist.map(item=>({item,reviewed:checked.includes(item)})),guidance};
    const url=URL.createObjectURL(new Blob([JSON.stringify(summary,null,2)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;link.download="tax-summary-"+forecastYear.replace("/","-")+".json";
    link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <section className="forecast" aria-label="Income tax planning">
    <div className="tax-position-grid">
      <article><span>Forecast income tax</span><strong>{b.hasIncome?money(tax.liability):"—"}</strong><small>{show?"After relief · excludes NI and capital gains":"Partial · check missing income and PAYE"}</small></article>
      <article><span>Forecast tax credits</span><strong>{show?money(b.paid):"—"}</strong><small>{recordedPaye===undefined?"No PAYE evidence":money(recordedPaye)+" PAYE recorded"} · includes projected credits</small></article>
      <article><span>Estimated outstanding</span><strong>{show?money(sa.balance):"—"}</strong><small>{sa.balance<0?"Possible overpayment, not cash available":"Before coding out and next year’s instalments"}</small></article>
      <article><span>Tax reserve funded</span><strong>{money(f.funded)}</strong><small>{show?money(f.shortfall)+" gap to "+money(f.target):"Target pending"} · existing savings</small></article>
    </div>
    <div className="panel forecast-body">
      <span className="insight-label">NORTHERN IRELAND · {closed?"YEAR-END ESTIMATE":"NO-BONUS FORECAST"} · {date(today)}</span>
      <h3>{!show?"Review income and PAYE before setting a target":f.immediate?money(f.immediate)+" needs attention now":f.shortfall?money(f.monthly)+" a month to cover estimated dates":"No projected shortfall on known figures"}</h3>
      {show && <p>{money(sa.january)} by 31 January 2028 and {money(sa.july)} by 31 July 2028, including estimated payments on account. {plan.previousDue?money(plan.previousDue)+" earlier-year cash due by 31 January 2027. ":""}
        {f.shortfall>0 && (surplus>=f.monthly && (capacity.remaining??0)>=0 && (capacity.afterApril??0)>=0 && !f.immediate?"Fits the unallocated monthly plan.":"Review your plan before setting money aside.")} Estimates are not a final bill or a guaranteed refund.</p>}
      {change && <p><b>Latest payslip · {date(change.date)}:</b> {change.balance===0?"No change to the estimated balance":money(Math.abs(change.balance))+(change.balance>0?" more":" less")+" outstanding"} vs excluding this slip with today’s assumptions. Tax change {money(change.liability)}; credit change {money(change.credit)}.</p>}
      {b.warnings.length>0 && <details className="forecast-warning"><summary>{b.warnings.length} checks · {b.warnings[0]}</summary><ul>{b.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul></details>}
      <details><summary>Payments & reserve · {money(f.funded)} earmarked</summary>
        <p>Only enter amounts HMRC attributes to this year in manual Self Assessment evidence. Existing payments reduce the balance, not the basis for next year’s instalments.</p>
        {values({"PAYE deducted so far":recordedPaye,"Further forecast PAYE":b.completePaye?b.futurePaye:undefined,"Current-year PAYE credit":show?b.payeCredit:undefined,"Self Assessment paid":b.paidOnAccount,"Deferred to a later PAYE code":show?sa.deferred:undefined,"Balancing payment":show?sa.balancing:undefined,"Each next-year instalment":show?sa.instalment:undefined})}
        <div className="tax-form-grid">{entry("previousDue","2025/26 left to pay in cash, net of coding")}{entry("codedOut","2026/27 confirmed for later PAYE collection")}{entry("reserved","Set aside from savings (not a transfer)")}</div>
        <p>Instalments: half the income tax left after source deductions, unless under £1,000 or more than 80% deducted. Check actual HMRC demands, reductions and any overdue sums. Coding out defers cash; it isn’t a payment.</p>
        {values(Object.fromEntries(f.payments.map((d,i)=>[date(d.date)+" · "+["earlier balance","balance + first instalment","second instalment"][i],i===0?plan.previousDue:show?d.amount:undefined])))}
        {values({"Savings incl. cash ISAs":b.available,"Unreserved savings":b.remaining,"Plan left per month":surplus,"Needed per month":show?f.monthly:undefined})}
        {show && values({"Plan remaining after reserve":surplus-f.monthly,"Lowest projected pay less plan & reserve":capacity.remaining,"From April · net less plan & reserve":capacity.afterApril})}
        <p>Pay comparisons use net wages alone against existing spending and savings allocations. Monthly pace covers the tightest deadline, starting next month. Check payday timing. The earmark reduces emergency cash only; no money moves and net worth stays unchanged.</p>
      </details>
      <details><summary>Income & reliefs · how the estimate works</summary>
        {values({"Taxable pay recorded":view.position.evidence[0]?.facts.length?b.salaryPaid:undefined,"Future taxable salary":b.payroll.reduce((s,m)=>s+m.taxable,0),"Gross rent":b.rentalReceipts,"Allowable costs":b.costs,"Property profit":b.property,"Separate benefits":b.benefits,"Separate taxable awards":b.awards,"Other income":view.position.income.other,"Interest":b.interest,"Dividends":b.dividends,"Personal allowance":tax.allowance,"Ordinary income tax":tax.ordinaryTax,"Savings tax":tax.interestTax,"Dividend tax":tax.dividendTax,"Verified credits applied":tax.relief})}
        {!closed && <><p>Enter full-year totals, not additions. Recorded figures replace estimates as they arrive; higher recorded totals always win. Rent is monthly for unrecorded tax months only. Exclude payroll items already in taxable pay.</p>
        <div className="tax-form-grid">{entry("rent","Monthly gross rent")}{entry("costs","Annual allowable property costs")}{entry("benefits","Annual non-payrolled benefits")}{entry("awards","Annual taxable RSUs outside payroll")}{entry("interest","Annual taxable interest before allowances")}{entry("dividends","Annual dividends outside wrappers")}</div></>}
        <p>Do not enter loan principal or mortgage interest as an expense. Only use an adviser-confirmed, restricted finance-cost tax reduction. Share sales and capital gains are not calculated.</p>
        <div className="tax-form-grid">{entry("verifiedFinanceCredit","Verified property tax reduction")}</div>
        <label className="forecast-tick"><input type="checkbox" checked={!!plan.confirmVct} onChange={e=>apply({confirmVct:e.target.checked})}/>I verified all recorded VCT relief amounts against certificates and eligibility (not subscriptions).</label>
        <p>Ordinary income uses 20%, 40% and 45% bands after the tapered allowance. Savings use the available starting rate and personal savings allowance, then dividends use a £500 nil-rate band and 10.75%, 35.75% or 39.35%. Complex allowance allocation needs review.</p>
      </details>

      <details><summary>Payroll & HMRC codes · {b.payroll.length} projected months</summary>
        {!closed && <><p>Grey placeholders use profile settings or the latest slip. Pension treatment in use: {a.treatment}. Monthly base pay excludes bonus. These assumptions never change payroll evidence or your budget.</p>
        <div className="tax-form-grid">{entry("salary","Annual gross salary",a.salary)}{entry("employeeRate","Employee % of salary",a.employeeRate)}{entry("employerRate","Employer % of salary",a.employerRate)}
        <label>Future pension method<select value={plan.treatment??""} onChange={e=>apply({treatment:e.target.value as TaxPlan["treatment"]||undefined})}>
          <option value="">Use latest payslip</option><option value="salary-sacrifice">Salary sacrifice</option><option value="net-pay">Net pay</option><option value="relief-at-source">Relief at source · gross %</option></select></label></div></>}
        <p>Latest applicable code on the expected payday wins. K adds notional income but PAYE is capped at half cash pay. X, W1 and M1 reset each period. Cumulative estimates use reconciled YTD pay and tax. Code restrictions are not debts or cash credits.</p>
        {b.codes.map((c,i)=><p key={i}>{date(c.date)} · <b>{c.code}</b> · {c.source}</p>)}
        {notices.map((n,i)=><div className="tax-form-grid" key={i}>
          <label>Effective date<input type="date" value={n.date} onChange={e=>updateNotice(i,{date:e.target.value})}/></label>
          <label>Notice code<input value={n.code} placeholder="e.g. K123X" onChange={e=>updateNotice(i,{code:e.target.value})}/></label>
          <label>Adjustment tax year<input value={n.relatesTo} placeholder="YYYY/YY" onChange={e=>updateNotice(i,{relatesTo:e.target.value})}/></label>
          <label>Restriction (not tax due)<input type="number" min="0" step=".01" value={n.restriction??""} onChange={e=>updateNotice(i,{restriction:e.target.value?Number(e.target.value):undefined})}/></label>
          <label>Breakdown from notice<input value={n.detail} onChange={e=>updateNotice(i,{detail:e.target.value})}/></label>
          <button className="ghost" onClick={()=>apply({notices:notices.filter((_,j)=>j!==i)})}>Remove notice line</button>
        </div>)}
        <button className="ghost" onClick={()=>apply({notices:[...notices,{date:"",code:"",relatesTo:forecastYear,detail:""}]})}>Add coding adjustment</button>
        <div className="tax-form-grid">{entry("priorCollected","Earlier tax collected within recorded PAYE")}{!closed && entry("priorForecast","Earlier tax within future PAYE")}</div>
        {b.payroll.length>0 && <><div className="forecast-scroll"><table><caption>Estimated payroll · monthly NI category A</caption><thead><tr>{["Expected pay","Code","Gross","Taxable","PAYE","NI","Net"].map(k=><th key={k}>{k}</th>)}</tr></thead>
        <tbody>{b.payroll.map(m=><tr key={m.month}><th>{date(m.date)}</th><td>{m.code||"—"}</td><td>{money(m.gross)}</td><td>{money(m.taxable)}</td><td>{money(m.paye)}{m.capped?" (cap)":""}</td><td>{money(m.ni)}</td><td>{money(m.net)}{m.overridden?" (override)":""}</td></tr>)}</tbody></table></div>
        <p>Approximate monthly bands, not payroll tables. Assumes one continuing job, regular pay and no other deductions. Override replaces ordinary net pay only. The bonus comparison adds the estimated payroll difference. Post-April net is a separate cash assumption.</p>
        <div className="tax-form-grid">{entry("overrideNet","Temporary monthly net pay")}{month("from","From")}{month("until","Through")}{entry("aprilNet","From April · monthly net pay")}</div></>}
      </details>
      <details><summary>Pension contributions & annual allowance</summary>
        {values({"Employee incl. future":p.employeeTotal,"Employer incl. future":p.employerTotal,"Personal recorded":p.personal,"Recorded salary sacrifice":p.sacrifice,"Recorded net pay scheme":p.netPay,"Unknown treatment":p.unknown,"Net relief at source incl. future":p.rasNet,"Eligible gross for band extension":p.allowed,"Estimated pension input":p.estimatedInput,"Tapered annual allowance":p.limits?.annual,"DC headroom after carry or MPAA":p.headroom})}
        <p>Salary sacrifice and net pay are already reflected in taxable pay. Enter personal relief-at-source payments net. Eligible net ÷ 0.8 widens bands and reduces adjusted net income. Check relevant earnings and eligibility before giving a gross limit.</p>
        <div className="tax-form-grid">{entry("rasLimit","Verified eligible gross RAS limit")}{entry("threshold","Pension threshold income")}{entry("adjusted","Pension adjusted income")}{entry("carry","Verified unused allowance · previous 3 years")}{entry("dcInput","Full year DC input before simulation")}
        <label>MPAA status<select value={plan.mpaa===undefined?"":String(plan.mpaa)} onChange={e=>apply({mpaa:e.target.value===""?undefined:e.target.value==="true"})}><option value="">Not verified</option><option value="false">Not triggered</option><option value="true">Applies all year</option></select></label></div>
        <p>DC only. £60,000 tapers by £1 per £2 above £260,000 if threshold income exceeds £200,000, down to £10,000. MPAA limits DC to £10,000 without carry forward. Confirm mixed schemes, part-year triggers and potential charges with an accountant.</p>
      </details>
      {!closed && <details><summary>What if I receive a bonus or pay into a pension?</summary>
        <p>Comparison only. A bonus is not available cash. Extra contributions are personal relief-at-source payments before 6 April. Review eligibility above.</p>
        <div className="tax-form-grid"><label>Bonus basis<select value={plan.bonusMode??"fixed"} onChange={e=>apply({bonusMode:e.target.value as TaxPlan["bonusMode"]})}><option value="fixed">Fixed gross amount</option><option value="percent">% of annual salary</option></select></label>
        {entry("bonus",plan.bonusMode==="percent"?"Bonus %":"Gross bonus")}{month("bonusMonth","Bonus pay month")}{entry("extraNet","Additional pension · net cash")}</div>
        {!v.pension.reliefConfirmed && <p>Enter a verified gross relief limit under Pension contributions before comparing tax savings.</p>}
        {v.warnings.filter(w=>!b.warnings.includes(w)).map(w=><p key={w}>{w}</p>)}
        {values({"No-bonus net payroll left":b.totalNet,"Bonus modelled":v.bonus,"Estimated extra net bonus":bonusNet,"Scenario net payroll left":scenarioNet,"Cash change before later tax":bonusNet===undefined?undefined:bonusNet-v.extra,"Bonus-only balance":show?withBonus.sa.balance:undefined,"Additional income tax saved by pension":scenarioReady?pensionSaving:undefined,"Pension immediate cash cost":v.extra,"Cost after estimated tax reduction":scenarioReady?v.extra-pensionSaving:undefined,"Revised outstanding":scenarioReady?v.sa.balance:undefined,"Revised reserve target":scenarioReady?v.funding.target:undefined,"Monthly reserve needed":scenarioReady?v.funding.monthly:undefined,"Scenario DC headroom":v.pension.headroom,"Unreserved savings after contribution":v.remaining,"Post-April assumed monthly net":a.aprilNet})}
        <p>Unreserved savings exclude forecast pay and future bills. Payroll change plus the existing monthly plan is indicative only. Recheck taper and earnings limits for each scenario.</p>
      </details>}
      <details><summary>Year-end review & accountant summary · {checked.length}/{checklist.length}</summary>
        <p>Check each item once reconciled or confirmed not applicable. Add actual evidence below. Checkboxes do not create credits or replace documents.</p>
        {checklist.map(item=><label className="forecast-tick" key={item}><input type="checkbox" checked={checked.includes(item)} onChange={e=>apply({checked:e.target.checked?[...checked,item]:checked.filter(k=>k!==item)})}/>{item}</label>)}
        <button className="primary" onClick={download}>Download private summary (JSON)</button>
        <p>Includes evidence, filenames, forecasts and assumptions, not original documents. Share securely. This does not file a return.</p>
        <p>Rules {ruleVersion} · {Object.entries(guidance).map(([title,path])=><a key={path} href={"https://www.gov.uk/"+path} target="_blank" rel="noreferrer">{title} ↗ </a>)}</p>
      </details>
    </div>
  </section>;
}
