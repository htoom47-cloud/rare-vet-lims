import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BarChart3, ClipboardList, FlaskConical, Printer, Receipt, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { billingAPI, customersAPI } from '../services/api';
import PageHeader from '../components/ui/PageHeader';
import { labDay, labMonth } from '../utils/accountingTime';
import { printOpsSalesReport, printCustomerDossierReport } from '../utils/opsSalesReportPrint';

const fmt = (n) => `SAR ${parseFloat(n || 0).toFixed(2)}`;
const monthStart = () => `${labMonth()}-01`;

function SummaryCard({ label, value }) {
  return (
    <div className="card p-4 min-w-[140px] flex-1">
      <p className="text-xs text-gray-500 mb-1">{label}</p>
      <p className="text-lg font-bold text-gray-900 dark:text-white">{value}</p>
    </div>
  );
}

function ReportTable({ headers, rows, empty }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-gray-50 text-start dark:bg-gray-800">
            {headers.map((h) => <th key={h} className="p-3 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b">
              {row.map((cell, j) => <td key={j} className="p-3">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="p-6 text-center text-gray-500">{empty}</p>}
    </div>
  );
}

export default function OpsReports() {
  const { t, i18n } = useTranslation();
  const ar = i18n.language?.startsWith('ar');
  const [tab, setTab] = useState('sales');
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(() => labDay());
  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState(null);
  const [serviceType, setServiceType] = useState('all');
  const [serviceKey, setServiceKey] = useState('all');
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerOptions, setCustomerOptions] = useState([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [dossier, setDossier] = useState(null);
  const [dossierLoading, setDossierLoading] = useState(false);

  const load = useCallback(async () => {
    if (tab === 'customer') return;
    setLoading(true);
    try {
      const { data } = await billingAPI.operationsReport({ from, to });
      setReport(data.data);
    } catch {
      toast.error(t('opsReports.loadFailed'));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [from, to, t, tab]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (tab !== 'customer') return undefined;
    const q = customerSearch.trim();
    if (q.length < 2) {
      setCustomerOptions([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { data } = await customersAPI.list({ search: q, limit: 20 });
        if (!cancelled) setCustomerOptions(data.data || []);
      } catch {
        if (!cancelled) setCustomerOptions([]);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [customerSearch, tab]);

  const loadDossier = useCallback(async () => {
    if (!selectedCustomerId) {
      toast.error(t('opsReports.selectCustomerFirst'));
      return;
    }
    setDossierLoading(true);
    try {
      const { data } = await billingAPI.customerDossierReport({
        customer_id: selectedCustomerId,
        from,
        to,
      });
      setDossier(data.data);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('opsReports.loadFailed'));
      setDossier(null);
    } finally {
      setDossierLoading(false);
    }
  }, [selectedCustomerId, from, to, t]);

  const testName = (row) => (ar ? (row.name_ar || row.name) : (row.name || row.name_ar)) || row.code || '—';
  const sales = report?.sales;
  const tests = report?.tests;
  const samples = report?.samples;
  const serviceRows = sales?.by_service || [];
  const typeOptions = useMemo(() => {
    const present = new Set(serviceRows.map((row) => row.type).filter(Boolean));
    return ['field_visit', 'lab_test', 'package', 'other'].filter((type) => present.has(type));
  }, [serviceRows]);
  const serviceOptions = useMemo(() => {
    const list = serviceType === 'all' ? serviceRows : serviceRows.filter((row) => row.type === serviceType);
    return list.map((row) => ({ key: row.key, type: row.type, name: row.service_name }));
  }, [serviceRows, serviceType]);
  const visibleServices = useMemo(() => {
    return serviceRows.filter((row) => {
      if (serviceType !== 'all' && row.type !== serviceType) return false;
      if (serviceKey !== 'all' && row.key !== serviceKey) return false;
      return true;
    });
  }, [serviceRows, serviceType, serviceKey]);
  const filteredTotals = useMemo(() => ({
    revenue: visibleServices.reduce((sum, row) => sum + (parseFloat(row.revenue) || 0), 0),
    quantity: visibleServices.reduce((sum, row) => sum + (parseFloat(row.quantity) || 0), 0),
    lines: visibleServices.reduce((sum, row) => sum + (parseInt(row.line_count, 10) || 0), 0),
  }), [visibleServices]);
  const serviceLabel = (row) => (
    row.type === 'field_visit' ? t('opsReports.serviceTypes.field_visit') : (row.service_name || row.name || '—')
  );

  const onTypeChange = (nextType) => {
    setServiceType(nextType);
    setServiceKey('all');
  };

  const handlePrintSales = () => {
    if (!sales) {
      toast.error(t('opsReports.noData'));
      return;
    }
    try {
      printOpsSalesReport({
        from: report?.from || from,
        to: report?.to || to,
        sales,
        isArabic: ar,
        labels: {
          title: t('opsReports.printSalesTitle'),
          range: t('opsReports.printRange'),
          invoices: t('opsReports.invoices'),
          invoiced: t('opsReports.invoiced'),
          collected: t('opsReports.collected'),
          discount: t('opsReports.discount'),
          tax: t('opsReports.tax'),
          cancelled: t('opsReports.cancelledInvoices'),
          byMethod: t('opsReports.byMethod'),
          byService: t('opsReports.byService'),
          byCustomer: t('opsReports.byCustomer'),
          paymentMethod: t('billing.paymentMethod'),
          serviceType: t('opsReports.serviceTypeFilter'),
          service: t('accounting.service'),
          quantity: t('opsReports.quantity'),
          revenue: t('opsReports.revenue'),
          lineCount: t('accounting.lineCount'),
          customer: t('customers.fullName'),
          invoiceCount: t('accounting.invoiceCount'),
          noData: t('opsReports.noData'),
          footer: t('opsReports.printFooter'),
          methodLabel: (method) => t(`billing.paymentMethods.${method}`, { defaultValue: method }),
          serviceTypeLabel: (type) => t(`opsReports.serviceTypes.${type}`, { defaultValue: type }),
          serviceLabel,
        },
      });
    } catch (err) {
      if (err?.code === 'POPUP_BLOCKED') {
        toast.error(t('opsReports.printPopupBlocked'));
      } else {
        toast.error(t('opsReports.printFailed'));
      }
    }
  };

  const handlePrintDossier = () => {
    if (!dossier) {
      toast.error(t('opsReports.noData'));
      return;
    }
    try {
      printCustomerDossierReport({
        dossier,
        isArabic: ar,
        labels: {
          title: t('opsReports.customerReportTitle'),
          customer: t('customers.fullName'),
          range: t('opsReports.printRange'),
          sampleCount: t('opsReports.sampleCount'),
          testCount: t('opsReports.testCount'),
          invoices: t('opsReports.invoices'),
          invoiced: t('opsReports.invoiced'),
          collected: t('opsReports.collected'),
          balanceDue: t('billing.balanceDue'),
          accountBalance: t('customers.balance'),
          storeCredit: t('customers.storeCredit'),
          invoicesTitle: t('opsReports.invoicesTitle'),
          paymentsTitle: t('opsReports.paymentsTitle'),
          testsTitle: t('opsReports.testsTitle'),
          invoice: t('billing.invoice'),
          date: t('common.date'),
          total: t('billing.total'),
          paid: t('billing.paid'),
          status: t('common.status'),
          paymentMethod: t('billing.paymentMethod'),
          amount: t('billing.amount'),
          receivedBy: t('billing.receivedBy', { defaultValue: 'Received by' }),
          test: t('nav.tests'),
          quantity: t('opsReports.quantity'),
          noData: t('opsReports.noData'),
          footer: t('opsReports.customerReportFooter'),
          methodLabel: (method) => t(`billing.paymentMethods.${method}`, { defaultValue: method }),
          statusLabel: (status) => t(`billing.invoiceStatus.${status}`, { defaultValue: status }),
        },
      });
    } catch (error) {
      if (error?.code === 'POPUP_BLOCKED') toast.error(t('opsReports.printPopupBlocked'));
      else toast.error(t('opsReports.printFailed'));
    }
  };

  const tabs = [
    { id: 'sales', icon: Receipt, label: t('opsReports.sales') },
    { id: 'customer', icon: Users, label: t('opsReports.customerReport') },
    { id: 'tests', icon: FlaskConical, label: t('opsReports.tests') },
    { id: 'other', icon: ClipboardList, label: t('opsReports.other') },
  ];

  const selectedCustomerLabel = useMemo(() => {
    const row = customerOptions.find((c) => c.id === selectedCustomerId)
      || (dossier?.customer?.id === selectedCustomerId ? dossier.customer : null);
    if (!row) return '';
    const name = ar ? (row.full_name_ar || row.full_name) : row.full_name;
    return `${name}${row.mobile ? ` — ${row.mobile}` : ''}`;
  }, [customerOptions, selectedCustomerId, dossier, ar]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('opsReports.title')}
        subtitle={t('opsReports.subtitle')}
        action={(
          <Link to="/accounting" className="btn-secondary flex items-center gap-2 text-sm">
            <BarChart3 size={16} /> {t('nav.accounting')}
          </Link>
        )}
      />

      <div className="card p-4 flex flex-col sm:flex-row sm:items-end gap-3">
        <label className="flex-1 text-sm">
          <span className="block text-gray-500 mb-1">{t('opsReports.from')}</span>
          <input type="date" className="input-field" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="flex-1 text-sm">
          <span className="block text-gray-500 mb-1">{t('opsReports.to')}</span>
          <input type="date" className="input-field" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" className="btn-secondary" onClick={() => { setFrom(monthStart()); setTo(labDay()); }}>
          {t('opsReports.thisMonth')}
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => (tab === 'customer' ? loadDossier() : load())}
          disabled={tab === 'customer' ? (dossierLoading || !selectedCustomerId) : loading}
        >
          {t('opsReports.apply')}
        </button>
        {tab !== 'customer' && (
          <button
            type="button"
            className="btn-secondary flex items-center gap-2"
            onClick={handlePrintSales}
            disabled={loading || !sales}
          >
            <Printer size={16} /> {t('opsReports.printMonthlySales')}
          </button>
        )}
      </div>
      <p className="text-xs text-gray-500">{t('opsReports.rangeHint')}</p>

      {tab === 'customer' && (
        <div className="card p-4 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <label className="flex-1 text-sm">
              <span className="block text-gray-500 mb-1">{t('opsReports.searchCustomer')}</span>
              <input
                type="search"
                className="input-field"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder={t('customers.searchByMobile')}
              />
            </label>
            <label className="flex-1 text-sm">
              <span className="block text-gray-500 mb-1">{t('opsReports.selectCustomer')}</span>
              <select
                className="input-field"
                value={selectedCustomerId}
                onChange={(e) => {
                  setSelectedCustomerId(e.target.value);
                  setDossier(null);
                }}
              >
                <option value="">{t('opsReports.selectCustomerFirst')}</option>
                {customerOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {(ar ? (c.full_name_ar || c.full_name) : c.full_name)
                      + (c.mobile ? ` — ${c.mobile}` : '')}
                  </option>
                ))}
                {selectedCustomerId && !customerOptions.some((c) => c.id === selectedCustomerId) && selectedCustomerLabel && (
                  <option value={selectedCustomerId}>{selectedCustomerLabel}</option>
                )}
              </select>
            </label>
            <button type="button" className="btn-primary" onClick={loadDossier} disabled={dossierLoading || !selectedCustomerId}>
              {t('opsReports.apply')}
            </button>
            <button
              type="button"
              className="btn-secondary flex items-center gap-2"
              onClick={handlePrintDossier}
              disabled={dossierLoading || !dossier}
            >
              <Printer size={16} /> {t('opsReports.printCustomerReport')}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b pb-2">
        {tabs.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab === id ? 'bg-primary-600 text-white' : 'bg-white border hover:bg-gray-50 dark:bg-gray-800 dark:hover:bg-gray-700'
            }`}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </div>

      {((tab !== 'customer' && loading) || (tab === 'customer' && dossierLoading)) && (
        <p className="text-center py-10 text-gray-500">{t('common.loading')}</p>
      )}

      {tab === 'customer' && !dossierLoading && dossier && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <SummaryCard label={t('opsReports.sampleCount')} value={dossier.summary?.sample_count ?? 0} />
            <SummaryCard label={t('opsReports.testCount')} value={dossier.summary?.test_count ?? 0} />
            <SummaryCard label={t('opsReports.invoices')} value={dossier.summary?.invoice_count ?? 0} />
            <SummaryCard label={t('opsReports.invoiced')} value={fmt(dossier.summary?.total_invoiced)} />
            <SummaryCard label={t('opsReports.collected')} value={fmt(dossier.summary?.total_paid)} />
            <SummaryCard label={t('billing.balanceDue')} value={fmt(dossier.summary?.balance_due_in_period)} />
            <SummaryCard label={t('customers.balance')} value={fmt(dossier.summary?.account_balance)} />
            <SummaryCard label={t('customers.storeCredit')} value={fmt(dossier.summary?.store_credit_balance)} />
          </div>
          <h2 className="text-sm font-semibold">{t('opsReports.invoicesTitle')}</h2>
          <ReportTable
            headers={[
              t('billing.invoice'),
              t('common.date'),
              t('billing.total'),
              t('billing.paid'),
              t('billing.balanceDue'),
              t('common.status'),
            ]}
            rows={(dossier.invoices || []).map((row) => [
              row.invoice_number,
              row.created_at ? new Date(row.created_at).toLocaleDateString() : '—',
              fmt(row.total),
              fmt(row.total_paid),
              fmt(row.balance_due),
              t(`billing.invoiceStatus.${row.status}`, { defaultValue: row.status }),
            ])}
            empty={t('opsReports.noData')}
          />
          <h2 className="text-sm font-semibold">{t('opsReports.paymentsTitle')}</h2>
          <ReportTable
            headers={[
              t('common.date'),
              t('billing.invoice'),
              t('billing.paymentMethod'),
              t('billing.amount'),
              t('billing.receivedBy', { defaultValue: 'Received by' }),
            ]}
            rows={(dossier.payments || []).map((row) => [
              row.created_at ? new Date(row.created_at).toLocaleDateString() : '—',
              row.invoice_number || '—',
              t(`billing.paymentMethods.${row.method}`, { defaultValue: row.method }),
              fmt(row.amount),
              row.received_by_name || '—',
            ])}
            empty={t('opsReports.noData')}
          />
          <h2 className="text-sm font-semibold">{t('opsReports.testsTitle')}</h2>
          <ReportTable
            headers={[t('nav.tests'), t('opsReports.quantity')]}
            rows={(dossier.tests || []).map((row) => [testName(row), row.count])}
            empty={t('opsReports.noData')}
          />
        </div>
      )}

      {!loading && report && tab === 'sales' && sales && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <SummaryCard label={t('opsReports.invoices')} value={sales.invoice_count} />
            <SummaryCard label={t('opsReports.invoiced')} value={fmt(sales.invoiced_total)} />
            <SummaryCard label={t('opsReports.collected')} value={fmt(sales.collections_total)} />
            <SummaryCard label={t('opsReports.discount')} value={fmt(sales.discount_total)} />
            <SummaryCard label={t('opsReports.tax')} value={fmt(sales.tax_total)} />
            <SummaryCard label={t('opsReports.cancelledInvoices')} value={sales.cancelled_count} />
          </div>
          <h2 className="text-sm font-semibold">{t('opsReports.byMethod')}</h2>
          <ReportTable
            headers={[t('billing.paymentMethod'), t('opsReports.collected')]}
            rows={(sales.by_method || []).map((row) => [
              t(`billing.paymentMethods.${row.method}`, { defaultValue: row.method }),
              fmt(row.total),
            ])}
            empty={t('opsReports.noData')}
          />
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <h2 className="text-sm font-semibold">{t('opsReports.byService')}</h2>
            <div className="flex flex-col sm:flex-row gap-3">
              <label className="text-sm">
                <span className="block text-gray-500 mb-1">{t('opsReports.serviceTypeFilter')}</span>
                <select className="input-field min-w-[180px]" value={serviceType} onChange={(e) => onTypeChange(e.target.value)}>
                  <option value="all">{t('opsReports.allTypes')}</option>
                  {typeOptions.map((type) => (
                    <option key={type} value={type}>{t(`opsReports.serviceTypes.${type}`)}</option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="block text-gray-500 mb-1">{t('opsReports.serviceFilter')}</span>
                <select className="input-field min-w-[220px]" value={serviceKey} onChange={(e) => setServiceKey(e.target.value)}>
                  <option value="all">{t('opsReports.allServices')}</option>
                  {serviceOptions.map((row) => (
                    <option key={row.key} value={row.key}>{serviceLabel(row)}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          {(serviceType !== 'all' || serviceKey !== 'all') && (
            <div className="flex flex-wrap gap-2">
              <SummaryCard label={t('opsReports.filteredRevenue')} value={fmt(filteredTotals.revenue)} />
              <SummaryCard label={t('opsReports.quantity')} value={filteredTotals.quantity} />
              <SummaryCard label={t('accounting.lineCount')} value={filteredTotals.lines} />
            </div>
          )}
          <ReportTable
            headers={[t('opsReports.serviceTypeFilter'), t('accounting.service'), t('opsReports.quantity'), t('opsReports.revenue'), t('accounting.lineCount')]}
            rows={visibleServices.map((row) => [
              t(`opsReports.serviceTypes.${row.type}`, { defaultValue: row.type }),
              serviceLabel(row),
              row.quantity,
              fmt(row.revenue),
              row.line_count,
            ])}
            empty={t('opsReports.noData')}
          />
          <h2 className="text-sm font-semibold">{t('opsReports.byCustomer')}</h2>
          <ReportTable
            headers={[t('customers.fullName'), t('accounting.invoiceCount'), t('accounting.invoiced'), t('accounting.collected')]}
            rows={(sales.by_customer || []).map((row) => [row.full_name, row.invoice_count, fmt(row.invoiced), fmt(row.collected)])}
            empty={t('opsReports.noData')}
          />
        </div>
      )}

      {!loading && report && tab === 'tests' && tests && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <SummaryCard label={t('opsReports.testCount')} value={tests.test_count} />
          </div>
          <h2 className="text-sm font-semibold">{t('opsReports.topTests')}</h2>
          <ReportTable
            headers={[t('nav.tests'), t('opsReports.quantity')]}
            rows={(tests.top_tests || []).map((row) => [testName(row), row.count])}
            empty={t('opsReports.noData')}
          />
          <h2 className="text-sm font-semibold">{t('opsReports.billedTests')}</h2>
          <ReportTable
            headers={[t('nav.tests'), t('opsReports.quantity'), t('opsReports.revenue'), t('accounting.lineCount')]}
            rows={(tests.billed_tests || []).map((row) => [testName(row), row.quantity, fmt(row.revenue), row.line_count])}
            empty={t('opsReports.noData')}
          />
        </div>
      )}

      {!loading && report && tab === 'other' && samples && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <SummaryCard label={t('opsReports.sampleCount')} value={samples.sample_count} />
            <SummaryCard label={t('opsReports.approvedReports')} value={samples.approved_reports} />
          </div>
          <h2 className="text-sm font-semibold">{t('opsReports.samplesByStatus')}</h2>
          <ReportTable
            headers={[t('common.status'), t('opsReports.quantity')]}
            rows={(samples.by_status || []).map((row) => [
              t(`samples.statuses.${row.status}`, { defaultValue: row.status }),
              row.count,
            ])}
            empty={t('opsReports.noData')}
          />
        </div>
      )}
    </div>
  );
}
