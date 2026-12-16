import test from "node:test";
import assert from "node:assert/strict";
import { annualIncomeTax, assessment, forecastYear as year, parseCode, payrollMonth, pensionLimit } from "../lib/tax/planning-rules.ts";
import { forecastTax, fundingSchedule, reserveCapacity, taxComparison, taxReserve } from "../lib/tax/forecast.ts";
import { createP45Evidence, createP60Evidence } from "../lib/tax/facts.ts";
import { serialiseBackup, parseBackup } from "../lib/backup.ts";
import { taxYearForDate } from "../lib/tax/tax-year.ts";

const today="2026-12-16";
const pay=(payDate="2026-11-28",more={})=>({id:payDate,payDate,employer:"Example Digital Ltd",taxCode:"1257L",
  salary:5000,taxablePay:5000,cashEarnings:5000,netPay:3500,employeePension:0,employerPension:0,
  tax:1000,ni:265,rsuGain:0,pensionTaxTreatment:"net-pay",...more});
const fact=(type,amount,more={})=>({type,amount,id:type,taxYear:year,sourceType:"manual",confidence:"medium",status:"active",...more});
const store=(plan={},more={})=>({transactions:[],balances:[{id:"cash",type:"Cash",value:4000,group:"asset"}],payslips:[pay()],
  taxPlans:{[year]:plan},profile:{accounts:[],planning:{annualSalary:60000,employeePensionRate:.07,employerPensionRate:.07}},...more});
