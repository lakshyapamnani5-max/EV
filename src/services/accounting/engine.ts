import { CHART_OF_ACCOUNTS } from '../../constants';
import type {
  AccountDefinition,
  BusinessDatabaseState,
  JournalEntryRecord,
  JournalLine,
} from '../../types';
import { generateId, round2 } from '../../utils/format';

export interface AccountBalanceSummary {
  code: string;
  name: string;
  type: AccountDefinition['type'];
  debitTotal: number;
  creditTotal: number;
  /** Signed balance according to normal side (Dr for Asset/Expense, Cr for Liability/Equity/Income) */
  balance: number;
}

export interface TrialBalanceReport {
  rows: Array<{
    code: string;
    name: string;
    type: AccountDefinition['type'];
    debit: number;
    credit: number;
  }>;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
}

export interface ProfitAndLossReport {
  evSales: number;
  spareSales: number;
  otherIncome: number;
  creditNotesAdjustment: number;
  totalRevenue: number;
  cogsEv: number;
  cogsSpares: number;
  totalCogs: number;
  grossProfit: number;
  expenses: Array<{ code: string; name: string; amount: number }>;
  totalExpenses: number;
  netProfit: number;
}

export interface BalanceSheetReport {
  assets: Array<{ code: string; name: string; amount: number }>;
  totalAssets: number;
  liabilities: Array<{ code: string; name: string; amount: number }>;
  totalLiabilities: number;
  equity: Array<{ code: string; name: string; amount: number }>;
  netProfitRetained: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  isBalanced: boolean;
}

export function buildJournalLine(
  accountCode: string,
  debit: number,
  credit: number
): JournalLine {
  const account = CHART_OF_ACCOUNTS[accountCode];
  if (!account) {
    throw new Error(`Unknown account code: ${accountCode}`);
  }
  const d = round2(debit);
  const c = round2(credit);
  if (d < 0 || c < 0) {
    throw new Error(`Negative journal amounts are forbidden for ${accountCode}`);
  }
  return {
    accountCode,
    accountName: account.name,
    debit: d,
    credit: c,
  };
}

