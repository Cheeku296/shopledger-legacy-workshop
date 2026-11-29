const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(items, coupon) {
  const totals = pricing.computeTotals(items, coupon);
  return {
    items: items,
    coupon: coupon,
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  };
}

test('Invoice figures match the stored totals and GST for reproduced order 1004', function () {
  const order = {
    items: [
      { name: 'Cold-Pressed Groundnut Oil 5L', sku: 'OIL-002', hsn: '1508', price: 1120, qty: 2 }
    ],
    coupon: 'SAVE10',
    subtotal: 2240,
    discount: 150,
    tax: 104.5,
    total: 2194.5
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual({
    subtotal: figures.billed.subtotal,
    discount: figures.billed.discount,
    tax: figures.billed.tax,
    cgst: figures.billed.cgst,
    sgst: figures.billed.sgst,
    total: figures.billed.total,
    gstPercent: figures.rows[0].gstPercent,
    lineTax: figures.rows[0].lineTax
  }, {
    subtotal: order.subtotal,
    discount: order.discount,
    tax: order.tax,
    cgst: 52.25,
    sgst: 52.25,
    total: order.total,
    gstPercent: 5,
    lineTax: 104.5
  });

  const html = invoice.render(order);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
  assert.match(html, /GST Amt \(Reconstructed\)/);
  assert.match(html, /Line GST is reconstructed from current HSN rates/);
  assert.match(html, /Invoice Total<\/td><td class="r">.*2194\.50/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">.*104\.50/);
});

test('Invoice uses the same HSN GST slab as checkout', function () {
  const items = [
    { name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, qty: 2 }
  ];
  const order = billedOrder(items, '');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 10);
  assert.equal(figures.lineTaxTotal, order.tax);
  assert.equal(figures.lineTaxMismatch, false);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.total, order.total);
});

test('Invoice applies the recorded SAVE10 discount and checkout tax calculation', function () {
  const items = [
    { name: 'Tea', sku: 'TEA', hsn: '0902', price: 5000, qty: 1 }
  ];
  const order = billedOrder(items, 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 873);
  assert.equal(order.total, 5723);
  assert.equal(figures.discount, order.discount);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.total, order.total);
  assert.equal(figures.rows[0].lineTax, 873);
});

test('Invoice line GST rounding matches checkout rounding', function () {
  const items = Array.from({ length: 4 }, function (_, index) {
    return {
      name: 'Small item ' + index,
      hsn: '1006',
      gstRate: 5,
      price: 0.09,
      qty: 1
    };
  });
  const order = billedOrder(items, '');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.tax, order.tax);
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0, 0, 0, 0]);
  assert.equal(figures.cgst, 0);
  assert.equal(figures.sgst, 0);
  assert.equal(figures.total, order.total);
});

test('Invoice keeps a historical discount and GST when its coupon is now inactive', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    discount: 20,
    tax: 14.4,
    total: 94.4
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(coupons.calculateDiscount(order.subtotal, order.coupon), 0);
  assert.equal(figures.discount, 0);
  assert.equal(figures.tax, 18);
  assert.equal(figures.total, 118);
  assert.equal(figures.billed.discount, order.discount);
  assert.equal(figures.billed.tax, order.tax);
  assert.equal(figures.billed.total, order.total);
  assert.equal(figures.rows[0].gstPercent, 18);
  assert.equal(figures.rows[0].lineTax, order.tax);
  assert.equal(figures.lineTaxMismatch, false);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">.*94\.40/);
  assert.match(html, /Invoice computed total \(.*118\.00\)/);
});

test('Invoice reconstructs a missing historical discount from stored billed amounts', function () {
  const order = {
    id: 9001,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    tax: 14.4,
    total: 94.4
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.discount, 20);
  assert.equal(figures.billed.total, 94.4);
  assert.equal(figures.recorded.discount, false);
  assert.equal(figures.rows[0].lineTax, 14.4);

  const html = invoice.render(order);
  assert.match(html, /Coupon Discount \(DIWALI20\) \(Inferred\)<\/td><td class="r" style="color:#16a34a">-.*20\.00/);
  assert.match(html, /Stored billed fields are missing for discount/);
});

