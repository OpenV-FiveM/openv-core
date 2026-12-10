import {
  KERNEL_COMMANDS,
  TRANSACTION_CATEGORIES,
  type CorrelationId,
  type LedgerAccountId,
  type LedgerTransactionId,
  type TransactionCategory,
  type TransferReceipt,
} from '@openv/contracts';
import { formatMinorUnits, parseMajorUnits } from '@openv/shared';
import { balanceMismatches, trialBalance } from '../../../runtime/db/ledger.ts';
import { kernel } from '../../../runtime/kernel.ts';
import {
  listAccounts,
  openAccount,
  reverse,
  systemAccount,
  transfer,
} from '../../../runtime/ledger/ledger.ts';

const ACTOR = 'system:console';
const USAGE = [
  'ledger accounts <owner>                         e.g. ledger accounts account:1',
  'ledger open <owner> <kind>                      kinds: cash bank society treasury escrow',
  'ledger mint <account> <amount> <reason…>        creates money from system:mint',
  'ledger sink <account> <amount> <reason…>        removes money to system:sink',
  'ledger transfer <from> <to> <amount> [category] default category transfer.p2p',
  'ledger reverse <transaction> <reason…>',
  'ledger verify',
];

/** A positive whole number, or NaN so the ledger refuses it before touching the database. */
const id = (text: string | undefined) => (text && /^\d+$/.test(text) ? Number(text) : Number.NaN);

const fresh = () => ({ idempotencyKey: kernel.newId(), correlationId: kernel.newId() as CorrelationId });

function printReceipt(r: TransferReceipt): void {
  console.log(
    `transaction ${r.transactionId} (${r.category}): ${formatMinorUnits(r.gross)}` +
      (r.tax > 0 ? `, tax ${formatMinorUnits(r.tax)}` : ''),
  );
  for (const e of r.entries) {
    console.log(
      `  account ${e.account}: ${e.delta > 0 ? '+' : ''}${formatMinorUnits(e.delta)} → ${formatMinorUnits(e.balanceAfter)}`,
    );
  }
}

const show = (
  result: { ok: true; value: TransferReceipt } | { ok: false; reason: string; message?: string },
) =>
  result.ok
    ? printReceipt(result.value)
    : console.log(`refused: ${result.reason}${result.message ? ` (${result.message})` : ''}`);

async function run(args: string[]): Promise<void> {
  const [verb, a, b, c, ...rest] = args;
  switch (verb) {
    case 'accounts': {
      if (!a) break;
      const accounts = await listAccounts(a);
      if (!accounts.ok) return console.log(`failed: ${accounts.reason}`);
      if (accounts.value.length === 0) return console.log(`no accounts for ${a}`);
      for (const acc of accounts.value) {
        console.log(
          `account ${acc.id}  ${acc.kind.padEnd(11)} ${formatMinorUnits(acc.balance).padStart(14)} ${acc.currency}${acc.frozen ? '  FROZEN' : ''}`,
        );
      }
      return;
    }
    case 'open': {
      if (!a || !b) break;
      const opened = await openAccount(a, b, ACTOR, kernel.newId() as CorrelationId);
      return console.log(
        opened.ok ? `opened account ${opened.value.id} (${b}) for ${a}` : `refused: ${opened.reason}`,
      );
    }
    case 'mint':
    case 'sink': {
      const amount = b ? parseMajorUnits(b) : null;
      const memo = [c, ...rest].filter(Boolean).join(' ');
      if (!a || amount === null || !memo) break;
      const system = await systemAccount(verb === 'mint' ? 'system_mint' : 'system_sink');
      if (system === null) return console.log('refused: system account missing (run doctor)');
      const account = id(a) as LedgerAccountId;
      return show(
        await transfer({
          from: verb === 'mint' ? system : account,
          to: verb === 'mint' ? account : system,
          gross: amount,
          category: verb === 'mint' ? 'mint.admin' : 'sink.admin',
          actor: ACTOR,
          memo,
          ...fresh(),
        }),
      );
    }
    case 'transfer': {
      const amount = c ? parseMajorUnits(c) : null;
      const category = (rest[0] ?? 'transfer.p2p') as TransactionCategory;
      if (!a || !b || amount === null) break;
      if (!TRANSACTION_CATEGORIES.includes(category))
        return console.log(`unknown category; use one of ${TRANSACTION_CATEGORIES.join(', ')}`);
      return show(
        await transfer({
          from: id(a) as LedgerAccountId,
          to: id(b) as LedgerAccountId,
          gross: amount,
          category,
          actor: ACTOR,
          ...fresh(),
        }),
      );
    }
    case 'reverse': {
      const reason = [b, c, ...rest].filter(Boolean).join(' ');
      if (!a) break;
      return show(
        await reverse({
          transactionId: id(a) as LedgerTransactionId,
          actor: ACTOR,
          memo: reason,
          ...fresh(),
        }),
      );
    }
    case 'verify': {
      const trial = await trialBalance(kernel.db);
      const mismatches = await balanceMismatches(kernel.db);
      if (!trial.ok || !mismatches.ok) return console.log('failed: database unavailable');
      console.log(
        `${trial.value.accounts} accounts, balances sum to ${formatMinorUnits(trial.value.total as never)}`,
      );
      for (const m of mismatches.value)
        console.log(`  account ${m.id}: cached ${m.cached}, entries ${m.actual}`);
      console.log(trial.value.total === 0 && mismatches.value.length === 0 ? 'OK' : 'NOT BALANCED');
      return;
    }
  }
  for (const line of USAGE) console.log(line);
}

RegisterCommand(
  KERNEL_COMMANDS.ledger,
  (source: number, args: string[]) => {
    if (source !== 0) return;
    run(args).catch((error: unknown) => console.error(`ledger: ${String(error)}`));
  },
  true,
);
