import test from 'node:test';
import assert from 'node:assert/strict';
import {
  amountInIndianWords,
  calculateInvoiceTotals,
  computeSignedBalanceDelta,
  formatInvoiceNumber,
  formatRupees,
  getFinancialYear,
  rupeesToPaise,
} from './money';
import { decryptBackupBuffer, encryptBackupBuffer } from './cryptoBackup';
import { analyzeLegacyDataset, normalizeIndianPhone } from './migrationLogic';
import { buildKhataMessage } from './messaging';

test('integer-paise GST calculation splits CGST and SGST accurately for intra-state invoices', () => {
  const result = calculateInvoiceTotals(
    [
      {
        description: 'Telma 40mg',
        hsn_code: '3004',
        quantity: 2,
        unit: 'Strip',
        rate_paise: 24550,
        discount_bps: 1000, // 10%
        gst_rate_bps: 1200, // 12%
      },
    ],
    false,
    true,
  );

  assert.equal(result.subtotal_paise, 49100);
  assert.equal(result.discount_paise, 4910);
  const taxable = 44190;
  assert.equal(result.lines[0].taxable_paise, taxable);
  const expectedTax = Math.round((taxable * 1200) / 10000); // 5303
  assert.equal(result.cgst_paise + result.sgst_paise, expectedTax);
  assert.equal(result.igst_paise, 0);
  assert.equal(result.exact_total_paise, taxable + expectedTax);
  assert.equal(result.grand_total_paise % 100, 0);
  assert.equal(result.exact_total_paise + result.round_off_paise, result.grand_total_paise);
});

test('inter-state GST invoice allocates full tax to IGST', () => {
  const result = calculateInvoiceTotals(
    [
      {
        description: 'Surgical Gloves Box',
        hsn_code: '4015',
        quantity: 1,
        unit: 'Box',
        rate_paise: 100000,
        discount_bps: 0,
        gst_rate_bps: 1800,
      },
    ],
    true,
    false,
  );

  assert.equal(result.cgst_paise, 0);
  assert.equal(result.sgst_paise, 0);
  assert.equal(result.igst_paise, 18000);
  assert.equal(result.grand_total_paise, 118000);
});

test('customer and supplier balance sign conventions match khata accounting', () => {
  assert.equal(computeSignedBalanceDelta('CUSTOMER', 'DR', 50000), 50000);
  assert.equal(computeSignedBalanceDelta('CUSTOMER', 'CR', 50000), -50000);
  assert.equal(computeSignedBalanceDelta('SUPPLIER', 'CR', 50000), 50000);
  assert.equal(computeSignedBalanceDelta('SUPPLIER', 'DR', 50000), -50000);
});

test('financial year, invoice numbering, and Indian currency formatting work accurately', () => {
  assert.equal(getFinancialYear('2026-03-31', 4), '2025-26');
  assert.equal(getFinancialYear('2026-04-01', 4), '2026-27');
  assert.equal(formatInvoiceNumber('HP', '2026-27', 7), 'HP/2026-27/0007');
  assert.equal(rupeesToPaise('1250.75'), 125075);
  assert.equal(formatRupees(125075), '₹1,250.75');
  assert.equal(amountInIndianWords(125050), 'Rupees One Thousand Two Hundred Fifty and Fifty Paise Only');
});

test('AES-256-GCM backup envelope round-trips cleanly and rejects wrong passphrase or tampering', () => {
  const samplePayload = Buffer.from('SQLite format 3\0mock-database-bytes-1234567890');
  const { envelope, plaintextSha256 } = encryptBackupBuffer(samplePayload, 'pharmacy-secret-2026');

  const decrypted = decryptBackupBuffer(envelope, 'pharmacy-secret-2026');
  assert.equal(decrypted.plaintextSha256, plaintextSha256);
  assert.equal(decrypted.plaintext.equals(samplePayload), true);

  assert.throws(() => decryptBackupBuffer(envelope, 'wrong-passphrase'), /Decryption failed/);

  const tampered = Buffer.from(envelope);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => decryptBackupBuffer(tampered, 'pharmacy-secret-2026'), /Decryption failed/);
});

test('migration analyzer detects phone duplicates, invoice conflicts, and balance discrepancies', () => {
  assert.equal(normalizeIndianPhone('+91 98291-45021'), '9829145021');

  const result = analyzeLegacyDataset(
    {
      accounts: [
        {
          legacy_id: 'and-1',
          account_type: 'CUSTOMER',
          name: 'Rajeshwar Sharma',
          phone: '+91 9829145021',
          address: '',
          gstin: '',
          notes: '',
          opening_balance_paise: 0,
          reported_balance_paise: 99900,
        },
        {
          legacy_id: 'and-2',
          account_type: 'CUSTOMER',
          name: 'Brand New Customer',
          phone: '9999888877',
          address: '',
          gstin: '',
          notes: '',
          opening_balance_paise: 0,
          reported_balance_paise: 50000,
        },
      ],
      invoices: [
        {
          legacy_id: 'inv-1',
          invoice_number: 'HP/2026-27/0001',
          account_legacy_id: 'and-1',
          invoice_date: '2026-04-05',
          grand_total_paise: 77700,
          paid_paise: 0,
          items: [],
        },
      ],
      ledger_entries: [
        {
          legacy_id: 'led-1',
          account_legacy_id: 'and-2',
          entry_type: 'DEBIT',
          direction: 'DR',
          amount_paise: 50000,
          entry_date: '2026-04-05',
        },
      ],
    },
    {
      accounts: [
        {
          id: 'desk-1',
          account_type: 'CUSTOMER',
          name: 'Rajeshwar Sharma',
          phone: '9829145021',
          legacy_android_id: null,
        },
      ],
      invoices: [
        {
          id: 'desk-inv-1',
          invoice_number: 'HP/2026-27/0001',
          grand_total_paise: 50000,
          legacy_android_id: null,
        },
      ],
      ledger_entries: [],
    },
  );

  assert.equal(result.counts.accounts_new, 1);
  assert.equal(result.counts.accounts_duplicate, 1);
  assert.equal(result.counts.conflicts_count, 2); // 1 duplicate phone + 1 invoice total mismatch
  assert.equal(result.totals.balance_discrepancies.length, 1);
  assert.equal(result.totals.balance_discrepancies[0].account_name, 'Rajeshwar Sharma');
});

test('WhatsApp and SMS message builder formats Indian phone and live balance cleanly', () => {
  const msg = buildKhataMessage({
    channel: 'WHATSAPP',
    template: 'PAYMENT_REMINDER',
    shopName: 'Happy Pharmacy',
    shopPhone: '+91 98290 11223',
    upiId: 'happypharmacy@sbi',
    recipientName: 'Rajeshwar Sharma',
    recipientPhone: '09829145021',
    accountType: 'CUSTOMER',
    balancePaise: 124500,
  });

  assert.equal(msg.phone_normalized, '9829145021');
  assert.match(msg.launch_url, /^https:\/\/wa\.me\/919829145021\?text=/);
  assert.match(msg.message_text, /₹1,245\.00/);
  assert.match(msg.message_text, /happypharmacy@sbi/);
});