test('Invoice reconstructs both missing subtotal and discount from lines and stored GST total', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    tax: 14.4,
    total: 94.4
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.subtotal, 100);
  assert.equal(figures.billed.discount, 20);
  assert.equal(figures.billed.tax, 14.4);
  assert.equal(figures.billed.total, 94.4);
  assert.equal(figures.recorded.subtotal, false);
  assert.equal(figures.recorded.discount, false);
  assert.equal(figures.rows[0].lineTax, 14.4);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">.*94\.40/);
  assert.match(html, /Stored billed fields are missing for subtotal, discount/);
});

test('Invoice estimates missing GST from the resolved subtotal and stored discount', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    discount: 20,
    total: 84
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.subtotal, 100);
  assert.equal(figures.billed.tax, 14.4);
  assert.equal(figures.billed.total, 84);
  assert.equal(figures.recorded.subtotal, false);
  assert.equal(figures.recorded.tax, false);
  assert.equal(figures.billed.taxReconstructable, false);
  assert.equal(figures.billed.taxStatus, 'estimated');
  assert.equal(figures.lineTaxMismatch, true);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">.*84\.00/);
  assert.match(html, /current estimate for unresolved billed GST is .*14\.40/);
  assert.match(html, /GST \(Current Estimate\)/);
  assert.match(html, /Displayed billed breakdown total/);
});

test('Invoice does not print negative GST when an incomplete order implies a negative amount', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: '',
    discount: 0,
    total: 95
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.taxReconstructable, false);
  assert.ok(figures.billed.tax >= 0);
  assert.equal(figures.billed.total, 95);

  const html = invoice.render(order);
  assert.match(html, /GST \(Current Estimate\)/);
  assert.match(html, /order-level GST amount is an estimate based on current data/);
  assert.match(html, /billed GST cannot be reconstructed from the available figures/);
  assert.match(html, /Displayed billed breakdown total/);

  const row = reports.getGstReconciliation({ orders: [order] }).rows[0];
  assert.equal(row.billedTaxStatus, 'estimated');
});

test('Invoice does not print an impossible inferred coupon discount', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 90, qty: 1 }
    ],
    coupon: 'DIWALI20',
    tax: 18,
    total: 118
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.discount, 0);
  assert.equal(figures.billed.discountReconstructable, false);
  assert.equal(figures.billed.total, 118);

  const html = invoice.render(order);
  assert.match(html, /billed discount cannot be reconstructed/);
  assert.match(html, /Displayed billed breakdown total/);
  assert.doesNotMatch(html, /-â‚¹-10\.00/);
});

test('Invoice does not print an impossible inferred subtotal', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: '',
    discount: 0,
    tax: 18,
    total: 10
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.subtotal, 100);
  assert.equal(figures.billed.subtotalStatus, 'estimated');
  assert.equal(figures.billed.total, 10);

  const html = invoice.render(order);
  assert.match(html, /Gross Subtotal \(Estimate\)<\/td><td class="r">.*100\.00/);
  assert.match(html, /Stored billed fields are missing for subtotal/);
  assert.match(html, /Displayed billed breakdown total/);
});

test('Invoice marks estimated billed subtotal and discount on printed totals', function () {
  const order = {
    id: 9008,
    items: [
      { name: 'Item', sku: 'ITEM', price: 2000, qty: 1 }
    ],
    coupon: 'SAVE10'
  };
  const figures = invoice.computeInvoiceFigures(order);
  const html = invoice.render(order);

  assert.equal(figures.billed.subtotalStatus, 'estimated');
  assert.equal(figures.billed.discountStatus, 'estimated');
  assert.equal(figures.billed.totalStatus, 'estimated');
  assert.match(html, /Gross Subtotal \(Estimate\)<\/td>/);
  assert.match(html, /Coupon Discount \(SAVE10\) \(Estimate\)<\/td>/);
  assert.match(html, /Invoice Total \(Estimate\)<\/td>/);
});

