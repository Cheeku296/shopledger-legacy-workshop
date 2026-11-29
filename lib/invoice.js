var config = require('../config');
var pricing = require('./pricing');
var tax = require('./tax');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

function billedStatusLabel(status) {
  if (status === 'inferred') return ' (Inferred)';
  if (status === 'estimated') return ' (Estimate)';
  return '';
}

// added for the accountant, 2021-11 (Neha)
exports.computeInvoiceFigures = function (order) {
  var items = order.items || [];
  var calculated = pricing.computeTotals(items, order.coupon || '');
  var inferredSubtotal = order.subtotal == null && order.discount != null && order.tax != null && order.total != null
    ? round2(Number(order.total) + Number(order.discount) - Number(order.tax))
    : null;
  var billedSubtotalReconstructable = order.subtotal != null ||
    (inferredSubtotal != null && inferredSubtotal >= 0 && inferredSubtotal >= Number(order.discount));
  var billedSubtotal = order.subtotal != null
    ? round2(order.subtotal)
    : (billedSubtotalReconstructable ? inferredSubtotal : calculated.subtotal);
  var billedSubtotalStatus = order.subtotal != null ? 'recorded' :
    (billedSubtotalReconstructable ? 'inferred' : 'estimated');
  var inferredDiscount = order.discount == null && order.tax != null && order.total != null
    ? round2(billedSubtotal + Number(order.tax) - Number(order.total))
    : null;
  var estimatedDiscount = pricing.discount(billedSubtotal, order.coupon || '');
  var billedDiscountReconstructable = order.discount != null ||
    (inferredDiscount != null && inferredDiscount >= 0 && inferredDiscount <= billedSubtotal);
  var billedDiscount = order.discount != null
    ? round2(order.discount)
    : (billedDiscountReconstructable ? inferredDiscount : estimatedDiscount);
  var billedDiscountStatus = order.discount != null ? 'recorded' :
    (billedDiscountReconstructable && billedSubtotalStatus !== 'estimated' ? 'inferred' : 'estimated');
  var lineGstAllocationUsable = billedSubtotal >= 0 && billedDiscount >= 0 && billedDiscount <= billedSubtotal;
  var lineGstReconstructable = lineGstAllocationUsable &&
    billedSubtotalStatus !== 'estimated' && billedDiscountStatus !== 'estimated';
  var discountRatio = lineGstAllocationUsable && billedSubtotal > 0 ? billedDiscount / billedSubtotal : 0;
  var lineRows = calculated.lines.map(function (line, index) {
    var item = items[index];
    var lineTax = line.tax;

    if (lineGstAllocationUsable &&
      (billedDiscount !== calculated.discount || billedSubtotal !== calculated.subtotal)) {
      var lineDiscount = round2(line.gross * discountRatio);
      var lineTaxable = round2(line.gross - lineDiscount);
      lineTax = round2(lineTaxable * tax.getRateForItem(item));
    }

    return {
      name: line.name,
      sku: item.sku || '-',
      hsn: item.hsn || '-',
      qty: item.qty,
      price: item.price,
      gstPercent: line.gstPercent,
      line: line.gross,
      lineTax: lineTax
    };
  });
  var lineTaxTotal = round2(lineRows.reduce(function (sum, line) {
    return sum + line.lineTax;
  }, 0));
  var inferredTax = order.tax == null && order.discount != null && order.total != null
    ? round2(Number(order.total) - billedSubtotal + Number(order.discount))
    : null;
  var inferredTaxUsable = inferredTax != null && inferredTax >= 0 && billedSubtotalStatus !== 'estimated';
  var billedTaxReconstructable = order.tax != null || inferredTaxUsable;
  var billedTax = order.tax != null
    ? round2(order.tax)
    : (inferredTaxUsable ? inferredTax : lineTaxTotal);
  var billedTaxStatus = order.tax != null ? 'recorded' :
    (billedTaxReconstructable && billedSubtotalStatus !== 'estimated' && billedDiscountStatus !== 'estimated'
      ? 'inferred'
      : 'estimated');
  var billedTotal = order.total == null
    ? round2(billedSubtotal - billedDiscount + billedTax)
    : round2(order.total);
  var billedTotalStatus = order.total != null ? 'recorded' :
    (billedSubtotalStatus !== 'estimated' && billedDiscountStatus !== 'estimated' && billedTaxStatus !== 'estimated'
      ? 'inferred'
      : 'estimated');
  var split = tax.splitCgstSgst(billedTax);
  var subtotalMismatch = Math.abs(round2(calculated.subtotal - billedSubtotal)) >= 0.01;
  var discountMismatch = Math.abs(round2(calculated.discount - billedDiscount)) >= 0.01;

  return {
    subtotal: calculated.subtotal,
    discount: calculated.discount,
    tax: calculated.tax,
    cgst: calculated.cgst,
    sgst: calculated.sgst,
    total: calculated.total,
    billed: {
      subtotal: billedSubtotal,
      subtotalStatus: billedSubtotalStatus,
      discount: billedDiscount,
      discountReconstructable: billedDiscountReconstructable,
      discountStatus: billedDiscountStatus,
      tax: billedTax,
      taxReconstructable: billedTaxReconstructable,
      taxStatus: billedTaxStatus,
      cgst: split.cgst,
      sgst: split.sgst,
      total: billedTotal,
      totalStatus: billedTotalStatus
    },
    recorded: {
      subtotal: order.subtotal != null,
      discount: order.discount != null,
      tax: order.tax != null,
      total: order.total != null
    },
    subtotalMismatch: subtotalMismatch,
    discountMismatch: discountMismatch,
    discountReconstructable: billedDiscountReconstructable,
    lineGstReconstructable: lineGstReconstructable,
    lineTaxTotal: lineTaxTotal,
    lineTaxMismatch: !lineGstReconstructable || !billedTaxReconstructable ||
      Math.abs(round2(lineTaxTotal - billedTax)) >= 0.01,
    rows: lineRows
  };
};