const run=(plan,more)=>forecastTax(store(plan,more),today);
test("UK boundaries, monthly tax periods, no projected salary after close",()=>{
  assert.equal(taxYearForDate("2026-04-06"),year);
  assert.equal(taxYearForDate("2027-04-05"),year);
  assert.equal(taxYearForDate("2027-04-06"),"2027/28");
  assert.equal(forecastTax(store(),"2027-04-06").payroll.length,0);
  assert.equal(forecastTax(store({}, {payslips:[pay("2027-04-05")]}),"2027-04-05").payroll.length,0);
  assert.throws(()=>forecastTax(store(),"2026-02-30"));
});
test("reconciled former employer, P60 priority, current YTD, no double-counted vest",()=>{
  const shared={taxYear:year,employer:"Example Previous Ltd",taxablePay:34000,taxPaid:6000,importedAt:today};
  const left=createP45Evidence({...shared,id:"old",leavingDate:"2026-08-21"});
  const final=createP60Evidence({...shared,id:"final",date:"2027-04-05",taxablePay:35000});
  const data={payslips:[pay("2026-06-28",{employer:shared.employer}),pay("2026-11-28",{ytdTaxablePay:15000,ytdTaxPaid:3000,rsuGain:900})],taxFacts:left.facts,taxDocuments:[left.document]};
  const forecast=run({},data);
  assert.equal(forecast.salaryPaid,49000);
  assert.equal(forecast.payePaid,9000);
  assert.equal(forecast.awards,0);
  assert.equal(forecast.payroll.length,4);
  const closed=forecastTax(store({}, {...data,taxFacts:[...left.facts,...final.facts],taxDocuments:[left.document,final.document]}),"2027-04-06");
  assert.equal(closed.salaryPaid,50000);
  assert.equal(closed.payePaid,9000);
});
test("non-cumulative codes ignore prior totals, K cap uses cash not adjusted pay",()=>{
  const input={period:9,cash:5000,taxable:5000,priorPay:200000,priorTax:0};
  for(const suffix of ["X","M1","W1"]) {
    assert.equal(payrollMonth({...input,code:"K8000"+suffix}).paye,2500);
    assert.equal(payrollMonth({...input,code:"1257L "+suffix}).paye,payrollMonth({...input,priorPay:0,code:"1257LX"}).paye);
  }
  assert.equal(payrollMonth({...input,code:"K8000"}).capped,true);
  assert.equal(parseCode("S1257L"),undefined);
  assert.equal(payrollMonth({...input,code:"BR"}).paye,1000);
});
test("effective codes and prior-year collections never redefine liability",()=>{
  const notices=["K5000","K6200X"].map((code,i)=>({code,date:i?"2027-01-06":"2026-12-06",detail:"Earlier tax",restriction:80000,relatesTo:"2025/26"}));
  const b=run({notices,priorCollected:200,priorForecast:300,previousDue:400,codedOut:100});
  assert.equal(b.tax.liability,run({}).tax.liability);
  assert.deepEqual(b.payroll.map(m=>m.code),["K5000","K6200X","K6200X","K6200X"]);
  assert.equal(b.payeCredit,b.payePaid+b.futurePaye-500);
  assert.equal(b.funding.payments[0].amount,400);
});
test("SA credit follows allocated year; instalments ignore prior payments and respect strict boundaries",()=>{
  const b=run({}, {taxFacts:[fact("self-assessment-payment",100,{date:"2027-07-31"}),fact("self-assessment-payment",999,{taxYear:"2025/26",id:"other"})]});
  assert.equal(b.paidOnAccount,100);
  assert.deepEqual(assessment(5000,4000,300,200),{balance:700,deferred:200,balancing:500,instalment:0,january:500,july:0});
  assert.equal(assessment(5000,4000,300,0).instalment,500);
  assert.equal(assessment(10000,8001,0,0).instalment,0);
  assert.equal(assessment(999,0,0,0).instalment,0);
  assert.equal(assessment(500,900,0,0).balance,-400);
  assert.deepEqual(b.funding.payments.map(p=>p.date),["2027-01-31","2028-01-31","2028-07-31"]);
});
test("investment stacking, taper, nil bands and verified relief",()=>{
  assert.equal(annualIncomeTax(50270,0,0,0,0).liability,7540);
  assert.equal(annualIncomeTax(110000,0,0,0,0).allowance,7570);
  assert.equal(annualIncomeTax(110000,0,0,10000,0).allowance,12570);
  assert.equal(annualIncomeTax(12570,6000,0,0,0).liability,0);
  assert.equal(annualIncomeTax(60000,1500,1500,0,0).interestTax,400);
  assert.equal(annualIncomeTax(60000,1500,1500,0,0).dividendTax,357.5);
  const taxFacts=[fact("vct-subscription",5000),fact("vct-relief",1000)];
  assert.equal(run({}, {taxFacts}).tax.relief,0);
  assert.equal(run({confirmVct:true},{taxFacts}).tax.relief,1000);
});
test("rent replaces monthly forecasts, annual estimates are floors not additions, no unapproved costs",()=>{
  const b=run({rent:700,interest:500,benefits:300},{taxFacts:[fact("rental-income",700,{date:"2026-12-08"}),fact("rental-expense-uncertain",1400),fact("rental-expense",100),fact("savings-interest",400),fact("taxable-benefit",350)]});
  assert.equal(b.property,2700);assert.equal(b.interest,500);assert.equal(b.benefits,350);
});
test("salary sacrifice, net pay and RAS avoid double relief; annual allowance requires evidence",()=>{
  const sacrifice=run({treatment:"salary-sacrifice"}),net=run({treatment:"net-pay"}),ras=run({treatment:"relief-at-source",rasLimit:5000});
  assert.equal(net.ordinary,sacrifice.ordinary);
  assert.ok(sacrifice.payroll[0].ni<net.payroll[0].ni);
  assert.equal(ras.pension.allowed,1400);assert.equal(ras.pension.rasNet,1120);
  assert.equal(net.pension.employerTotal,1400);assert.equal(sacrifice.pension.allowed,0);
  assert.equal(pensionLimit(),undefined);assert.equal(pensionLimit(210000),undefined);
  assert.equal(pensionLimit(210000,300000,1000,false).dcLimit,41000);
  assert.equal(pensionLimit(210000,400000,30000,true).dcLimit,10000);
  assert.equal(pensionLimit(190000).dcLimit,undefined);
});
test("bonus and additional pension change scenarios only; net override is not a PAYE credit",()=>{
  const data=store({salary:120000,bonus:10,bonusMode:"percent",bonusMonth:"2027-01",overrideNet:4000,from:"2026-12",until:"2027-03",aprilNet:6000,extraNet:800,rasLimit:1000});
  const {base,variant,bonusNet,pensionSaving}=taxComparison(data,today);
  const capacity=reserveCapacity(base,3200);
  assert.equal(capacity.remaining,800-base.funding.monthly);
  assert.equal(capacity.afterApril,2800-base.funding.monthly);
  assert.equal(base.totalNet,16000);assert.equal(base.bonus,0);assert.equal(base.assumptions.aprilNet,6000);
  assert.equal(variant.bonus,12000);assert.ok(bonusNet>0);assert.equal(variant.remaining,3200);
  assert.equal(pensionSaving,200);assert.equal(base.paid,run({salary:120000}).paid);
  assert.equal(taxComparison(store({bonus:12000,bonusMonth:"2027-01"}),today).variant.bonus,12000);
});
test("reserve is capped, follows tightest deadline, survives backup and does not mutate assets",()=>{
  const data=store({reserved:5000}),raw=serialiseBackup(data);
  assert.equal(taxReserve(parseBackup(raw)).funded,4000);
  assert.equal(forecastTax(data,today).remaining,0);
  assert.equal(serialiseBackup(data),raw);
  const schedule=fundingSchedule(today,100,[{date:"2027-01-31",amount:400},{date:"2028-01-31",amount:500}]);
  assert.equal(schedule.monthly,300);assert.equal(schedule.shortfall,800);
});
test("missing and invalid inputs do not fabricate credits; latest payslip replaces a forecast",()=>{
  const b=forecastTax({transactions:[],balances:[]},today);
  assert.equal(run({salary:90000},{payslips:[]}).canEstimateBalance,false);
  assert.equal(run({}, {payslips:[pay("2026-11-28",{taxEvidence:"missing"})]}).canEstimateBalance,false);
  assert.equal(run({}, {payslips:[pay("2026-11-28",{tax:0})]}).canEstimateBalance,true);
  assert.equal(b.hasIncome,false);assert.ok(b.warnings.length);
  const bad=run({employeeRate:105,notices:[{date:"bad",code:"K",relatesTo:"?"}],reserved:-1});
  assert.ok(bad.warnings.some(w=>w.startsWith("Invalid")));assert.equal(bad.funding.funded,0);
  const result=taxComparison(store({}, {payslips:[pay(),pay("2026-12-28",{tax:1250})]}),today);
  assert.equal(result.base.payroll.length,3);
  assert.equal(result.base.payePaid,2250);
  assert.equal(result.change.date,"2026-12-28");
});