test('Invoice estimates missing coupon discount against the billed subtotal', function () {
  const order = {
    id: 9009,
    items: [
      { name: 'Item', sku: 'ITEM', gstRate: 0, price: 2000, qty: 1 }
    ],
    coupon: 'SAVE10',
    subtotal: 100
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.discount, 0);
  assert.equal(figures.billed.discountStatus, 'estimated');
  assert.equal(figures.billed.total, 100);
  assert.ok(figures.billed.discount <= figures.billed.subtotal);
});

test('Invoice marks line GST as estimated when its discount input is estimated', function () {
  const order = {
    id: 9010,
    items: [
      { name: 'Item', sku: 'ITEM', gstRate: 0, price: 2000, qty: 1 }
    ],
    coupon: 'SAVE10',
    subtotal: 100,
    tax: 0,
    total: 120
  };
  const figures = invoice.computeInvoiceFigures(order);
  const html = invoice.render(order);

  assert.equal(figures.billed.discountStatus, 'estimated');
  assert.equal(figures.lineGstReconstructable, false);
  assert.equal(figures.lineTaxMismatch, true);
  assert.match(html, /GST Amt \(Estimate\)/);
});

test('Invoice labels total comparisons as estimates when no billed total was stored', function () {
  const order = {
    id: 9011,
    items: [
      { name: 'Item', sku: 'ITEM', gstRate: 0, price: 2000, qty: 1 }
    ],
    coupon: 'SAVE10',
    subtotal: 100
  };
  const html = invoice.render(order);

  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('Invoice allocates historical discount against the stored billed subtotal', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 200,
    discount: 150,
    tax: 4.5,
    total: 54.5
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.lineGstReconstructable, true);
  assert.equal(figures.rows[0].lineTax, 4.5);
  assert.ok(figures.rows[0].lineTax >= 0);
  assert.equal(figures.lineTaxMismatch, false);
});

test('Invoice derives a missing total from the stored billed breakdown', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    discount: 20,
    tax: 14.4
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.total, 94.4);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total \(Inferred\)<\/td><td class="r">.*94\.40/);
  assert.match(html, /Invoice computed total \(.*118\.00\)/);
  assert.match(html, /billed total \(.*94\.40\)/);
  assert.match(html, /Stored billed fields are missing for total; missing values are reconstructed where possible and otherwise estimated/);
});

test('Invoice uses current line GST when missing GST cannot be inferred from a stored total', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    discount: 20
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].lineTax, 14.4);
  assert.equal(figures.lineTaxTotal, 14.4);
  assert.equal(figures.billed.tax, 14.4);
  assert.equal(figures.billed.total, 94.4);
  assert.equal(figures.billed.taxReconstructable, false);
  assert.equal(figures.lineTaxMismatch, true);
});

test('Invoice reconstructs missing billed GST from subtotal, discount, and total', function () {
  const order = {
    items: [
      { name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, qty: 1 }
    ],
    coupon: '',
    subtotal: 100,
    discount: 0,
    total: 118
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.billed.tax, 18);
  assert.equal(figures.billed.total, 118);
  assert.equal(figures.recorded.tax, false);
  assert.equal(figures.rows[0].lineTax, 5);
  assert.equal(figures.lineTaxMismatch, true);

  const html = invoice.render(order);
  assert.match(html, /inferred billed GST is .*18\.00/);
  assert.match(html, /order-level GST total is inferred from stored amounts/);
});

