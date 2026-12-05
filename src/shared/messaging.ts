import type { AccountType, PreparedMessage } from './types';
import { formatRupees } from './money';
import { normalizeIndianPhone } from './migrationLogic';

export type MessageTemplateType = 'PAYMENT_REMINDER' | 'PAYMENT_RECEIPT' | 'INVOICE_SHARE';

export function buildKhataMessage(params: {
  channel: 'WHATSAPP' | 'SMS';
  template: MessageTemplateType;
  shopName: string;
  shopPhone: string;
  upiId?: string;
  recipientName: string;
  recipientPhone: string;
  accountType: AccountType;
  balancePaise: number;
  amountPaise?: number;
  invoiceNumber?: string;
  entryDate?: string;
}): PreparedMessage {
  const digits = normalizeIndianPhone(params.recipientPhone);
  const waPhone = digits.length === 10 ? `91${digits}` : digits;
  const formattedBalance = formatRupees(Math.abs(params.balancePaise));
  const formattedAmount = params.amountPaise ? formatRupees(params.amountPaise) : '';

  let text = '';
  if (params.template === 'PAYMENT_REMINDER') {
    const upiLine = params.upiId ? `\nUPI ID: ${params.upiId}` : '';
    if (params.accountType === 'CUSTOMER') {
      text =
        `Namaste ${params.recipientName},\n` +
        `This is a gentle reminder from ${params.shopName}. Your current khata balance is ${formattedBalance}.\n` +
        `Please settle at your convenience.${upiLine}\n` +
        `Thank you! Contact: ${params.shopPhone}`;
    } else {
      text =
        `Hello ${params.recipientName},\n` +
        `Regarding our supplier khata at ${params.shopName}, the current recorded payable balance is ${formattedBalance}.\n` +
        `Please share the updated statement if needed. Contact: ${params.shopPhone}`;
    }
  } else if (params.template === 'PAYMENT_RECEIPT') {
    text =
      `Namaste ${params.recipientName},\n` +
      `Thank you! ${params.shopName} has recorded your payment of ${formattedAmount}` +
      `${params.entryDate ? ` on ${params.entryDate}` : ''}.\n` +
      `Updated khata balance: ${formattedBalance}.\n` +
      `Contact: ${params.shopPhone}`;
  } else {
    text =
      `Namaste ${params.recipientName},\n` +
      `GST Invoice ${params.invoiceNumber || ''} from ${params.shopName}` +
      `${formattedAmount ? ` for ${formattedAmount}` : ''} has been generated.\n` +
      `Current khata balance: ${formattedBalance}.\n` +
      `Thank you for visiting ${params.shopName}! (${params.shopPhone})`;
  }

  const encoded = encodeURIComponent(text);
  const launchUrl =
    params.channel === 'WHATSAPP'
      ? `https://wa.me/${waPhone}?text=${encoded}`
      : `sms:${digits ? `+91${digits}` : ''}?body=${encoded}`;

  return {
    channel: params.channel,
    phone_normalized: digits,
    recipient_name: params.recipientName,
    message_text: text,
    launch_url: launchUrl,
  };
}
