import type { Store } from "../types.ts";
import type { PensionTaxTreatment, TaxFactType } from "./types.ts";
import { expectedPayDate, paydayForMonth } from "../pay-cycles.ts";
import { planningCashPosition } from "../balances.ts";
import { taxOverview } from "./overview.ts";
import { taxYearBounds, taxYearForDate } from "./tax-year.ts";
import { annualIncomeTax, assessment, forecastYear, parseCode, payrollMonth, pensionLimit, positive, round, ruleVersion } from "./planning-rules.ts";

export type CodingNotice = { date:string; code:string; relatesTo:string; detail:string; restriction?:number };
export type TaxPlan = {
  salary?:number; employeeRate?:number; employerRate?:number; treatment?:PensionTaxTreatment;
  notices?:CodingNotice[]; priorCollected?:number; priorForecast?:number; previousDue?:number;
  codedOut?:number; reserved?:number; rent?:number; costs?:number; benefits?:number; awards?:number;
  interest?:number; dividends?:number; verifiedFinanceCredit?:number; confirmVct?:boolean;
  overrideNet?:number; from?:string; until?:string; aprilNet?:number;
  bonus?:number; bonusMode?:"fixed"|"percent"; bonusMonth?:string;
  extraNet?:number; threshold?:number; adjusted?:number; carry?:number; mpaa?:boolean;
  rasLimit?:number; dcInput?:number; checked?:string[];
};
export type AmountKey = { [K in keyof TaxPlan]-?: NonNullable<TaxPlan[K]> extends number ? K : never }[keyof TaxPlan];
const valid = (n:unknown):n is number => typeof n==="number" && Number.isFinite(n) && n>=0 && n<=1e10;
function inYear(date:string) {
  try { return taxYearForDate(date)===forecastYear; } catch { return false; }
}
const { start,end } = taxYearBounds(forecastYear);
const first = Number(start.slice(0,4));
const monthKey = (offset:number) => new Date(Date.UTC(first,3+offset,1)).toISOString().slice(0,7);
export const months = Array.from({length:12},(_,i)=>monthKey(i));
const periodKey = (date:string) => Number(date.slice(-2))>=6 ? date.slice(0,7) :
  new Date(Date.parse(date+"T12:00:00Z")-5*86400000).toISOString().slice(0,7);

export function taxReserve(store:Store) {
  const available = positive(planningCashPosition(store.balances,store.profile).reserve);
  const requested = store.taxPlans?.[forecastYear]?.reserved;
  return {available,funded:valid(requested)?Math.min(requested,available):0};
}

export function fundingSchedule(today:string,funded:number,deadlines:{date:string;amount:number}[]) {
  let target=0,monthly=0,immediate=0;
  const payments = deadlines.map(({date,amount})=>{
    target = round(target+amount);
    const gap = positive(target-funded);
    // Count future monthly contributions; never rely on a payday after the deadline.
    const count = Math.max(0,(+date.slice(0,4)- +today.slice(0,4))*12 + +date.slice(5,7)- +today.slice(5,7));
    if (count) monthly=Math.max(monthly,Math.ceil(gap*100/count)/100);
    else immediate=gap;
    return {date,amount,gap,count};
  });
  return {target,funded,shortfall:positive(target-funded),monthly,immediate,payments};
}

