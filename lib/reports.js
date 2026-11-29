var inventory = require('./inventory');
var ledger = require('./ledger');
var invoice = require('./invoice');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

exports.getDashboardSummary = function (db) {
  var orders = db.orders || [];
  var activeOrders = orders.filter(function (o) {
    return (o.status || 'completed') !== 'cancelled';
  });

  var grossRevenue = 0;
  var totalTaxCollected = 0;
  var totalDiscountGiven = 0;
  var pendingCount = 0;
  var cancelledCount = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if (o.status === 'cancelled') {
      cancelledCount++;
      continue;
    }
    if (o.status === 'pending') {
      pendingCount++;
    }
    grossRevenue += Number(o.total || 0);
    totalTaxCollected += Number(o.tax || 0);
    totalDiscountGiven += Number(o.discount || 0);
  }

  var customers = ledger.listCustomers(db);
  var totalKhataReceivable = 0;
  for (var j = 0; j < customers.length; j++) {
    totalKhataReceivable += Number(customers[j].balance || 0);
  }

  var invSummary = inventory.summarize(db.products || []);
  var recon = exports.getGstReconciliation(db);

  return {
    grossRevenue: round2(grossRevenue),
    totalTaxCollected: round2(totalTaxCollected),
    totalDiscountGiven: round2(totalDiscountGiven),
    totalOrders: orders.length,
    activeOrdersCount: activeOrders.length,
    pendingCount: pendingCount,
    cancelledCount: cancelledCount,
    totalKhataReceivable: round2(totalKhataReceivable),
    inventory: invSummary,
    reconciliationMismatchCount: recon.mismatchCount,
    reconciliationIncompleteCount: recon.incompleteCount,
    reconciliationTotalDelta: recon.totalDelta
  };
};

// Compares stored Order Ledger figures (pricing.js) against Accountant Invoice figures (invoice.js)
exports.getGstReconciliation = function (db) {
  var orders = db.orders || [];
  var rows = [];
  var mismatchCount = 0;
  var incompleteCount = 0;
  var totalDelta = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if (o.status === 'cancelled') continue;

    var inv = invoice.computeInvoiceFigures(o);
    var delta = o.total == null ? null : round2(inv.total - Number(o.total));
    var taxDelta = o.tax == null ? null : round2(inv.tax - Number(o.tax));
    var invoiceDelta = o.total == null ? null : round2(inv.billed.total - Number(o.total));
    var invoiceTaxDelta = o.tax == null ? null : round2(inv.billed.tax - Number(o.tax));
    var recalculatedDelta = round2(inv.total - inv.billed.total);
    var recalculatedTaxDelta = round2(inv.tax - inv.billed.tax);
    var subtotalDelta = round2(inv.subtotal - inv.billed.subtotal);
    var discountDelta = round2(inv.discount - inv.billed.discount);
    var incompleteFields = Object.keys(inv.recorded).filter(function (key) {
      return !inv.recorded[key];
    });
    var incomplete = incompleteFields.length > 0;
    var matched = !incomplete && !inv.lineTaxMismatch && Math.abs(subtotalDelta) < 0.01 && Math.abs(discountDelta) < 0.01 &&
      Math.abs(delta) < 0.01 && Math.abs(taxDelta) < 0.01;

    if (!matched) {
      mismatchCount++;
      if (inv.billed.totalStatus !== 'estimated') {
        totalDelta = round2(totalDelta + Math.abs(recalculatedDelta));
      }
    }
    if (incomplete) incompleteCount++;

    rows.push({
      orderId: o.id,
      date: o.date,
      customer: o.customer || 'Walk-in',
      coupon: o.coupon || '',
      ledgerSubtotal: o.subtotal == null ? null : round2(o.subtotal),
      ledgerDiscount: o.discount == null ? null : round2(o.discount),
      ledgerTax: o.tax == null ? null : round2(o.tax),
      ledgerTotal: o.total == null ? null : round2(o.total),
      invoiceDiscount: inv.billed.discount,
      invoiceTax: inv.billed.tax,
      invoiceTotal: inv.billed.total,
      billedSubtotal: inv.billed.subtotal,
      billedDiscount: inv.billed.discount,
      billedTax: inv.billed.tax,
      billedTotal: inv.billed.total,
      recalculatedDiscount: inv.discount,
      recalculatedSubtotal: inv.subtotal,
      recalculatedTax: inv.tax,
      recalculatedTotal: inv.total,
      subtotalDelta: subtotalDelta,
      discountDelta: discountDelta,
      lineTaxMismatch: inv.lineTaxMismatch,
      incomplete: incomplete,
      incompleteFields: incompleteFields,
      billedSubtotalStatus: inv.billed.subtotalStatus,
      billedDiscountStatus: inv.billed.discountStatus,
      billedTaxStatus: inv.billed.taxStatus,
      billedTotalStatus: inv.billed.totalStatus,
      matchScope: 'stored-order-aggregates',
      invoiceDelta: invoiceDelta,
      invoiceTaxDelta: invoiceTaxDelta,
      recalculatedDelta: recalculatedDelta,
      recalculatedTaxDelta: recalculatedTaxDelta,
      delta: delta,
      taxDelta: taxDelta,
      matched: matched
    });
  }

  return {
    totalChecked: rows.length,
    mismatchCount: mismatchCount,
    incompleteCount: incompleteCount,
    totalDelta: totalDelta,
    rows: rows
  };
};