export function createBalancedJournalEntry(params: {
  businessId: string;
  branchId: string;
  date: string;
  sourceType: JournalEntryRecord['sourceType'];
  sourceId: string;
  narration: string;
  lines: JournalLine[];
  actorUid: string;
  operationId: string;
  isReversal?: boolean;
  reversesEntryId?: string;
}): JournalEntryRecord {
  const cleanLines = params.lines.filter((l) => l.debit > 0 || l.credit > 0);
  if (cleanLines.length < 2) {
    throw new Error('Journal entry must contain at least two non-zero lines');
  }

  const totalDebit = round2(cleanLines.reduce((sum, l) => sum + l.debit, 0));
  const totalCredit = round2(cleanLines.reduce((sum, l) => sum + l.credit, 0));

  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error(
      `Unbalanced journal entry rejected: Debit (${totalDebit}) !== Credit (${totalCredit}) for ${params.narration}`
    );
  }

  const now = Date.now();
  return {
    id: generateId('je'),
    businessId: params.businessId,
    branchId: params.branchId,
    voucherNumber: `JV-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
    date: params.date,
    sourceType: params.sourceType,
    sourceId: params.sourceId,
    narration: params.narration,
    lines: cleanLines,
    totalDebit,
    totalCredit,
    isReversal: params.isReversal,
    reversesEntryId: params.reversesEntryId,
    operationId: params.operationId,
    createdAt: now,
    updatedAt: now,
    createdBy: params.actorUid,
    updatedBy: params.actorUid,
    status: 'posted',
  };
}

export function createReversalJournalEntry(
  original: JournalEntryRecord,
  params: {
    date: string;
    narration: string;
    actorUid: string;
    operationId: string;
    sourceType: JournalEntryRecord['sourceType'];
    sourceId: string;
  }
): JournalEntryRecord {
  const reversedLines: JournalLine[] = original.lines.map((line) => ({
    accountCode: line.accountCode,
    accountName: line.accountName,
    debit: line.credit,
    credit: line.debit,
  }));

  return createBalancedJournalEntry({
    businessId: original.businessId,
    branchId: original.branchId,
    date: params.date,
    sourceType: params.sourceType,
    sourceId: params.sourceId,
    narration: params.narration,
    lines: reversedLines,
    actorUid: params.actorUid,
    operationId: params.operationId,
    isReversal: true,
    reversesEntryId: original.id,
  });
}

export function computeAccountBalances(
  journalEntries: Record<string, JournalEntryRecord>,
  dateFilter?: { from?: string; to?: string }
): Record<string, AccountBalanceSummary> {
  const balances: Record<string, AccountBalanceSummary> = {};

  for (const [code, def] of Object.entries(CHART_OF_ACCOUNTS)) {
    balances[code] = {
      code,
      name: def.name,
      type: def.type,
      debitTotal: 0,
      creditTotal: 0,
      balance: 0,
    };
  }

  for (const entry of Object.values(journalEntries || {})) {
    const entryDay = (entry.date || '').trim().slice(0, 10);
    if (dateFilter?.from && entryDay < dateFilter.from.slice(0, 10)) continue;
    if (dateFilter?.to && entryDay > dateFilter.to.slice(0, 10)) continue;
    for (const line of entry.lines) {
      const target = balances[line.accountCode];
      if (!target) continue;
      target.debitTotal = round2(target.debitTotal + line.debit);
      target.creditTotal = round2(target.creditTotal + line.credit);
    }
  }

  for (const acc of Object.values(balances)) {
    if (acc.type === 'Asset' || acc.type === 'Expense') {
      acc.balance = round2(acc.debitTotal - acc.creditTotal);
    } else {
      acc.balance = round2(acc.creditTotal - acc.debitTotal);
    }
  }

  return balances;
}

export function computeTrialBalance(
  journalEntries: Record<string, JournalEntryRecord>
): TrialBalanceReport {
  const balances = computeAccountBalances(journalEntries);
  const rows: TrialBalanceReport['rows'] = [];
  let totalDebit = 0;
  let totalCredit = 0;

  for (const acc of Object.values(balances)) {
    const netDr = round2(acc.debitTotal - acc.creditTotal);
    if (Math.abs(netDr) < 0.005) continue;
    const debit = netDr > 0 ? netDr : 0;
    const credit = netDr < 0 ? round2(Math.abs(netDr)) : 0;
    totalDebit = round2(totalDebit + debit);
    totalCredit = round2(totalCredit + credit);
    rows.push({
      code: acc.code,
      name: acc.name,
      type: acc.type,
      debit,
      credit,
    });
  }

  rows.sort((a, b) => a.code.localeCompare(b.code));
  return {
    rows,
    totalDebit,
    totalCredit,
    isBalanced: Math.abs(totalDebit - totalCredit) <= 0.01,
  };
}

export function computeProfitAndLoss(
  journalEntries: Record<string, JournalEntryRecord>,
  dateFilter?: { from?: string; to?: string }
): ProfitAndLossReport {
  const bal = computeAccountBalances(journalEntries, dateFilter);
  const evSales = bal['4001'].balance;
  const spareSales = bal['4002'].balance;
  const otherIncome = bal['4010'].balance;
  const creditNotesAdjustment = bal['4020'].balance; // negative when credit notes debited
  const totalRevenue = round2(evSales + spareSales + otherIncome + creditNotesAdjustment);

  const cogsEv = bal['5001'].balance;
  const cogsSpares = bal['5002'].balance;
  const totalCogs = round2(cogsEv + cogsSpares);
  const grossProfit = round2(totalRevenue - totalCogs);

  const operatingExpenseCodes = [
    '5100',
    '5200',
    '5300',
    '5400',
    '5500',
    '5510',
    '5520',
    '5600',
    '5700',
    '5710',
    '5800',
  ];
  const expenses = operatingExpenseCodes
    .map((code) => ({ code, name: bal[code].name, amount: bal[code].balance }))
    .filter((e) => Math.abs(e.amount) >= 0.01);

  const totalExpenses = round2(expenses.reduce((sum, e) => sum + e.amount, 0));
  const netProfit = round2(grossProfit - totalExpenses);

  return {
    evSales,
    spareSales,
    otherIncome,
    creditNotesAdjustment,
    totalRevenue,
    cogsEv,
    cogsSpares,
    totalCogs,
    grossProfit,
    expenses,
    totalExpenses,
    netProfit,
  };
}

export function computeBalanceSheet(
  journalEntries: Record<string, JournalEntryRecord>
): BalanceSheetReport {
  const bal = computeAccountBalances(journalEntries);
  const pnl = computeProfitAndLoss(journalEntries);

  const assets = Object.values(bal)
    .filter((a) => a.type === 'Asset' && Math.abs(a.balance) >= 0.01)
    .map((a) => ({ code: a.code, name: a.name, amount: a.balance }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const liabilities = Object.values(bal)
    .filter((a) => a.type === 'Liability' && Math.abs(a.balance) >= 0.01)
    .map((a) => ({ code: a.code, name: a.name, amount: a.balance }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const equity = Object.values(bal)
    .filter((a) => a.type === 'Equity' && Math.abs(a.balance) >= 0.01)
    .map((a) => ({
      code: a.code,
      name: a.name,
      amount: a.balance,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const totalAssets = round2(assets.reduce((s, a) => s + a.amount, 0));
  const totalLiabilities = round2(liabilities.reduce((s, l) => s + l.amount, 0));
  const baseEquity = round2(equity.reduce((s, e) => s + e.amount, 0));
  const totalEquity = round2(baseEquity + pnl.netProfit);
  const totalLiabilitiesAndEquity = round2(totalLiabilities + totalEquity);

  return {
    assets,
    totalAssets,
    liabilities,
    totalLiabilities,
    equity,
    netProfitRetained: pnl.netProfit,
    totalEquity,
    totalLiabilitiesAndEquity,
    isBalanced: Math.abs(totalAssets - totalLiabilitiesAndEquity) <= 0.01,
  };
}

export function getCashAndBankBalances(state: BusinessDatabaseState): {
  cashInHand: number;
  bankBalance: number;
  receivables: number;
  payables: number;
  loansReceivable: number;
  loansPayable: number;
} {
  const bal = computeAccountBalances(state.journalEntries);
  return {
    cashInHand: bal['1001'].balance,
    bankBalance: bal['1002'].balance,
    receivables: bal['1200'].balance,
    payables: bal['2001'].balance,
    loansReceivable: bal['1210'].balance,
    loansPayable: bal['2010'].balance,
  };
}

export interface InvestmentSummary {
  openingEquity: number;
  capitalIntroduced: number;
  ownerDrawings: number;
  totalInvested: number;
}

export function getInvestmentSummary(state: BusinessDatabaseState): InvestmentSummary {
  const bal = computeAccountBalances(state.journalEntries);
  const openingEquity = bal['3003'].balance;
  const capitalIntroduced = bal['3001'].balance;
  const ownerDrawings = round2(Math.max(0, -bal['3002'].balance));
  const totalInvested = round2(openingEquity + capitalIntroduced - ownerDrawings);
  return {
    openingEquity,
    capitalIntroduced,
    ownerDrawings,
    totalInvested,
  };
}