test('Invoice reconstructs missing billed subtotal from discount, GST, and total', function () {
  const order = {
    items: [
      { name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, qty: 1 }
    ],
    coupon: '',
    discount: 0,
    tax: 18,
    total: 128
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.subtotal, 100);
  assert.equal(figures.billed.subtotal, 110);
  assert.equal(figures.billed.total, 128);
  assert.equal(figures.recorded.subtotal, false);
  assert.equal(figures.subtotalMismatch, true);

  const html = invoice.render(order);
  assert.match(html, /Gross Subtotal \(Inferred\)<\/td><td class="r">.*110\.00/);
  assert.match(html, /Current line subtotal/);
  assert.match(html, /differs from billed subtotal/);
});

test('Invoice flags an unreconciled breakdown when multiple billed fields are missing', function () {
  const order = {
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    total: 94.4
  };
  const html = invoice.render(order);

  assert.match(html, /Invoice Total<\/td><td class="r">.*94\.40/);
  assert.match(html, /Displayed billed breakdown total .*118\.00 does not match billed total .*94\.40/);
});

test('Invoice flags line GST that cannot be reconstructed from the stored order', function () {
  const order = {
    items: [
      { name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, qty: 1 }
    ],
    coupon: '',
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 118
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 5);
  assert.equal(figures.lineTaxTotal, 5);
  assert.equal(figures.billed.tax, 18);
  assert.equal(figures.lineTaxMismatch, true);

  const html = invoice.render(order);
  assert.match(html, /Invoice Breakdown Reconciliation Notice/);
  assert.match(html, /Current line GST amounts total ₹5\.00, while the recorded billed GST is ₹18\.00/);
});

test('GST reconciliation labels billed invoice values separately from current recalculation', function () {
  const order = {
    id: 9002,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    subtotal: 100,
    discount: 20,
    tax: 14.4,
    total: 94.4
  };
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  const row = reconciliation.rows[0];

  assert.equal(row.ledgerDiscount, 20);
  assert.equal(row.ledgerTax, 14.4);
  assert.equal(row.ledgerTotal, 94.4);
  assert.equal(row.invoiceDiscount, 20);
  assert.equal(row.invoiceTax, 14.4);
  assert.equal(row.invoiceTotal, 94.4);
  assert.equal(row.billedDiscount, 20);
  assert.equal(row.billedTax, 14.4);
  assert.equal(row.billedTotal, 94.4);
  assert.equal(row.recalculatedDiscount, 0);
  assert.equal(row.recalculatedTax, 18);
  assert.equal(row.recalculatedTotal, 118);
  assert.equal(row.recalculatedSubtotal, 100);
  assert.equal(row.delta, 23.6);
  assert.equal(row.taxDelta, 3.6);
  assert.equal(row.invoiceDelta, 0);
  assert.equal(row.invoiceTaxDelta, 0);
  assert.equal(row.recalculatedDelta, 23.6);
  assert.equal(row.recalculatedTaxDelta, 3.6);
  assert.equal(row.matched, false);
  assert.equal(reconciliation.mismatchCount, 1);
});

test('GST reconciliation identifies matched status as aggregate-only', function () {
  const order = billedOrder([
    { name: 'Rice', sku: 'RICE', hsn: '1006', price: 100, qty: 1 }
  ], '');
  order.id = 9005;
  const row = reports.getGstReconciliation({ orders: [order] }).rows[0];

  assert.equal(row.matched, true);
  assert.equal(row.matchScope, 'stored-order-aggregates');
});

test('GST reconciliation marks totals based on current prices as estimates', function () {
  const order = {
    id: 9006,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: '',
    discount: 0,
    tax: 18
  };
  const row = reports.getGstReconciliation({ orders: [order] }).rows[0];

  assert.equal(row.billedSubtotalStatus, 'estimated');
  assert.equal(row.billedTotalStatus, 'estimated');
  assert.deepEqual(row.incompleteFields, ['subtotal', 'total']);
});

test('GST reconciliation excludes estimate-based totals from the variance sum', function () {
  const order = {
    id: 9007,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    discount: 20
  };
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  const row = reconciliation.rows[0];

  assert.equal(row.billedTotalStatus, 'estimated');
  assert.equal(row.recalculatedDelta, 23.6);
  assert.equal(row.incomplete, true);
  assert.equal(reconciliation.incompleteCount, 1);
  assert.equal(reconciliation.mismatchCount, 1);
  assert.equal(reconciliation.totalDelta, 0);
});

