import PDFDocument from 'pdfkit';
import { amountInIndianWords, formatRupees } from '../../src/shared/money';
import type { Account, BusinessSettings, Invoice, LedgerEntry } from '../../src/shared/types';

function fmtRs(paise: number): string {
  // Use ASCII "Rs." inside PDFKit's built-in Helvetica font so it always renders cleanly offline without missing glyphs
  const abs = formatRupees(Math.abs(paise), { omitSymbol: true });
  return paise < 0 ? `-Rs. ${abs}` : `Rs. ${abs}`;
}

export function generateGstInvoicePdfBuffer(invoice: Invoice, settings: BusinessSettings): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - 72;
    const left = 36;
    const right = left + pageWidth;

    // Header band
    doc.rect(left, 36, pageWidth, 84).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    doc.rect(left, 36, pageWidth, 3).fillColor('#142B46').fill();
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#142B46').text(settings.shop_name.toUpperCase(), left + 12, 46);
    if (settings.tagline) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#718096').text(settings.tagline, left + 12, 66);
    }
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text(
        `${settings.address}, ${settings.city}, ${settings.state} - ${settings.pincode}`,
        left + 12,
        80,
        { width: 320 },
      );
    doc.text(`Phone: ${settings.phone}${settings.email ? `  |  ${settings.email}` : ''}`, left + 12, 96);

    // Right side pharmacy statutory info
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#0f172a')
      .text(invoice.status === 'CANCELLED' ? 'TAX INVOICE (CANCELLED)' : 'TAX INVOICE (GST)', right - 185, 46, {
        width: 175,
        align: 'right',
      });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#334155')
      .text(`GSTIN: ${settings.gstin || 'N/A'}`, right - 205, 64, { width: 195, align: 'right' })
      .text(`DL No. 1: ${settings.dl_number_1 || 'N/A'}`, right - 205, 78, { width: 195, align: 'right' })
      .text(`DL No. 2: ${settings.dl_number_2 || 'N/A'}`, right - 205, 92, { width: 195, align: 'right' });

    // Customer & Invoice meta block
    const metaTop = 128;
    doc.rect(left, metaTop, pageWidth, 68).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc.moveTo(left + pageWidth * 0.56, metaTop).lineTo(left + pageWidth * 0.56, metaTop + 68).stroke();

    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#475569').text('BILL TO', left + 10, metaTop + 8);
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a').text(invoice.account_name || 'Customer', left + 10, metaTop + 21);
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#334155')
      .text(invoice.account_address || '-', left + 10, metaTop + 36, { width: pageWidth * 0.52 })
      .text(
        `Phone: ${invoice.account_phone || '-'}${invoice.account_gstin ? `  |  GSTIN: ${invoice.account_gstin}` : ''}`,
        left + 10,
        metaTop + 52,
      );

    const metaRightX = left + pageWidth * 0.56 + 10;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#475569').text('INVOICE DETAILS', metaRightX, metaTop + 8);
    doc.font('Helvetica').fontSize(8.5).fillColor('#0f172a');
    doc.text(`Invoice No: ${invoice.invoice_number}`, metaRightX, metaTop + 22);
    doc.text(`Date: ${invoice.invoice_date}${invoice.due_date ? `   |   Due: ${invoice.due_date}` : ''}`, metaRightX, metaTop + 36);
    doc.text(`Place of Supply: ${invoice.place_of_supply || `${settings.state} (${settings.state_code})`}`, metaRightX, metaTop + 50);

    // Table header
    let y = 208;
    const cols = [
      { label: '#', x: left + 6, w: 20, align: 'left' as const },
      { label: 'Particulars / Description', x: left + 28, w: 184, align: 'left' as const },
      { label: 'HSN', x: left + 216, w: 42, align: 'left' as const },
      { label: 'Qty', x: left + 260, w: 38, align: 'right' as const },
      { label: 'Rate', x: left + 302, w: 54, align: 'right' as const },
      { label: 'Disc%', x: left + 360, w: 34, align: 'right' as const },
      { label: 'GST%', x: left + 398, w: 34, align: 'right' as const },
      { label: 'Amount', x: left + 436, w: 80, align: 'right' as const },
    ];

    doc.rect(left, y, pageWidth, 22).fillColor('#f1f5f9').fill();
    doc.rect(left, y, pageWidth, 22).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor('#0f172a');
    for (const c of cols) {
      doc.text(c.label, c.x, y + 7, { width: c.w, align: c.align });
    }
    y += 22;

    // Table rows
    const items = invoice.items || [];
    doc.font('Helvetica').fontSize(8.5).fillColor('#0f172a');
    items.forEach((item, idx) => {
      if (y > 680) {
        doc.addPage();
        y = 48;
      }
      const rowH = 22;
      doc.rect(left, y, pageWidth, rowH).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      const qtyDisplay = `${(item.quantity_milli / 1000).toFixed(item.quantity_milli % 1000 === 0 ? 0 : 2)} ${item.unit}`;

      doc.text(String(idx + 1), cols[0].x, y + 6, { width: cols[0].w });
      doc.text(item.description, cols[1].x, y + 6, { width: cols[1].w, ellipsis: true, height: 14 });
      doc.text(item.hsn_code || '3004', cols[2].x, y + 6, { width: cols[2].w });
      doc.text(qtyDisplay, cols[3].x, y + 6, { width: cols[3].w, align: 'right' });
      doc.text(formatRupees(item.rate_paise, { omitSymbol: true }), cols[4].x, y + 6, { width: cols[4].w, align: 'right' });
      doc.text(`${(item.discount_bps / 100).toFixed(1)}%`, cols[5].x, y + 6, { width: cols[5].w, align: 'right' });
      doc.text(`${(item.gst_rate_bps / 100).toFixed(1)}%`, cols[6].x, y + 6, { width: cols[6].w, align: 'right' });
      doc.text(formatRupees(item.line_total_paise, { omitSymbol: true }), cols[7].x, y + 6, { width: cols[7].w, align: 'right' });
      y += rowH;
    });

    // Summary & Totals box
    y += 10;
    const summaryLeftW = pageWidth * 0.56;
    const summaryRightX = left + summaryLeftW + 10;
    const summaryRightW = pageWidth - summaryLeftW - 10;

    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#475569').text('AMOUNT IN WORDS', left, y);
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a').text(amountInIndianWords(invoice.grand_total_paise), left, y + 13, {
      width: summaryLeftW - 8,
    });

    if (settings.bank_name || settings.upi_id) {
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#475569').text('PAYMENT DETAILS', left, y + 46);
      doc.font('Helvetica').fontSize(8.3).fillColor('#334155');
      if (settings.bank_name) {
        doc.text(`Bank: ${settings.bank_name}  |  A/C: ${settings.bank_account_no}  |  IFSC: ${settings.bank_ifsc}`, left, y + 59, {
          width: summaryLeftW - 8,
        });
      }
      if (settings.upi_id) {
        doc.text(`UPI ID: ${settings.upi_id}`, left, y + 73);
      }
    }

    const totalLines: Array<[string, string, boolean?]> = [
      ['Subtotal', fmtRs(invoice.subtotal_paise)],
      ['Discount', `- ${fmtRs(invoice.discount_paise)}`],
    ];
    if (invoice.is_interstate) {
      totalLines.push(['IGST', fmtRs(invoice.igst_paise)]);
    } else {
      totalLines.push(['CGST', fmtRs(invoice.cgst_paise)]);
      totalLines.push(['SGST', fmtRs(invoice.sgst_paise)]);
    }
    if (invoice.round_off_paise !== 0) {
      totalLines.push(['Round Off', fmtRs(invoice.round_off_paise)]);
    }
    totalLines.push(['Grand Total', fmtRs(invoice.grand_total_paise), true]);
    totalLines.push(['Amount Paid', fmtRs(invoice.paid_paise)]);
    totalLines.push(['Balance Due', fmtRs(invoice.balance_due_paise), true]);

    let ty = y;
    for (const [label, val, bold] of totalLines) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9.5 : 8.5).fillColor(bold ? '#0f172a' : '#334155');
      doc.text(label, summaryRightX, ty, { width: summaryRightW * 0.5 });
      doc.text(val, summaryRightX + summaryRightW * 0.5, ty, { width: summaryRightW * 0.5, align: 'right' });
      ty += bold ? 16 : 14;
    }

    // Footer Terms & Signatory
    const footerY = Math.max(y + 106, ty + 20);
    doc.moveTo(left, footerY).lineTo(right, footerY).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#475569').text('TERMS & CONDITIONS', left, footerY + 8);
    doc.font('Helvetica').fontSize(7.8).fillColor('#475569').text(settings.terms_text || '', left, footerY + 20, {
      width: summaryLeftW - 8,
    });

    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text(`For ${settings.shop_name}`, right - 180, footerY + 12, { width: 180, align: 'right' });
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text('Authorized Signatory', right - 180, footerY + 52, { width: 180, align: 'right' });

    doc.end();
  });
}

