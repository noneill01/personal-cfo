import { estimateMainRateIncomeTax } from "./calculate.ts";
import { rulesForTaxYear } from "./rules.ts";

// Pin the whole set together. Do not roll ancillary rates forward with the calendar.
export const forecastYear = "2026/27";
export const ruleVersion = "NI-2026/27.1";
const main = rulesForTaxYear(forecastYear);
export const guidance = {
  "Income bands": "income-tax-rates",
  "PAYE restrictions": "tax-codes/k-in-your-tax-code",
  "Code suffixes": "employee-tax-codes/letters",
  "Monthly NI": "guidance/rates-and-thresholds-for-employers-2026-to-2027",
  "Payments on account": "understand-self-assessment-bill/payments-on-account",
  "Instalment rules": "hmrc-internal-manuals/self-assessment-legal-framework/salf303",
  "Balancing payment": "hmrc-internal-manuals/self-assessment-legal-framework/salf304",
  "Adjusted net income": "guidance/adjusted-net-income",
  "Pension relief": "tax-on-your-private-pension/pension-tax-relief",
  "Annual allowance": "tax-on-your-private-pension/annual-allowance",
  "Taper and MPAA": "government/publications/rates-and-allowances-pension-schemes/pension-schemes-rates",
  "Let property": "guidance/income-tax-when-you-rent-out-a-property-working-out-your-rental-income",
  Interest: "apply-tax-free-interest-on-savings",
  Dividends: "tax-on-dividends",
  "Share awards": "hmrc-internal-manuals/employment-related-securities/ersm20194",
  "VCT claims": "hmrc-internal-manuals/venture-capital-schemes-manual/vcm51030",
};
export const round = (n:number) => Math.round(n * 100) / 100;
export const positive = (n:number) => Math.max(0,round(n));

function bandTax(from:number,to:number,basic:number,higher:number,rates:number[]) {
  const at = (n:number) => Math.min(n,basic)*rates[0] +
    Math.max(0,Math.min(n,higher)-basic)*rates[1] + Math.max(0,n-higher)*rates[2];
  return round(at(to)-at(from));
}
const rates = [main.basicRate, main.higherRate, main.additionalRate];

// Savings and dividend nil-rate amounts still occupy their bands.
export function annualIncomeTax(ordinary:number,interest:number,dividends:number,rasGross:number,credits:number) {
  const base = estimateMainRateIncomeTax(ordinary,forecastYear,rasGross,interest+dividends)!;
  const basic = main.basicRateBand+rasGross, higher = main.higherRateBandCeiling+rasGross;
  const afterInterest = positive(ordinary+interest-base.allowance);
  const total = positive(ordinary+interest+dividends-base.allowance);
  const psa = total>higher ? 0 : total>basic ? 500 : 1000;
  const savingsStart = Math.min(afterInterest,Math.max(5000,base.taxable)+psa);
  const interestTax = bandTax(savingsStart,afterInterest,basic,higher,rates);
  const dividendTax = bandTax(Math.min(total,afterInterest+500),total,basic,higher,[.1075,.3575,.3935]);
  const beforeCredits = round(base.liability+interestTax+dividendTax);
  return { allowance:round(base.allowance),ordinaryTax:base.liability,interestTax,dividendTax,
    beforeCredits,relief:Math.min(beforeCredits,credits),liability:positive(beforeCredits-credits) };
}

export function parseCode(raw:string) {
  const text = raw.toUpperCase().replace(/\s/g,"");
  const standalone = /(?:X|W1|M1)$/.test(text);
  const code = text.replace(/(?:X|W1|M1)$/,"");
  if (!/^(K\d{1,6}|\d{1,6}[LTNM]|0T|BR|D0|D1|NT)$/.test(code)) return;
  const k = code.startsWith("K");
  const fixed:Record<string,number> = { BR:main.basicRate,D0:main.higherRate,D1:main.additionalRate,NT:0 };
  return {code,k,standalone,rate:fixed[code],freePay:(k?-1:1)*Number(code.match(/\d+/)?.[0]??0)*10};
}

// Monthly planning approximation, not HMRC payroll tables. Annual liability never uses a code.
export function payrollMonth(input:{code:string;period:number;cash:number;taxable:number;priorPay:number;priorTax:number}) {
  const c = parseCode(input.code);
  const ni = round(Math.max(0,Math.min(input.cash,4189)-1048)*.08 + Math.max(0,input.cash-4189)*.02);
  if (!c) return {ni,paye:undefined,capped:false};
  const fraction = (c.standalone?1:input.period)/12;
  const basis = Math.max(0,input.taxable+(c.standalone?0:input.priorPay)-c.freePay*fraction);
  const due = c.rate!==undefined ? input.taxable*c.rate :
    bandTax(0,basis,main.basicRateBand*fraction,main.higherRateBandCeiling*fraction,rates)-(c.standalone?0:input.priorTax);
  const limit = Math.floor(input.cash*50)/100;
  return {ni,paye:round(Math.min(due,limit)),capped:due>limit};
}

export function assessment(liability:number,payeCredit:number,paidOnAccount:number,codedOut:number) {
  const balance = round(liability-payeCredit-paidOnAccount);
  const deferred = Math.min(positive(balance),codedOut);
  // SALF303: confirmed collection under a subsequent PAYE code counts
  // towards source deductions for the instalment test, not cash paid now.
  const atSource = round(payeCredit+deferred);
  const uncollected = positive(liability-atSource);
  const instalment = uncollected<1000 || Math.round(atSource*100)*100>Math.round(liability*100)*80 ? 0 : round(uncollected/2);
  return {balance,deferred,balancing:positive(balance-deferred),instalment,
    january:round(positive(balance-deferred)+instalment),july:instalment};
}

export function pensionLimit(threshold?:number,adjusted?:number,carry?:number,mpaa?:boolean) {
  if (threshold===undefined || (threshold>200000 && adjusted===undefined)) return;
  const annual = threshold>200000 ? Math.max(10000,60000-Math.floor(Math.max(0,adjusted!-260000)/2)) : 60000;
  // DC contributions only. Carry forward cannot increase the MPAA.
  const dcLimit = mpaa===true ? 10000 : mpaa===false && carry!==undefined ? annual+carry : undefined;
  return {annual,dcLimit};
}