export function forecastTax(store:Store,today:string,view=taxOverview(store,forecastYear,today),scenario=false) {
  taxYearForDate(today);
  if(view.activeTaxYear!==forecastYear) throw new Error("No planning rules for this tax year");
  const plan = store.taxPlans?.[forecastYear]??{};
  const warnings:string[]=[];
  const amount = (key:AmountKey,fallback?:number) => {
    const n=plan[key]??fallback;
    if(n===undefined) return;
    if(valid(n) && (!(key==="employeeRate" || key==="employerRate") || n<=100)) return n;
    warnings.push("Invalid "+key+" ignored. Check the assumption.");
  };
  const facts=view.activeFacts;
  const rows=(type:TaxFactType)=>facts.filter(f=>f.type===type);
  const sum=(type:TaxFactType)=>round(rows(type).reduce((s,f)=>s+f.amount,0));
  const {position}=view;
  const salaryPaid=position.income.employment, payePaid=position.taxPaid.paye;
  const slips=(store.payslips??[]).filter(s=>inYear(s.payDate)).sort((a,b)=>a.payDate.localeCompare(b.payDate));
  const last=slips.at(-1), config=store.profile?.planning;
  const salary=amount("salary",config?.annualSalary);
  const employeeRate=amount("employeeRate",config?.employeePensionRate===undefined?undefined:config.employeePensionRate*100);
  const employerRate=amount("employerRate",config?.employerPensionRate===undefined?undefined:config.employerPensionRate*100);
  const treatment=plan.treatment??last?.pensionTaxTreatment??"unknown";
  const notices=(Array.isArray(plan.notices)?plan.notices:[]).filter(n=>{
    if(n && typeof n.date==="string" && inYear(n.date) && typeof n.code==="string" && parseCode(n.code)
        && /^\d{4}\/\d{2}$/.test(n.relatesTo) && (n.restriction===undefined||valid(n.restriction))) return true;
    warnings.push("Incomplete coding notice ignored. Check its date, year and PAYE code.");
    return false;
  });
  const codes=[...slips.filter(s=>s.taxCode).map(s=>({date:s.payDate,code:s.taxCode,source:s.employer||"Payslip"})),
    ...notices.map(n=>({date:n.date,code:n.code,source:"Notice"}))].sort((a,b)=>a.date.localeCompare(b.date));
  const latestEvidence=rows("employment-taxable-pay").flatMap(f=>f.date?[periodKey(f.date)]:[]).sort().at(-1);
  const upcoming=months.filter(m=>today<=end && m>=periodKey(today) && (!latestEvidence||m>latestEvidence));
  const pastPeriods=months.filter(m=>m<periodKey(today) && m<=periodKey(end));
  if(pastPeriods.some(m=>!slips.some(s=>periodKey(s.payDate)===m)) && !rows("employment-taxable-pay").some(f=>f.sourceType==="p60"))
    warnings.push("Check gaps in earlier payroll. Only recorded past earnings count; P45 or YTD totals may cover missing slips.");
  if(position.readiness.employments.some(e=>e.status==="incomplete")) warnings.push("Reconcile incomplete employer evidence below before relying on totals.");
  if(position.readiness.employments.length>1 && facts.some(f=>f.provenance?.basis==="latest-ytd"))
    warnings.push("Check that each YTD total excludes earlier employers. A cumulative figure could overlap a P45.");
  if (upcoming.includes(periodKey(today)) && +today.slice(-2)>(store.profile?.paySchedule?.payday??store.payday??28)) warnings.push("Expected payday has passed with no slip. This month is still estimated.");
  if(upcoming.length && salary===undefined) warnings.push("Enter the ongoing annual salary, or 0 if employment has ended.");
  if(upcoming.length && salary && (employeeRate===undefined || employerRate===undefined || treatment==="unknown"))
    warnings.push("Confirm pension rates and treatment. Unconfirmed payroll deductions receive no tax adjustment.");
  if(upcoming.length && latestEvidence && rows("employment-taxable-pay").some(f=>f.sourceType==="p45" && f.date && periodKey(f.date)===latestEvidence))
    warnings.push("Latest employment ended. Confirm the salary and code for the continuing job.");
  const fixedPay=round((salary??0)/12), employeeGross=round(fixedPay*(employeeRate??0)/100);
  const employee=treatment==="relief-at-source"?round(employeeGross*.8):employeeGross;
  const employer=round(fixedPay*(employerRate??0)/100);
  const bonusInput=amount("bonus")??0;
  const bonus=scenario && upcoming.includes(plan.bonusMonth??"") ?
    round(plan.bonusMode==="percent" ? (salary??0)*bonusInput/100 : bonusInput) : 0;
  if(scenario && bonusInput && !bonus) warnings.push("Bonus not applied. Choose an unrecorded future pay month and confirm base pay.");
  const override=amount("overrideNet");
  const range=plan.from && plan.until && months.includes(plan.from) && months.includes(plan.until) && plan.from<=plan.until;
  if(override!==undefined && !range) warnings.push("Enter a valid start and end month for temporary net pay.");
  let priorPay=salaryPaid, priorTax=payePaid;
  const payroll=upcoming.map(month=>{
    const period=months.indexOf(month)+1;
    const schedule=store.profile?.paySchedule;
    const day=paydayForMonth(month,schedule?.payday??store.payday??28,schedule?.rules??store.paydayRules);
    const calendarMonth=day<6?monthKey(period):month;
    const date=expectedPayDate(calendarMonth,day);
    if (periodKey(date)!==month) warnings.push("Payday crosses a tax-month boundary. Confirm the payroll period.");
    const code=codes.filter(n=>n.date<=date).at(-1)?.code??"";
    const gross=round(fixedPay+(month===plan.bonusMonth?bonus:0));
    const cash=round(gross-(treatment==="salary-sacrifice"?employee:0));
    const taxable=round(cash-(treatment==="net-pay"?employee:0));
    const monthTax=payrollMonth({code,period,cash,taxable,priorPay,priorTax});
    const paye=gross===0 ? 0 : monthTax.paye;
    priorPay+=taxable;
    priorTax+=paye??0;
    const overridden=!!range && month>=plan.from! && month<=plan.until! && override!==undefined;
    const calculatedNet=paye===undefined?undefined:round(gross-employee-paye-monthTax.ni);
    const net=overridden ? override : calculatedNet;
    return {month,date,code,gross,taxable,paye,ni:monthTax.ni,capped:monthTax.capped,net,calculatedNet,overridden};
  });
  const missingCode=payroll.some(p=>p.paye===undefined);
  if(missingCode) warnings.push("PAYE incomplete: add a supported monthly code. Missing deductions are not treated as a confirmed zero.");
  const futurePaye=round(priorTax-payePaid);
  const priorCollected=amount("priorCollected"),priorForecast=amount("priorForecast");
  if((codes.some(c=>parseCode(c.code)?.k) || notices.some(n=>n.relatesTo!==forecastYear)) && (priorCollected===undefined || priorForecast===undefined))
    warnings.push("Check prior-year collections with HMRC. Unallocated PAYE is provisionally credited here; outstanding tax could be higher.");
  if((priorCollected??0)>positive(payePaid) || (priorForecast??0)>positive(futurePaye))
    warnings.push("Prior-year allocations exceed deductions. Credits are provisional; reconcile with HMRC.");
  const payeCredit=round(priorTax-Math.min(positive(payePaid),priorCollected??0)-Math.min(positive(futurePaye),priorForecast??0));

  const rent=amount("rent");
  const rentMonths=months.filter(m=>today<=end && m>=periodKey(today) && !rows("rental-income").some(f=>f.date && periodKey(f.date)===m));
  const rentalReceipts=round(sum("rental-income")+(rent??0)*rentMonths.length);
  if(rent===undefined && rentMonths.length) warnings.push("Future rent not entered. Check rental receipts and allowable costs.");
  if(sum("rental-expense-uncertain")) warnings.push("Unreviewed property costs and mortgage principal are not deducted.");
  const annual=(key:AmountKey,recorded:number)=>Math.max(recorded,today>end?0:amount(key)??0);
  const costs=annual("costs",sum("rental-expense"));
  const property=positive(rentalReceipts-costs);
  if(costs>rentalReceipts) warnings.push("Property losses are not set against salary. Check carry-forward with your accountant.");
  const benefits=annual("benefits",sum("taxable-benefit"));
  const independentAwards=rows("rsu-taxable-income").filter(f=>f.provenance?.separateEconomicEvent===true).reduce((s,f)=>s+f.amount,0);
  const awards=annual("awards",independentAwards);
  if(sum("rsu-taxable-income")>independentAwards) warnings.push("Payroll share awards are not added again. Confirm vesting income is included in taxable pay.");
  const interest=annual("interest",sum("savings-interest")), dividends=annual("dividends",sum("dividend-income"));
  if(["interest","dividends","awards","benefits","costs"].some(k=>plan[k as AmountKey]===undefined) && today<=end)
    warnings.push("Blank annual assumptions include recorded amounts only. Review investments, benefits, shares and property costs; enter 0 where none.");
  const ordinary=round(priorPay+property+benefits+awards+sum("other-taxable-income"));
  const vct=round(rows("vct-relief").filter(f=>f.confidence==="verified" || plan.confirmVct).reduce((s,f)=>s+f.amount,0));
  if((sum("vct-subscription") || sum("vct-relief")) && !vct) warnings.push("No VCT credit without verified relief. Subscription amounts are not credits.");
  const financeCredit=amount("verifiedFinanceCredit")??0;
  if(financeCredit && !property) warnings.push("No positive property profit: finance-cost credit excluded.");
  const contributions=rows("pension-contribution");
  const byMethod=(method:PensionTaxTreatment)=>round(contributions.filter(f=>(f.treatment??"unknown")===method).reduce((s,f)=>s+f.amount,0));
  const personal=round(contributions.filter(f=>f.sourceType!=="payslip").reduce((s,f)=>s+f.amount,0));
  const employeeTotal=round(sum("pension-contribution")-personal+employee*payroll.length);
  const employerTotal=round(sum("employer-pension")+employer*payroll.length);
  const extra=scenario && today<=end ? amount("extraNet")??0 : 0;
  const rasNet=round(byMethod("relief-at-source")+(treatment==="relief-at-source"?employee*payroll.length:0)+extra);
  const gross=round(rasNet/.8);
  const eligible=amount("rasLimit");
  const allowed=Math.min(gross,eligible??0);
  const reliefConfirmed=allowed===gross;
  if(gross>allowed) warnings.push("Confirm your eligible gross relief-at-source limit. Unverified excess gets no additional relief.");
  if(byMethod("unknown")) warnings.push("Some contributions have unknown treatment. No additional relief assumed.");
  const limits=pensionLimit(amount("threshold"),amount("adjusted"),amount("carry"),plan.mpaa);
  const dcInput=amount("dcInput");
  const estimatedInput=round(employeeTotal+employerTotal+personal+gross-rasNet);
  const input=dcInput===undefined?estimatedInput:round(dcInput+extra/.8);
  const headroom=limits?.dcLimit===undefined || dcInput===undefined ? undefined : round(limits.dcLimit-input);
  if(headroom===undefined || headroom<0) warnings.push(headroom===undefined?
    "Pension headroom unverified. Confirm taper, carry forward, MPAA and scheme input with your accountant.":
    "Potential annual allowance excess. A pension tax charge is not included; ask your accountant.");
  const tax=annualIncomeTax(ordinary,interest,dividends,allowed,vct+Math.min(property*.2,financeCredit));
  if (financeCredit>property*.2) warnings.push("Finance credit restricted to 20% of positive rental profit. Check the HMRC calculation.");
  const paidOnAccount=position.taxPaid.selfAssessment;
  const codedOut=amount("codedOut")??0;
  if (rows("self-assessment-payment").some(f=>!f.provenance?.allocatedYear))
    warnings.push("Check older Self Assessment payment allocations: payment date may differ from the tax year credited.");
  const sa=assessment(tax.liability,payeCredit,paidOnAccount,codedOut);
  if(sa.deferred<codedOut) warnings.push("Coding-out exceeds the estimated balance. Only the outstanding amount is deferred.");
  const previousDue=amount("previousDue");
  if(previousDue===undefined) warnings.push("Previous-year cash balance unknown. Check your HMRC statement before relying on the reserve.");
  const {available,funded}=taxReserve(store);
  if((amount("reserved")??0)>available) warnings.push("The earmark exceeds savings. Only available savings count as funded.");
  const funding=fundingSchedule(today,funded,[
    {date:(first+1)+"-01-31",amount:previousDue??0},
    {date:(first+2)+"-01-31",amount:sa.january},
    {date:(first+2)+"-07-31",amount:sa.july},
  ]);
  const totalNet=payroll.some(p=>p.net===undefined)?undefined:round(payroll.reduce((s,p)=>s+(p.net??0),0));
  const hasIncome=rows("employment-taxable-pay").length>0 || ordinary+interest+dividends>0;
  const completePaye=!missingCode && !position.readiness.employments.some(e=>e.taxPaid===undefined);
  const missingPast=!!(today<=end && !rows("employment-taxable-pay").length && salary && pastPeriods.length);
  const canEstimateBalance=hasIncome && completePaye && !missingPast && !(upcoming.length && salary===undefined);
  if (missingPast) warnings.unshift("Earlier employment income is missing: the projection covers future pay only.");
  if(!hasIncome) warnings.unshift("Add income evidence or salary assumptions to begin.");
  if(!completePaye) warnings.unshift("PAYE evidence is incomplete. The cash requirement is provisional.");
  return {ruleVersion,today,hasIncome,completePaye,canEstimateBalance,warnings,assumptions:{salary,employeeRate,employerRate,treatment,aprilNet:amount("aprilNet")},
    codes,payroll,upcoming,bonus,extra,totalNet,ordinary,salaryPaid,payePaid,futurePaye,payeCredit,paidOnAccount,
    paid:round(payeCredit+paidOnAccount),rentalReceipts,costs,property,interest,dividends,benefits,awards,vct,
    pension:{employeeTotal,employerTotal,personal,rasNet,allowed,reliefConfirmed,limits,input,headroom,estimatedInput,
      sacrifice:byMethod("salary-sacrifice"),netPay:byMethod("net-pay"),unknown:byMethod("unknown")},
    tax,sa,funding,available,remaining:round(available-funded-extra)};
}