exports.render = function (order) {
  var calc = exports.computeInvoiceFigures(order);
  var billed = calc.billed;
  var rowsHtml = '';

  calc.rows.forEach(function (r, idx) {
    rowsHtml += '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td><strong>' + esc(r.name) + '</strong><div style="font-size:11px;color:#64748b">SKU: ' + esc(r.sku) + '</div></td>' +
      '<td>' + esc(r.hsn) + '</td>' +
      '<td class="r">' + r.qty + '</td>' +
      '<td class="r">₹' + r.price.toFixed(2) + '</td>' +
      '<td class="r">' + r.gstPercent + '%</td>' +
      '<td class="r">₹' + r.lineTax.toFixed(2) + '</td>' +
      '<td class="r"><strong>₹' + r.line.toFixed(2) + '</strong></td>' +
      '</tr>';
  });

  var ledgerDiff = round2(calc.total - billed.total);
  var mismatchBanner = '';
  if (Math.abs(ledgerDiff) >= 0.01 && billed.totalStatus !== 'estimated') {
    mismatchBanner = '<div class="warn-box">' +
      '<strong>Accountant Reconciliation Notice:</strong> Invoice computed total (₹' + calc.total.toFixed(2) + ') ' +
      'differs from billed total (₹' + billed.total.toFixed(2) + ') by ' +
      (ledgerDiff > 0 ? '+₹' : '-₹') + Math.abs(ledgerDiff).toFixed(2) + '.' +
      '</div>';
  }

  var breakdownIssues = [];
  var missingFields = Object.keys(calc.recorded).filter(function (key) {
    return !calc.recorded[key];
  });
  if (missingFields.length) {
    breakdownIssues.push('Stored billed fields are missing for ' + missingFields.join(', ') +
      '; missing values are reconstructed where possible and otherwise estimated from current data.');
  }
  if (calc.subtotalMismatch) {
    breakdownIssues.push('Current line subtotal ₹' + calc.subtotal.toFixed(2) +
      ' differs from billed subtotal ₹' + billed.subtotal.toFixed(2) + '.');
  }
  if (calc.discountMismatch) {
    breakdownIssues.push('Current coupon discount ₹' + calc.discount.toFixed(2) +
      ' differs from billed discount ₹' + billed.discount.toFixed(2) + '.');
  }
  if (!calc.billed.discountReconstructable) {
    breakdownIssues.push('The billed discount cannot be reconstructed from the available figures; the current coupon calculation is shown.');
  }
  if (calc.lineTaxMismatch) {
    var gstSource = calc.billed.taxStatus === 'recorded' ? 'recorded billed GST' :
      (calc.billed.taxStatus === 'inferred' ? 'inferred billed GST' : 'current estimate for unresolved billed GST');
    breakdownIssues.push('Current line GST amounts total ₹' + calc.lineTaxTotal.toFixed(2) +
      ', while the ' + gstSource + ' is ₹' + billed.tax.toFixed(2) + '.');
  }
  if (!calc.lineGstReconstructable) {
    breakdownIssues.push('The stored billed subtotal and discount cannot support a reliable line GST allocation; line GST uses current pricing.');
  }
  if (!calc.billed.taxReconstructable) {
    breakdownIssues.push('The billed GST cannot be reconstructed from the available figures; displayed GST uses current line-tax rules.');
  }
  var displayedBreakdownTotal = round2(billed.subtotal - billed.discount + billed.tax);
  if (Math.abs(round2(displayedBreakdownTotal - billed.total)) >= 0.01) {
    breakdownIssues.push('Displayed billed breakdown total ₹' + displayedBreakdownTotal.toFixed(2) +
      ' does not match billed total ₹' + billed.total.toFixed(2) + '.');
  }
  var breakdownNotice = breakdownIssues.length
    ? '<div class="warn-box"><strong>Invoice Breakdown Reconciliation Notice:</strong> ' + breakdownIssues.join(' ') + '</div>'
    : '';
  var orderTaxNote = calc.billed.taxStatus === 'recorded'
    ? 'only the order-level GST total was stored.'
    : (calc.billed.taxStatus === 'inferred'
      ? 'the order-level GST total is inferred from stored amounts.'
      : 'the order-level GST amount is an estimate based on current data.');
  var lineTaxNote = calc.lineGstReconstructable
    ? 'Line GST is reconstructed from current HSN rates; ' + orderTaxNote
    : 'Line GST amounts are estimates based on current HSN rates because the billed subtotal or discount is estimated; ' + orderTaxNote;
  var billedTaxLabel = calc.billed.taxStatus === 'recorded' ? 'CGST + SGST (Total GST)' :
    (calc.billed.taxStatus === 'inferred' ? 'GST (Inferred)' : 'GST (Current Estimate)');
  var lineTaxLabel = calc.lineGstReconstructable ? 'GST Amt (Reconstructed)' : 'GST Amt (Estimate)';
  var billedSubtotalLabel = 'Gross Subtotal' + billedStatusLabel(billed.subtotalStatus);
  var billedDiscountLabel = 'Coupon Discount (' + esc(order.coupon) + ')' + billedStatusLabel(billed.discountStatus);
  var billedTotalLabel = 'Invoice Total' + billedStatusLabel(billed.totalStatus);

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Tax Invoice #' + order.id + ' - ' + esc(config.shop.name) + '</title>' +
    '<style>' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:32px 16px}' +
    '.sheet{max-width:780px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:32px;box-shadow:0 4px 12px rgba(15,23,42,0.06)}' +
    '.hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:18px;margin-bottom:20px}' +
    '.shop-title{font-size:22px;font-weight:700;margin:0 0 4px 0;color:#0f172a}' +
    '.meta{font-size:13px;color:#475569;line-height:1.5}' +
    '.badge{display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;text-transform:uppercase;background:#e2e8f0;color:#1e293b}' +
    '.info-grid{display:flex;justify-content:space-between;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:14px 18px;margin-bottom:20px;font-size:13px}' +
    'table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px}' +
    'th{background:#f1f5f9;color:#334155;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:0.03em;padding:10px 8px;border-bottom:2px solid #cbd5e1;text-align:left}' +
    'td{padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}' +
    '.r{text-align:right}' +
    '.totals-wrap{display:flex;justify-content:flex-end}' +
    '.totals-table{width:320px;font-size:13px}' +
    '.totals-table td{padding:6px 8px;border-bottom:1px solid #f1f5f9}' +
    '.totals-table tr.grand td{font-size:16px;font-weight:700;border-top:2px solid #0f172a;border-bottom:none;padding-top:10px}' +
    '.invoice-note{margin:-8px 0 18px;color:#64748b;font-size:12px}' +
    '.warn-box{margin-top:20px;padding:12px 16px;background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;color:#991b1b;font-size:13px;border-radius:4px}' +
    '.actions{margin-top:24px;padding-top:16px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748b}' +
    '.btn-print{background:#0f172a;color:#fff;border:none;padding:8px 16px;border-radius:5px;cursor:pointer;font-size:13px;font-weight:600}' +
    '@media print{body{background:#fff;padding:0}.sheet{border:none;box-shadow:none;padding:0}.btn-print{display:none}}' +
    '</style></head><body>' +
    '<div class="sheet">' +
    '<div class="hdr">' +
    '<div><h1 class="shop-title">' + esc(config.shop.name) + '</h1>' +
    '<div class="meta">' + esc(config.shop.address) + '<br>Phone: ' + esc(config.shop.phone) + '<br><strong>GSTIN: ' + esc(config.shop.gstin) + '</strong> &middot; State: ' + esc(config.shop.stateCode) + '</div></div>' +
    '<div style="text-align:right"><span class="badge">Tax Invoice</span>' +
    '<h2 style="margin:8px 0 2px 0;font-size:18px">INV-' + order.id + '</h2>' +
    '<div class="meta">Date: ' + esc(order.date) + '<br>Status: ' + esc((order.status || 'completed').toUpperCase()) + '</div></div>' +
    '</div>' +
    '<div class="info-grid">' +
    '<div><strong>Billed To:</strong><br>' + esc(order.customer || 'Walk-in Customer') + '</div>' +
    '<div><strong>Payment Mode:</strong><br>' + esc((order.paymentMode || 'cash').toUpperCase()) + '</div>' +
    '<div><strong>Promo Applied:</strong><br>' + (order.coupon ? esc(order.coupon) : 'None') + '</div>' +
    '</div>' +
    '<table><thead><tr><th>#</th><th>Item Description</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST % (Current)</th><th class="r">' + lineTaxLabel + '</th><th class="r">Line Gross</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    '<div class="invoice-note">' + lineTaxNote + '</div>' +
    '<div class="totals-wrap"><table class="totals-table">' +
    '<tr><td>' + billedSubtotalLabel + '</td><td class="r">₹' + billed.subtotal.toFixed(2) + '</td></tr>' +
    '<tr><td>' + billedTaxLabel + '</td><td class="r">₹' + billed.tax.toFixed(2) + '</td></tr>' +
    (billed.discount ? '<tr><td>' + billedDiscountLabel + '</td><td class="r" style="color:#16a34a">-₹' + billed.discount.toFixed(2) + '</td></tr>' : '') +
    '<tr class="grand"><td>' + billedTotalLabel + '</td><td class="r">₹' + billed.total.toFixed(2) + '</td></tr>' +
    '</table></div>' +
    mismatchBanner +
    breakdownNotice +
    '<div class="actions">' +
    '<span>Computer generated tax invoice &middot; Subject to Pune Jurisdiction</span>' +
    '<button class="btn-print" onclick="window.print()">Print Invoice</button>' +
    '</div>' +
    '</div></body></html>';
};