export function generateAccountStatementPdfBuffer(params: {
  account: Account;
  settings: BusinessSettings;
  from: string;
  to: string;
  opening_balance_paise: number;
  total_debit_paise: number;
  total_credit_paise: number;
  closing_balance_paise: number;
  entries: LedgerEntry[];
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 36;
    const pageWidth = doc.page.width - 72;

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#142B46').text(params.settings.shop_name, left, 36);
    doc.font('Helvetica').fontSize(8.5).fillColor('#718096').text(
      `${params.settings.address}, ${params.settings.city} · Phone: ${params.settings.phone}`,
      left,
      55,
    );
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(
      `${params.account.account_type === 'CUSTOMER' ? 'CUSTOMER' : 'SUPPLIER'} KHATA STATEMENT`,
      left,
      78,
    );
    doc.font('Helvetica').fontSize(9).fillColor('#334155').text(
      `Account: ${params.account.name} (${params.account.phone || 'No phone'})   |   Period: ${params.from} to ${params.to}`,
      left,
      96,
    );

    // Summary row
    doc.rect(left, 114, pageWidth, 34).fillColor('#f8fafc').fill();
    doc.rect(left, 114, pageWidth, 34).strokeColor('#cbd5e1').lineWidth(0.7).stroke();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0f172a');
    doc.text(`Opening: ${fmtRs(params.opening_balance_paise)}`, left + 10, 126);
    doc.text(`Total Debit: ${fmtRs(params.total_debit_paise)}`, left + 145, 126);
    doc.text(`Total Credit: ${fmtRs(params.total_credit_paise)}`, left + 275, 126);
    doc.text(`Closing: ${fmtRs(params.closing_balance_paise)}`, left + 400, 126);

    let y = 160;
    doc.rect(left, y, pageWidth, 20).fillColor('#f1f5f9').fill();
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor('#0f172a');
    doc.text('Date', left + 6, y + 6, { width: 62 });
    doc.text('Particulars / Ref', left + 70, y + 6, { width: 196 });
    doc.text('Debit', left + 270, y + 6, { width: 78, align: 'right' });
    doc.text('Credit', left + 352, y + 6, { width: 78, align: 'right' });
    doc.text('Balance', left + 434, y + 6, { width: 82, align: 'right' });
    y += 20;

    doc.font('Helvetica').fontSize(8.2).fillColor('#0f172a');
    for (const entry of params.entries) {
      if (y > 750) {
        doc.addPage();
        y = 44;
      }
      doc.rect(left, y, pageWidth, 20).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      const desc = `${entry.entry_type}${entry.reference_no ? ` · ${entry.reference_no}` : ''}${entry.notes ? ` — ${entry.notes}` : ''}`;
      doc.text(entry.entry_date, left + 6, y + 6, { width: 62 });
      doc.text(desc, left + 70, y + 6, { width: 196, ellipsis: true, height: 12 });
      doc.text(entry.direction === 'DR' ? formatRupees(entry.amount_paise, { omitSymbol: true }) : '-', left + 270, y + 6, {
        width: 78,
        align: 'right',
      });
      doc.text(entry.direction === 'CR' ? formatRupees(entry.amount_paise, { omitSymbol: true }) : '-', left + 352, y + 6, {
        width: 78,
        align: 'right',
      });
      doc.text(formatRupees(entry.running_balance_paise, { omitSymbol: true }), left + 434, y + 6, {
        width: 82,
        align: 'right',
      });
      y += 20;
    }

    doc.end();
  });
}