// Compare net wages alone with the existing plan. Never treat rent, a possible
// bonus or any other unconfirmed cash as extra spending capacity.
export function reserveCapacity(base:ReturnType<typeof forecastTax>,allocated:number) {
  const monthly=base.funding.monthly;
  const wages=base.payroll.map(m=>m.net);
  const afterApril=base.assumptions.aprilNet;
  const remaining=wages.length && wages.every(n=>n!==undefined)
    ? round(Math.min(...wages as number[])-allocated-monthly):undefined;
  return {remaining,afterApril:afterApril===undefined?undefined:round(afterApril-allocated-monthly)};
}

export function taxComparison(store:Store,today:string,view=taxOverview(store,forecastYear,today)) {
  const base=forecastTax(store,today,view);
  const variant=forecastTax(store,today,view,true);
  // A temporary net override describes ordinary pay. Compare like-for-like PAYE
  // paths so the bonus delta includes later cumulative payroll corrections.
  const bonusNet=variant.payroll.every((m,i)=>m.calculatedNet!==undefined && base.payroll[i].calculatedNet!==undefined)
    ? round(variant.payroll.reduce((s,m,i)=>s+m.calculatedNet!-base.payroll[i].calculatedNet!,0)):undefined;
  const scenarioNet=base.totalNet===undefined || bonusNet===undefined ? undefined : round(base.totalNet+bonusNet);
  const plan=store.taxPlans?.[forecastYear];
  const withBonus=variant.extra ? forecastTax({...store,taxPlans:{[forecastYear]:{...plan,extraNet:0}}},today,view,true):variant;
  const latest=(store.payslips??[]).filter(s=>inYear(s.payDate)).sort((a,b)=>b.payDate.localeCompare(a.payDate))[0];
  const before=latest && forecastTax({...store,payslips:store.payslips?.filter(s=>s.id!==latest.id)},today);
  return {base,variant,withBonus,bonusNet,scenarioNet,pensionSaving:round(withBonus.tax.liability-variant.tax.liability),
    change:before?.canEstimateBalance && base.canEstimateBalance && latest ? {date:latest.payDate,balance:round(base.sa.balance-before.sa.balance),
      liability:round(base.tax.liability-before.tax.liability),credit:round(base.paid-before.paid)}:undefined};
}