test('GST reconciliation marks estimated row variances as excluded from the summary', function () {
  const order = {
    id: 9007,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: 'DIWALI20',
    discount: 20
  };
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  const appSource = fs.readFileSync(require.resolve('../public/js/app.js'), 'utf8');
  const formatStart = appSource.indexOf('function fmtMoney(n) {');
  const dashboardStart = appSource.indexOf('\nfunction loadDashboardSummary(', formatStart);
  const reconcileStart = appSource.indexOf('function loadGstReconciliation() {');
  const showTabStart = appSource.indexOf('\nfunction showTab(', reconcileStart);
  const body = {};
  const context = {
    document: {
      getElementById: function () { return { className: '', textContent: '' }; },
      querySelector: function () { return body; }
    },
    get: function (url, callback) {
      assert.equal(url, '/api/reports/gst-reconciliation');
      callback(reconciliation);
    }
  };

  assert.ok(formatStart >= 0 && dashboardStart > formatStart);
  assert.ok(reconcileStart >= 0 && showTabStart > reconcileStart);
  vm.runInNewContext(
    appSource.slice(formatStart, dashboardStart) +
      appSource.slice(reconcileStart, showTabStart) +
      '\nloadGstReconciliation();',
    context
  );

  assert.match(body.innerHTML, /\+.*23\.60 \(estimate; excluded from summary\)/);
});

test('GST reconciliation derives the same billed total when the order has no stored total', function () {
  const order = {
    id: 9003,
    items: [
      { name: 'Item', sku: 'ITEM', price: 100, qty: 1 }
    ],
    coupon: '',
    subtotal: 100,
    discount: 0,
    tax: 18
  };
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  const row = reconciliation.rows[0];

  assert.equal(row.ledgerTotal, null);
  assert.equal(row.invoiceTotal, 118);
  assert.equal(row.billedTotal, 118);
  assert.equal(row.recalculatedSubtotal, 100);
  assert.equal(row.recalculatedTotal, 118);
  assert.equal(row.delta, null);
  assert.equal(row.invoiceDelta, null);
  assert.equal(row.recalculatedDelta, 0);
  assert.equal(row.taxDelta, 0);
  assert.equal(row.lineTaxMismatch, false);
  assert.equal(row.matched, false);
  assert.equal(row.incomplete, true);
  assert.deepEqual(row.incompleteFields, ['total']);
  assert.equal(row.billedTotalStatus, 'inferred');
  assert.equal(reconciliation.incompleteCount, 1);
  assert.equal(reconciliation.mismatchCount, 1);
  assert.equal(reconciliation.totalDelta, 0);
});

test('GST reconciliation flags offsetting subtotal and discount differences', function () {
  const order = {
    id: 9004,
    items: [
      { name: 'Item', sku: 'ITEM', gstRate: 0, price: 100, qty: 1 }
    ],
    coupon: '',
    subtotal: 110,
    discount: 10,
    tax: 0,
    total: 100
  };
  const reconciliation = reports.getGstReconciliation({ orders: [order] });
  const row = reconciliation.rows[0];

  assert.equal(row.delta, 0);
  assert.equal(row.taxDelta, 0);
  assert.equal(row.subtotalDelta, -10);
  assert.equal(row.discountDelta, -10);
  assert.equal(row.lineTaxMismatch, false);
  assert.equal(row.matched, false);
  assert.equal(reconciliation.mismatchCount, 1);

  const html = invoice.render(order);
  assert.match(html, /Invoice Breakdown Reconciliation Notice/);
  assert.match(html, /Current line subtotal/);
  assert.match(html, /differs from billed subtotal/);
  assert.match(html, /Current coupon discount/);
  assert.match(html, /differs from billed discount/);
});
