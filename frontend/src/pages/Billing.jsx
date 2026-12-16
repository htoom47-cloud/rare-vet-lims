import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { Plus, CreditCard, Download, Printer, BarChart3, Receipt, MapPin, Package, Send } from 'lucide-react';
import CreditNotePanel from '../components/billing/CreditNotePanel';
import toast from 'react-hot-toast';
import DataTable from '../components/ui/DataTable';
import { storedInvoiceAmounts } from '../../../backend/src/utils/invoice-list-amounts';
import StatusBadge from '../components/ui/StatusBadge';
import Modal from '../components/ui/Modal';
import CustomerSearch from '../components/customers/CustomerSearch';
import DiscountField from '../components/billing/DiscountField';
import FieldVisitDistanceField from '../components/billing/FieldVisitDistanceField';
import { DISCOUNT_TYPES, calcSplitTotals, buildSplitDiscountPayload, splitLineSubtotals, discountVolumeCount } from '../utils/discount';
import { fmtCatalog, fmtNet, fmtGross, VAT_RATE } from '../utils/vat';
import { printInvoiceToEpson, EPSON_PRINT_ERROR } from '../utils/epsonPrint';
import { billingAPI, testsAPI } from '../services/api';
import { invoiceDisplayStatus, invoiceNeedsPayment } from '../utils/invoiceDisplay';
import {
  FIELD_VISIT_CODE,
  DEFAULT_FIELD_VISIT,
  buildFieldVisitInvoiceItem,
  isFieldVisitItem,
} from '../utils/fieldVisitService';

const PAGE_SIZE = 20;

function groupItemsByAnimal(items, t) {
  const groups = new Map();
  for (const item of items || []) {
    const key = item.animal_id || '__general__';
    if (!groups.has(key)) {
      groups.set(key, {
        animal_id: item.animal_id,
        name_tag: item.name_tag,
        animal_type: item.animal_type,
        animal_code: item.animal_code,
        items: [],
      });
    }
    groups.get(key).items.push(item);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    label: g.animal_id
      ? t('billing.animalLabel', {
          type: t(`animals.types.${g.animal_type}`, { defaultValue: g.animal_type }),
          tag: g.name_tag || g.animal_code || '—',
        })
      : t('billing.generalItems'),
  }));
}

export default function Billing() {
  const { t, i18n } = useTranslation();
  const { hasPermission, user } = useAuth();
  const canPay = hasPermission('billing.payment');
  const canTamara = canPay && !!user?.features?.tamaraPayments;
  const canStoreCredit = canPay && !!user?.features?.storeCredit;
  const statusLabel = (invOrStatus) => {
    const status = typeof invOrStatus === 'string' ? invOrStatus : invoiceDisplayStatus(invOrStatus);
    return t(`billing.invoiceStatus.${status}`, { defaultValue: status });
  };
  const canRefund = hasPermission('billing.refund');
  const canSendZatca = hasPermission('billing.create');
  const [invoices, setInvoices] = useState([]);
  const [packages, setPackages] = useState([]);
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, page: 1, limit: PAGE_SIZE, totalPages: 0 });
  const [tab, setTab] = useState('invoices');
  const [invoiceModal, setInvoiceModal] = useState(false);
  const [paymentModal, setPaymentModal] = useState(false);
  const [detailInvoice, setDetailInvoice] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [invoiceForm, setInvoiceForm] = useState({
    customer_id: '', sample_id: '', notes: '', items: [],
  });
  const [discountType, setDiscountType] = useState(DISCOUNT_TYPES.NONE);
  const [discountValue, setDiscountValue] = useState('');
  const [packageDiscountType, setPackageDiscountType] = useState(DISCOUNT_TYPES.NONE);
  const [packageDiscountValue, setPackageDiscountValue] = useState('');
  const [fieldVisitDiscountType, setFieldVisitDiscountType] = useState(DISCOUNT_TYPES.NONE);
  const [fieldVisitDiscountValue, setFieldVisitDiscountValue] = useState('');
  const [serviceDiscountPreset, setServiceDiscountPreset] = useState(null);
  const [packageDiscountPreset, setPackageDiscountPreset] = useState(null);
  const [fieldVisitDiscountPreset, setFieldVisitDiscountPreset] = useState(null);
  const [invoicePayerKind, setInvoicePayerKind] = useState('customer');
  const [paymentForm, setPaymentForm] = useState({
    reference_number: '', notes: '',
  });
  const [paymentLines, setPaymentLines] = useState([{ method: '', amount: '' }]);
  const [newItem, setNewItem] = useState({ test_id: '', description: '', quantity: 1, unit_price: 0 });
  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [packageQuantity, setPackageQuantity] = useState(1);

  const [pdfLoading, setPdfLoading] = useState(false);
  const [sendingZatca, setSendingZatca] = useState(false);
  const [tamaraLoading, setTamaraLoading] = useState(false);
  const [tamaraChannel, setTamaraChannel] = useState('whatsapp');
  const [tamaraShare, setTamaraShare] = useState(null); // { invoiceId, url, notification }
  const [fieldVisit, setFieldVisit] = useState(DEFAULT_FIELD_VISIT);
  const [fieldVisitKm, setFieldVisitKm] = useState('');

  const paymentMethodLabel = (method) => t(`billing.paymentMethods.${method}`, { defaultValue: method });

  const pollTamaraStatus = async (invoiceId) => {
    const delays = [4000, 8000, 12000, 15000];
    for (const ms of delays) {
      await new Promise((r) => setTimeout(r, ms));
      try {
        const { data } = await billingAPI.tamaraStatus(invoiceId);
        const status = data.data?.status;
        if (['authorised', 'captured'].includes(status)) {
          toast.success(t('billing.tamaraPaymentConfirmed'));
          if (detailInvoice?.id === invoiceId) await openInvoiceDetail({ id: invoiceId });
          loadInvoices(page);
          return;
        }
        if (['declined', 'canceled', 'expired'].includes(status)) {
          toast.error(t('billing.tamaraPaymentFailed', { status }));
          return;
        }
      } catch {
        /* keep polling */
      }
    }
  };

  const copyTamaraLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('billing.tamaraLinkCopied'));
    } catch {
      toast.error(t('billing.tamaraLinkCopyFailed'));
    }
  };

  const startTamaraCheckout = async (invoice) => {
    if (!invoice?.id || !canTamara) return;
    setTamaraLoading(true);
    try {
      const { data } = await billingAPI.tamaraCheckout(invoice.id, { channel: tamaraChannel });
      const payload = data.data || {};
      const url = payload.checkout_url;
      if (!url) throw new Error('missing checkout url');
      const notification = payload.notification || null;
      setTamaraShare({ invoiceId: invoice.id, url, notification });
      if (notification?.failed) {
        toast.error(notification.message || t('billing.tamaraNotifyFailed'));
        await copyTamaraLink(url);
      } else if (notification?.dryRun) {
        toast.success(notification.userMessage || t('billing.tamaraNotifyDryRun'));
      } else {
        toast.success(
          tamaraChannel === 'sms' ? t('billing.tamaraSmsSent') : t('billing.tamaraWhatsappSent'),
        );
      }
      if (detailInvoice?.id === invoice.id) {
        await openInvoiceDetail({ id: invoice.id });
      }
      loadInvoices(page);
      void pollTamaraStatus(invoice.id);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('billing.tamaraCheckoutFailed'));
    } finally {
      setTamaraLoading(false);
    }
  };

  const loadInvoices = (p = page) => {
    setLoading(true);
    billingAPI.invoices({ page: p, limit: PAGE_SIZE })
      .then(({ data }) => {
        setInvoices(data.data || []);
        setPagination(data.pagination || { total: 0, page: p, limit: PAGE_SIZE, totalPages: 0 });
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadInvoices(page);
  }, [page]);

  useEffect(() => {
    billingAPI.packages().then(({ data }) => setPackages(data.data));
    testsAPI.list({ limit: 500 }).then(({ data }) => setTests(data.data));
    billingAPI.extraServices()
      .then(({ data }) => {
        const svc = (data.data || []).find((s) => s.code === FIELD_VISIT_CODE);
        if (svc) setFieldVisit(svc);
      })
      .catch(() => {});
  }, []);

  const sendAllInvoicesToZatca = async () => {
    if (sendingZatca) return;
    if (!window.confirm(t('billing.zatcaSendAllConfirm'))) return;
    setSendingZatca(true);
    try {
      const { data } = await billingAPI.submitAllInvoicesZatca();
      const result = data.data || {};
      toast.success(t('billing.zatcaSendAllDone', {
        sent: result.sent || 0,
        skipped: result.skipped || 0,
        failed: result.failed || 0,
        remaining: result.remaining || 0,
      }));
      loadInvoices(page);
    } catch (err) {
      toast.error(err.response?.data?.message || err.response?.data?.error?.message || t('billing.zatcaSendFailed'));
    } finally {
      setSendingZatca(false);
    }
  };

  const sendInvoiceToZatca = async (invoice) => {
    if (!invoice?.id || sendingZatca) return;
    if (invoice.zatca_submit?.status === 'reported') {
      toast.success(t('billing.zatcaAlreadySent'));
      return;
    }
    if (!window.confirm(t('billing.zatcaSendConfirm', { number: invoice.invoice_number }))) return;
    setSendingZatca(true);
    try {
      const { data } = await billingAPI.submitInvoiceZatca(invoice.id);
      const result = data.data || {};
      if (result.ok) {
        toast.success(t('billing.zatcaSent'));
      } else {
        toast.error(result.message || t(`billing.zatcaReason.${result.reason}`, { defaultValue: result.reason || t('billing.zatcaSendFailed') }));
      }
      await openInvoiceDetail({ id: invoice.id });
    } catch (err) {
      toast.error(err.response?.data?.message || err.response?.data?.error?.message || t('billing.zatcaSendFailed'));
    } finally {
      setSendingZatca(false);
    }
  };

  const openInvoiceDetail = async (invoice) => {
    setDetailLoading(true);
    setDetailInvoice(null);
    try {
      const { data } = await billingAPI.getInvoice(invoice.id);
      setDetailInvoice(data.data);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'خطأ');
    } finally {
      setDetailLoading(false);
    }
  };

  const animalGroups = useMemo(
    () => groupItemsByAnimal(detailInvoice?.items, t),
    [detailInvoice?.items, t]
  );

  const addItem = () => {
    if (!newItem.description || !newItem.unit_price) return toast.error('أدخل وصف البند والسعر');
    const test = tests.find((t) => t.id === newItem.test_id);
    setInvoiceForm({
      ...invoiceForm,
      items: [...invoiceForm.items, {
        test_id: newItem.test_id || null,
        description: newItem.description || test?.name,
        quantity: Number(newItem.quantity) || 1,
        unit_price: Number(newItem.unit_price),
      }],
    });
    setNewItem({ test_id: '', description: '', quantity: 1, unit_price: 0 });
  };

  const addPackageItem = () => {
    if (!selectedPackageId) return;
    const pkg = packages.find((p) => p.id === selectedPackageId);
    if (!pkg) return;
    const qty = Math.max(1, parseInt(packageQuantity, 10) || 1);
    const existingIdx = invoiceForm.items.findIndex((i) => i.package_id === pkg.id);
    if (existingIdx >= 0) {
      const items = [...invoiceForm.items];
      items[existingIdx] = {
        ...items[existingIdx],
        quantity: (parseInt(items[existingIdx].quantity, 10) || 1) + qty,
      };
      setInvoiceForm({ ...invoiceForm, items });
    } else {
      setInvoiceForm({
        ...invoiceForm,
        items: [...invoiceForm.items, {
          package_id: pkg.id,
          description: pkg.name,
          quantity: qty,
          unit_price: parseFloat(pkg.price) || 0,
        }],
      });
    }
    setSelectedPackageId('');
    setPackageQuantity(1);
  };

  const addFieldVisitItem = () => {
    const km = parseFloat(fieldVisitKm);
    if (!Number.isFinite(km) || km < 0) {
      toast.error(t('priceList.invalidDistance'));
      return;
    }
    if (invoiceForm.items.some(isFieldVisitItem)) {
      toast.error(t('priceList.fieldVisitAlreadyAdded'));
      return;
    }
    setInvoiceForm({
      ...invoiceForm,
      items: [...invoiceForm.items, buildFieldVisitInvoiceItem(fieldVisit, i18n, km)],
    });
    setFieldVisitKm('');
    toast.success(t('priceList.fieldVisitAdded'));
  };

  const createInvoice = async (e) => {
    e.preventDefault();
    if (!invoiceForm.customer_id || !invoiceForm.items.length) return toast.error('اختر العميل وأضف بنود الفاتورة');
    try {
      const discountFields = buildSplitDiscountPayload(
        invoiceForm.items, discountType, discountValue, fieldVisitDiscountType, fieldVisitDiscountValue,
        {
          catalogPrices: true,
          packageType: packageDiscountType,
          packageValue: packageDiscountValue,
        },
      );
      await billingAPI.createInvoice({
        customer_id: invoiceForm.customer_id,
        sample_id: invoiceForm.sample_id || null,
        notes: invoiceForm.notes || null,
        items: invoiceForm.items.map(({ test_id, package_id, animal_id, service_code, description, quantity, unit_price }) => ({
          test_id: test_id || null,
          package_id: package_id || null,
          animal_id: animal_id || null,
          service_code: service_code || null,
          description,
          quantity: parseInt(quantity, 10) || 1,
          unit_price: parseFloat(unit_price) || 0,
        })),
        ...discountFields,
        discount_preset_id: serviceDiscountPreset?.id || null,
        package_discount_preset_id: packageDiscountPreset?.id || null,
        field_visit_discount_preset_id: fieldVisitDiscountPreset?.id || null,
      });
      toast.success('تم إنشاء الفاتورة');
      setInvoiceModal(false);
      setInvoiceForm({ customer_id: '', sample_id: '', notes: '', items: [] });
      setInvoicePayerKind('customer');
      setSelectedPackageId('');
      setPackageQuantity(1);
      setNewItem({ test_id: '', description: '', quantity: 1, unit_price: 0 });
      setDiscountType(DISCOUNT_TYPES.NONE);
      setDiscountValue('');
      setPackageDiscountType(DISCOUNT_TYPES.NONE);
      setPackageDiscountValue('');
      setFieldVisitDiscountType(DISCOUNT_TYPES.NONE);
      setFieldVisitDiscountValue('');
      setPage(1);
      loadInvoices(1);
    } catch (err) {
      const details = err.response?.data?.error?.details;
      const detailMsg = Array.isArray(details) && details.length
        ? details.map((d) => d.message).join(' · ')
        : null;
      toast.error(detailMsg || err.response?.data?.error?.message || 'خطأ');
    }
  };

  const recordPayment = async (e) => {
    e.preventDefault();
    const lines = paymentLines
      .map((l) => ({ method: l.method, amount: Number(l.amount) }))
      .filter((l) => l.amount > 0);
    if (!lines.length) {
      toast.error(t('billing.selectPaymentMethodRequired'));
      return;
    }
    if (lines.some((l) => !l.method)) {
      toast.error(t('billing.splitPaymentNeedMethod'));
      return;
    }
    const balance = paymentPreview?.balanceDue ?? Number(selectedInvoice?.balance_due || 0);
    const sum = lines.reduce((s, l) => s + l.amount, 0);
    if (Math.abs(sum - balance) > 0.02) {
      toast.error(t('billing.splitPaymentSumMismatch', { balance: balance.toFixed(2) }));
      return;
    }
    const storeCreditUsed = lines
      .filter((l) => l.method === 'store_credit')
      .reduce((s, l) => s + l.amount, 0);
    const availableCredit = Number(selectedInvoice?.customer_store_credit_balance || 0);
    if (storeCreditUsed > 0.009 && storeCreditUsed - availableCredit > 0.02) {
      toast.error(t('billing.storeCreditExceeds', { available: availableCredit.toFixed(2) }));
      return;
    }
    try {
      const invoiceId = selectedInvoice.id;
      for (let i = 0; i < lines.length; i += 1) {
        await billingAPI.recordPayment({
          invoice_id: invoiceId,
          amount: lines[i].amount,
          method: lines[i].method,
          reference_number: paymentForm.reference_number,
          notes: paymentForm.notes,
        });
      }
      toast.success('تم تسجيل الدفع');
      setPaymentModal(false);
      setPaymentForm({ reference_number: '', notes: '' });
      setPaymentLines([{ method: '', amount: '' }]);
      loadInvoices(page);
      if (detailInvoice?.id === invoiceId) openInvoiceDetail({ id: invoiceId });
      await printThermalReceipt(invoiceId, {
        paymentMethod: lines.map((l) => l.method).join('+'),
      });
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'خطأ');
    }
  };

  const openPayment = async (invoice) => {
    let inv = invoice;
    if (inv.balance_due === undefined || inv.subtotal === undefined) {
      try {
        const { data } = await billingAPI.getInvoice(invoice.id);
        inv = data.data;
      } catch {
        inv = invoice;
      }
    }
    setSelectedInvoice(inv);
    const paid = parseFloat(inv.total_paid || 0);
    const credited = parseFloat(inv.credit_notes_total || 0);
    const total = parseFloat(inv.total) || 0;
    const balanceDue = inv.balance_due != null
      ? Math.max(0, parseFloat(inv.balance_due))
      : Math.max(0, total - paid - credited);
    setPaymentForm({ reference_number: '', notes: '' });
    setPaymentLines([{ method: '', amount: String(balanceDue.toFixed(2)) }]);
    setPaymentModal(true);
  };

  const paymentPreview = useMemo(() => {
    if (!selectedInvoice) return null;
    const paid = parseFloat(selectedInvoice.total_paid || 0);
    const credited = parseFloat(selectedInvoice.credit_notes_total || 0);
    const total = parseFloat(selectedInvoice.total) || 0;
    const balanceDue = selectedInvoice.balance_due != null
      ? Math.max(0, parseFloat(selectedInvoice.balance_due))
      : Math.max(0, total - paid - credited);
    return {
      subtotal: parseFloat(selectedInvoice.subtotal) || 0,
      discountAmount: parseFloat(selectedInvoice.discount_amount) || 0,
      packageDiscountAmount: parseFloat(selectedInvoice.package_discount_amount) || 0,
      fieldVisitDiscountAmount: parseFloat(selectedInvoice.field_visit_discount_amount) || 0,
      taxAmount: parseFloat(selectedInvoice.tax_amount) || 0,
      total,
      balanceDue,
    };
  }, [selectedInvoice]);

  useEffect(() => {
    if (!paymentModal || !paymentPreview) return;
    setPaymentLines((prev) => {
      if (prev.length !== 1) return prev;
      return [{ ...prev[0], amount: String(paymentPreview.balanceDue.toFixed(2)) }];
    });
  }, [paymentModal, paymentPreview?.balanceDue]);

  const openInvoicePdf = async (invoiceId, regenerate = false) => {
    setPdfLoading(true);
    try {
      await billingAPI.openInvoicePdf(invoiceId, { regenerate });
    } catch {
      toast.error(t('billing.pdfFailed'));
    } finally {
      setPdfLoading(false);
    }
  };

  const printThermalReceipt = async (invoiceOrId, { paymentMethod } = {}) => {
    setPdfLoading(true);
    try {
      const id = typeof invoiceOrId === 'string' ? invoiceOrId : invoiceOrId?.id;
      if (!id) return;
      const result = await printInvoiceToEpson(id);
      toast.success(t('billing.thermalPrintOk', { printer: result.printer }));
    } catch (error) {
      if (error?.code === EPSON_PRINT_ERROR.BRIDGE_UNAVAILABLE) {
        toast.error(t('billing.thermalBridgeRequired'), { duration: 8000 });
      } else if (error?.code === EPSON_PRINT_ERROR.PRINTER_UNAVAILABLE) {
        toast.error(t('billing.thermalPrinterMissing'), { duration: 8000 });
      } else {
        toast.error(t('billing.thermalPrintFailed'));
      }
    } finally {
      setPdfLoading(false);
    }
  };

  const columns = [
    { key: 'invoice_number', label: t('billing.invoice') },
    { key: 'customer_name', label: t('customers.fullName') },
    { key: 'before_discount', label: t('billing.amountBeforeDiscount'), render: (r) => `SAR ${storedInvoiceAmounts(r).beforeDiscount.toFixed(2)}` },
    { key: 'discount', label: t('billing.discount'), render: (r) => `SAR ${storedInvoiceAmounts(r).discount.toFixed(2)}` },
    { key: 'net_before_tax', label: t('billing.netBeforeTax'), render: (r) => `SAR ${storedInvoiceAmounts(r).netBeforeTax.toFixed(2)}` },
    { key: 'tax_amount', label: t('billing.tax'), render: (r) => `SAR ${storedInvoiceAmounts(r).tax.toFixed(2)}` },
    { key: 'total', label: t('billing.total'), render: (r) => `SAR ${storedInvoiceAmounts(r).total.toFixed(2)}` },
    { key: 'status', label: t('common.status'), render: (r) => (
      <StatusBadge status={invoiceDisplayStatus(r)} label={statusLabel(r)} />
    ) },
    { key: 'created_at', label: t('common.date'), render: (r) => new Date(r.created_at).toLocaleDateString() },
    { key: 'actions', label: t('common.actions'), render: (r) => (
      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => openInvoicePdf(r.id)}
          className="text-primary-600 text-sm flex items-center gap-1"
          title={t('billing.downloadPdf')}
        >
          <Download size={14} />
        </button>
        <button
          type="button"
          onClick={() => printThermalReceipt(r)}
          className="text-primary-600 text-sm flex items-center gap-1"
          title={t('billing.printThermal')}
        >
          <Printer size={14} /> {t('billing.printThermal')}
        </button>
        {canPay && invoiceNeedsPayment(r) ? (
          <button type="button" onClick={() => openPayment(r)} className="text-primary-600 text-sm flex items-center gap-1">
            <CreditCard size={14} /> {t('billing.payment')}
          </button>
        ) : null}
      </div>
    )},
  ];

  const lineSubtotals = useMemo(() => splitLineSubtotals(invoiceForm.items, { catalogPrices: true }), [invoiceForm.items]);
  const invoiceTotals = useMemo(
    () => calcSplitTotals(
      invoiceForm.items, discountType, discountValue, fieldVisitDiscountType, fieldVisitDiscountValue,
      VAT_RATE, {
        catalogPrices: true,
        packageDiscountType,
        packageDiscountValue,
      },
    ),
    [
      invoiceForm.items, discountType, discountValue,
      packageDiscountType, packageDiscountValue,
      fieldVisitDiscountType, fieldVisitDiscountValue,
    ],
  );

  return (
    <div>
      <div className="mb-6 card p-4 border-primary-200 bg-primary-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="font-semibold text-primary-800">{t('accounting.billingHintTitle')}</p>
          <p className="text-sm text-primary-600">{t('accounting.billingHintBody')}</p>
        </div>
        <Link to="/accounting" className="btn-primary flex items-center gap-2 shrink-0">
          <BarChart3 size={18} /> {t('accounting.openModule')}
        </Link>
      </div>

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
        <h1 className="text-2xl font-bold">{t('billing.title')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/accounting" className="btn-secondary flex items-center gap-2">
            <BarChart3 size={18} /> {t('nav.accounting')}
          </Link>
          <Link to="/invoice-settings" className="btn-secondary flex items-center gap-2">
            <Receipt size={18} /> {t('nav.invoiceSettings')}
          </Link>
          {canSendZatca && (
            <button
              type="button"
              onClick={sendAllInvoicesToZatca}
              disabled={sendingZatca}
              className="btn-secondary flex items-center gap-2"
            >
              <Send size={18} /> {sendingZatca ? t('common.loading') : t('billing.sendAllToZatca')}
            </button>
          )}
          <button onClick={() => setInvoiceModal(true)} className="btn-primary flex items-center gap-2">
            <Plus size={18} /> {t('billing.invoice')}
          </button>
        </div>
      </div>

      <div className="flex gap-2 mb-6">
        <button onClick={() => setTab('invoices')} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === 'invoices' ? 'bg-primary-600 text-white' : 'bg-gray-200 dark:bg-gray-700'}`}>
          {t('billing.invoice')}
        </button>
        <button onClick={() => setTab('packages')} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === 'packages' ? 'bg-primary-600 text-white' : 'bg-gray-200 dark:bg-gray-700'}`}>
          {t('billing.packages')}
        </button>
      </div>

      {tab === 'invoices' ? (
        <>
          <DataTable columns={columns} data={invoices} loading={loading} onRowClick={openInvoiceDetail} />
          {pagination.total > 0 && (
            <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-600">
              <span>
                {i18n.language === 'ar'
                  ? `عرض ${invoices.length} من ${pagination.total}`
                  : `Showing ${invoices.length} of ${pagination.total}`}
                {pagination.totalPages > 1 && (
                  <> · {i18n.language === 'ar' ? `صفحة ${pagination.page} / ${pagination.totalPages}` : `Page ${pagination.page} / ${pagination.totalPages}`}</>
                )}
              </span>
              {pagination.totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary py-1 px-3 disabled:opacity-40"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    {i18n.language === 'ar' ? 'السابق' : 'Previous'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary py-1 px-3 disabled:opacity-40"
                    disabled={page >= pagination.totalPages || loading}
                    onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  >
                    {i18n.language === 'ar' ? 'التالي' : 'Next'}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {packages.map((pkg) => (
            <div key={pkg.id} className="card">
              <h3 className="font-semibold">{pkg.name}</h3>
              <p className="text-2xl font-bold text-primary-600 mt-2">{fmtCatalog(pkg.price)}</p>
              {pkg.test_names?.filter(Boolean).length > 0 && (
                <p className="text-sm text-gray-500 mt-2">{pkg.test_names.join(', ')}</p>
              )}
            </div>
          ))}
          {!packages.length && <p className="text-gray-500">{t('common.noData')}</p>}
        </div>
      )}

      <Modal
        isOpen={!!detailInvoice || detailLoading}
        onClose={() => { setDetailInvoice(null); setDetailLoading(false); }}
        title={detailInvoice ? `${t('billing.invoiceDetails')} — ${detailInvoice.invoice_number}` : t('billing.invoiceDetails')}
        size="xl"
      >
        {detailLoading ? (
          <p className="text-center py-8 text-gray-500">{t('common.loading')}</p>
        ) : detailInvoice && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
              <div><span className="text-gray-500">{t('customers.fullName')}:</span> {detailInvoice.customer_name}</div>
              <div><span className="text-gray-500">{t('common.status')}:</span> <StatusBadge status={invoiceDisplayStatus(detailInvoice)} label={statusLabel(detailInvoice)} /></div>
              <div><span className="text-gray-500">{t('common.date')}:</span> {new Date(detailInvoice.created_at).toLocaleString()}</div>
              <div><span className="text-gray-500">{t('billing.total')}:</span> <strong>SAR {parseFloat(detailInvoice.total).toFixed(2)}</strong></div>
              <div><span className="text-gray-500">{t('billing.paid')}:</span> SAR {parseFloat(detailInvoice.total_paid || 0).toFixed(2)}</div>
              <div><span className="text-gray-500">{t('billing.balanceDue')}:</span> <strong className="text-amber-700">SAR {parseFloat(detailInvoice.balance_due || 0).toFixed(2)}</strong></div>
              {detailInvoice.zatca_submit?.status && (
                <div>
                  <span className="text-gray-500">{t('billing.zatcaStatus')}:</span>{' '}
                  {t(`billing.zatcaSubmitStatus.${detailInvoice.zatca_submit.status}`, { defaultValue: detailInvoice.zatca_submit.status })}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openInvoicePdf(detailInvoice.id)}
                disabled={pdfLoading}
                className="btn-secondary flex items-center gap-2 text-sm"
              >
                <Download size={16} /> {pdfLoading ? t('common.loading') : t('billing.downloadPdf')}
              </button>
              <button
                type="button"
                onClick={() => printThermalReceipt(detailInvoice)}
                disabled={pdfLoading}
                className="btn-primary flex items-center gap-2 text-sm"
              >
                <Printer size={16} /> {t('billing.printThermal')}
              </button>
              <button
                type="button"
                onClick={() => openInvoicePdf(detailInvoice.id, true)}
                disabled={pdfLoading}
                className="btn-secondary flex items-center gap-2 text-sm"
              >
                <Printer size={16} /> {t('billing.regeneratePdf')}
              </button>
              {canSendZatca && !['cancelled', 'refunded'].includes(detailInvoice.status) && (
                <button
                  type="button"
                  onClick={() => sendInvoiceToZatca(detailInvoice)}
                  disabled={sendingZatca || detailInvoice.zatca_submit?.status === 'reported'}
                  className="btn-primary flex items-center gap-2 text-sm"
                >
                  <Send size={16} />
                  {sendingZatca
                    ? t('common.loading')
                    : detailInvoice.zatca_submit?.status === 'reported'
                      ? t('billing.zatcaAlreadySent')
                      : t('billing.sendToZatca')}
                </button>
              )}
            </div>

            <div>
              <h4 className="font-semibold mb-2">{t('billing.itemsByAnimal')}</h4>
              <div className="space-y-3">
                {animalGroups.map((group) => (
                  <div key={group.animal_id || 'general'} className="border rounded-lg overflow-hidden">
                    <div className="bg-primary-50 dark:bg-primary-900/30 px-3 py-2 font-medium text-sm">
                      {group.label}
                    </div>
                    <div className="divide-y">
                      {group.items.map((item) => (
                        <div key={item.id} className="flex justify-between px-3 py-2 text-sm">
                          <span>{item.description || item.test_name} × {item.quantity}</span>
                          <span>SAR {parseFloat(item.total_price).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-gray-50 dark:bg-gray-700/50 p-4 rounded-lg text-sm space-y-1">
              <div className="flex justify-between"><span>{t('billing.amountBeforeDiscount')}:</span><span>SAR {storedInvoiceAmounts(detailInvoice).beforeDiscount.toFixed(2)}</span></div>
              <div className="flex justify-between"><span>{t('billing.discount')}:</span><span>SAR {storedInvoiceAmounts(detailInvoice).discount.toFixed(2)}</span></div>
              <div className="flex justify-between"><span>{t('billing.netBeforeTax')}:</span><span>SAR {storedInvoiceAmounts(detailInvoice).netBeforeTax.toFixed(2)}</span></div>
              {parseFloat(detailInvoice.discount_amount) > 0 && (
                <div className="flex justify-between"><span>{t('billing.testsDiscount')}:</span><span>- SAR {parseFloat(detailInvoice.discount_amount).toFixed(2)}</span></div>
              )}
              {parseFloat(detailInvoice.package_discount_amount) > 0 && (
                <div className="flex justify-between"><span>{t('billing.packagesDiscount')}:</span><span>- SAR {parseFloat(detailInvoice.package_discount_amount).toFixed(2)}</span></div>
              )}
              {parseFloat(detailInvoice.field_visit_discount_amount) > 0 && (
                <div className="flex justify-between"><span>{t('billing.fieldVisitDiscount')}:</span><span>- SAR {parseFloat(detailInvoice.field_visit_discount_amount).toFixed(2)}</span></div>
              )}
              <div className="flex justify-between"><span>{t('billing.tax')}:</span><span>SAR {storedInvoiceAmounts(detailInvoice).tax.toFixed(2)}</span></div>
              <div className="flex justify-between font-bold"><span>{t('billing.total')}:</span><span>SAR {storedInvoiceAmounts(detailInvoice).total.toFixed(2)}</span></div>
              {parseFloat(detailInvoice.total_paid || 0) > 0 && (
                <div className="flex justify-between text-green-700"><span>{t('billing.paid')}:</span><span>SAR {parseFloat(detailInvoice.total_paid).toFixed(2)}</span></div>
              )}
              {parseFloat(detailInvoice.balance_due || 0) > 0.009 && (
                <div className="flex justify-between font-bold text-amber-700"><span>{t('billing.balanceDue')}:</span><span>SAR {parseFloat(detailInvoice.balance_due).toFixed(2)}</span></div>
              )}
            </div>

            {(detailInvoice.payments || []).length > 0 && (
              <div>
                <h4 className="font-semibold mb-2">{t('billing.paymentHistory')}</h4>
                <div className="border rounded-lg overflow-hidden text-sm">
                  <div className="grid grid-cols-4 gap-2 bg-primary-50 dark:bg-primary-900/30 px-3 py-2 font-medium text-xs">
                    <span>{t('common.date')}</span>
                    <span>{t('billing.paymentMethod')}</span>
                    <span>{t('billing.amount')}</span>
                    <span>{t('billing.reference')}</span>
                  </div>
                  {detailInvoice.payments.map((p) => (
                    <div key={p.id} className="grid grid-cols-4 gap-2 px-3 py-2 border-t">
                      <span>{new Date(p.created_at).toLocaleString()}</span>
                      <span>{paymentMethodLabel(p.method)}</span>
                      <span className="font-medium">SAR {parseFloat(p.amount).toFixed(2)}</span>
                      <span className="text-gray-500 truncate">{p.reference_number || '—'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <CreditNotePanel
              invoice={detailInvoice}
              canCreate={canRefund}
              onIssued={async () => {
                await openInvoiceDetail({ id: detailInvoice.id });
                loadInvoices(page);
              }}
            />

            {canTamara && tamaraShare?.invoiceId === detailInvoice.id && tamaraShare.url && (
              <div className="rounded border border-primary-200 bg-primary-50 dark:bg-primary-900/20 p-3 space-y-2">
                <p className="text-sm font-medium">{t('billing.tamaraSendToCustomer')}</p>
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  {tamaraShare.notification?.failed
                    ? t('billing.tamaraNotifyFailedHint')
                    : tamaraShare.notification?.dryRun
                      ? t('billing.tamaraNotifyDryRun')
                      : t('billing.tamaraNotifySentHint')}
                </p>
                <p className="text-xs break-all text-gray-600 dark:text-gray-300">{tamaraShare.url}</p>
                <div className="flex flex-wrap gap-2 justify-end">
                  <button
                    type="button"
                    className="btn-secondary text-sm"
                    onClick={() => copyTamaraLink(tamaraShare.url)}
                  >
                    {t('billing.tamaraCopyLink')}
                  </button>
                </div>
              </div>
            )}

            {canPay && invoiceNeedsPayment(detailInvoice) && (
              <div className="flex justify-end gap-2 flex-wrap items-center">
                {canTamara && (
                  <>
                    <select
                      value={tamaraChannel}
                      onChange={(e) => setTamaraChannel(e.target.value)}
                      className="input-field w-auto text-sm"
                      disabled={tamaraLoading}
                      aria-label={t('billing.tamaraNotifyChannel')}
                    >
                      <option value="whatsapp">{t('billing.tamaraChannelWhatsapp')}</option>
                      <option value="sms">{t('billing.tamaraChannelSms')}</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => startTamaraCheckout(detailInvoice)}
                      disabled={tamaraLoading}
                      className="btn-secondary flex items-center gap-2"
                    >
                      <CreditCard size={16} />
                      {tamaraLoading ? t('common.loading') : t('billing.payWithTamara')}
                    </button>
                  </>
                )}
                <button onClick={() => openPayment(detailInvoice)} className="btn-primary flex items-center gap-2">
                  <CreditCard size={16} /> {t('billing.payment')}
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal isOpen={invoiceModal} onClose={() => setInvoiceModal(false)} title={t('billing.invoice')} size="xl">
        <form onSubmit={createInvoice} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">{t('customers.fullName')}</label>
              <CustomerSearch
                value={invoiceForm.customer_id}
                onChange={(id, customer) => {
                  setInvoiceForm({ ...invoiceForm, customer_id: id });
                  setInvoicePayerKind(customer?.kind === 'veterinarian' ? 'veterinarian' : 'customer');
                }}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <DiscountField
              subtotal={lineSubtotals.testSubtotal}
              type={discountType}
              value={discountValue}
              onTypeChange={setDiscountType}
              onValueChange={setDiscountValue}
              labelKey="billing.testsDiscount"
              animalCount={discountVolumeCount(invoiceForm.items)}
              onPresetChange={setServiceDiscountPreset}
              scope="tests"
              allowOpen={hasPermission('billing.open_discount')}
              payerKind={invoicePayerKind}
            />
            <DiscountField
              subtotal={lineSubtotals.packageSubtotal}
              type={packageDiscountType}
              value={packageDiscountValue}
              onTypeChange={setPackageDiscountType}
              onValueChange={setPackageDiscountValue}
              labelKey="billing.packagesDiscount"
              animalCount={discountVolumeCount(invoiceForm.items)}
              onPresetChange={setPackageDiscountPreset}
              scope="packages"
              allowOpen={hasPermission('billing.open_discount')}
              payerKind={invoicePayerKind}
            />
            <DiscountField
              subtotal={lineSubtotals.fieldVisitSubtotal}
              type={fieldVisitDiscountType}
              value={fieldVisitDiscountValue}
              onTypeChange={setFieldVisitDiscountType}
              onValueChange={setFieldVisitDiscountValue}
              labelKey="billing.fieldVisitDiscount"
              animalCount={discountVolumeCount(invoiceForm.items)}
              onPresetChange={setFieldVisitDiscountPreset}
              scope="field_visit"
              allowOpen={hasPermission('billing.open_discount')}
              payerKind={invoicePayerKind}
            />
          </div>

          <div className="border rounded-lg p-4 space-y-3">
            <h4 className="font-medium">إضافة بند</h4>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
              <select value={newItem.test_id} onChange={(e) => {
                const test = tests.find((t) => t.id === e.target.value);
                setNewItem({ ...newItem, test_id: e.target.value, description: test?.name || '', unit_price: test?.price || 0 });
              }} className="input-field">
                <option value="">فحص (اختياري)</option>
                {tests.map((t) => <option key={t.id} value={t.id}>{t.name} - {fmtCatalog(t.price)}</option>)}
              </select>
              <input placeholder="الوصف" value={newItem.description} onChange={(e) => setNewItem({ ...newItem, description: e.target.value })} className="input-field" />
              <input type="number" min="1" placeholder="الكمية" value={newItem.quantity} onChange={(e) => setNewItem({ ...newItem, quantity: e.target.value })} className="input-field" />
              <input type="number" min="0" placeholder="السعر" value={newItem.unit_price} onChange={(e) => setNewItem({ ...newItem, unit_price: e.target.value })} className="input-field" />
            </div>
            <button type="button" onClick={addItem} className="btn-secondary text-sm">+ إضافة بند</button>
            {packages.length > 0 && (
              <div className="flex flex-col sm:flex-row gap-2 mt-2">
                <select
                  className="input-field flex-1"
                  value={selectedPackageId}
                  onChange={(e) => setSelectedPackageId(e.target.value)}
                >
                  <option value="">{t('priceList.selectPackage')}</option>
                  {packages.map((pkg) => (
                    <option key={pkg.id} value={pkg.id}>
                      {pkg.name} ({fmtCatalog(pkg.price)})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="1"
                  className="input-field w-24"
                  value={packageQuantity}
                  onChange={(e) => setPackageQuantity(e.target.value)}
                  placeholder={t('priceList.quantity', { defaultValue: 'الكمية' })}
                  title={t('priceList.quantity', { defaultValue: 'الكمية' })}
                />
                <button
                  type="button"
                  onClick={addPackageItem}
                  disabled={!selectedPackageId}
                  className="btn-secondary text-sm flex items-center gap-1 whitespace-nowrap"
                >
                  <Package size={16} /> {t('priceList.selectPackage')}
                </button>
              </div>
            )}
            <div className="mt-3 p-3 border rounded-lg bg-primary-50/40 space-y-2">
              <p className="text-sm font-medium flex items-center gap-2">
                <MapPin size={16} />
                {t('priceList.addFieldVisit')}
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[200px]">
                  <FieldVisitDistanceField
                    fieldVisit={fieldVisit}
                    km={fieldVisitKm}
                    onKmChange={setFieldVisitKm}
                    fmt={fmtCatalog}
                  />
                </div>
                <button
                  type="button"
                  onClick={addFieldVisitItem}
                  disabled={fieldVisitKm === ''}
                  className="btn-secondary text-sm"
                >
                  {t('priceList.addFieldVisit')}
                </button>
              </div>
            </div>
            {invoiceForm.items.length > 0 && (
              <div className="text-sm space-y-1 mt-2">
                {invoiceForm.items.map((item, i) => (
                  <div key={i} className="flex justify-between bg-gray-50 dark:bg-gray-700/50 p-2 rounded">
                    <span>{item.description} x{item.quantity}</span>
                    <span>SAR {(item.unit_price * item.quantity).toFixed(2)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-gray-50 dark:bg-gray-700/50 p-4 rounded-lg text-sm space-y-1">
            <div className="flex justify-between"><span>{t('billing.subtotal')}:</span><span>{fmtNet(invoiceTotals.subtotal)}</span></div>
            {invoiceTotals.discountAmount > 0 && (
              <div className="flex justify-between text-red-600">
                <span>{t('billing.testsDiscount')}:</span>
                <span>- {fmtNet(invoiceTotals.discountAmount)}</span>
              </div>
            )}
            {invoiceTotals.packageDiscountAmount > 0 && (
              <div className="flex justify-between text-red-600">
                <span>{t('billing.packagesDiscount')}:</span>
                <span>- {fmtNet(invoiceTotals.packageDiscountAmount)}</span>
              </div>
            )}
            {invoiceTotals.fieldVisitDiscountAmount > 0 && (
              <div className="flex justify-between text-red-600">
                <span>{t('billing.fieldVisitDiscount')}:</span>
                <span>- {fmtNet(invoiceTotals.fieldVisitDiscountAmount)}</span>
              </div>
            )}
            <div className="flex justify-between"><span>{t('billing.tax')}:</span><span>{fmtNet(invoiceTotals.taxAmount)}</span></div>
            <div className="flex justify-between font-bold text-base"><span>{t('billing.total')}:</span><span>{fmtGross(invoiceTotals.total)}</span></div>
          </div>

          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => setInvoiceModal(false)} className="btn-secondary">{t('common.cancel')}</button>
            <button type="submit" className="btn-primary">{t('common.save')}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={paymentModal} onClose={() => setPaymentModal(false)} title={`${t('billing.payment')} — ${selectedInvoice?.invoice_number}`}>
        <form onSubmit={recordPayment} className="space-y-4">
          {paymentPreview && (
            <div className="bg-gray-50 dark:bg-gray-700/50 p-3 rounded-lg text-sm space-y-1">
              <div className="flex justify-between"><span>{t('billing.subtotal')}</span><span>SAR {paymentPreview.subtotal.toFixed(2)}</span></div>
              {paymentPreview.discountAmount > 0 && (
                <div className="flex justify-between text-red-600">
                  <span>{t('billing.testsDiscount')}</span><span>- SAR {paymentPreview.discountAmount.toFixed(2)}</span>
                </div>
              )}
              {paymentPreview.packageDiscountAmount > 0 && (
                <div className="flex justify-between text-red-600">
                  <span>{t('billing.packagesDiscount')}</span><span>- SAR {paymentPreview.packageDiscountAmount.toFixed(2)}</span>
                </div>
              )}
              {paymentPreview.fieldVisitDiscountAmount > 0 && (
                <div className="flex justify-between text-red-600">
                  <span>{t('billing.fieldVisitDiscount')}</span><span>- SAR {paymentPreview.fieldVisitDiscountAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between"><span>{t('billing.tax')}</span><span>SAR {paymentPreview.taxAmount.toFixed(2)}</span></div>
              <div className="flex justify-between font-semibold"><span>{t('billing.total')}</span><span>SAR {paymentPreview.total.toFixed(2)}</span></div>
              <div className="flex justify-between text-primary-700 font-bold border-t pt-1 mt-1">
                <span>{t('billing.balanceDue')}</span><span>SAR {paymentPreview.balanceDue.toFixed(2)}</span>
              </div>
              {canStoreCredit && Number(selectedInvoice?.customer_store_credit_balance || 0) > 0.009 && (
                <div className="flex justify-between text-emerald-700 font-medium">
                  <span>{t('customers.storeCreditAvailable')}</span>
                  <span>SAR {Number(selectedInvoice.customer_store_credit_balance).toFixed(2)}</span>
                </div>
              )}
            </div>
          )}

          <p className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/30 p-2 rounded">
            {t('billing.creditNoteAfterIssue')}
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-sm font-medium">{t('billing.splitPayment')}</label>
              <button
                type="button"
                className="text-xs text-primary-600 hover:underline"
                onClick={() => setPaymentLines((prev) => [...prev, { method: '', amount: '' }])}
              >
                {t('billing.addPaymentLine')}
              </button>
            </div>
            {paymentLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2 items-end">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">{t('billing.paymentMethod')}</label>
                  <select
                    value={line.method}
                    onChange={(e) => {
                      const method = e.target.value;
                      setPaymentLines((prev) => prev.map((l, i) => (i === idx ? { ...l, method } : l)));
                    }}
                    className="input-field"
                    required
                  >
                    <option value="" disabled>{t('billing.selectPaymentMethod')}</option>
                    <option value="cash">{t('billing.paymentMethods.cash')}</option>
                    <option value="card">{t('billing.paymentMethods.card')}</option>
                    <option value="bank_transfer">{t('billing.paymentMethods.bank_transfer')}</option>
                    <option value="credit">{t('billing.paymentMethods.credit')}</option>
                    <option value="tamara">{t('billing.paymentMethods.tamara')}</option>
                    {canStoreCredit && Number(selectedInvoice?.customer_store_credit_balance || 0) > 0.009 && (
                      <option value="store_credit">{t('billing.paymentMethods.store_credit')}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">{t('billing.amount')} (SAR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={line.amount}
                    onChange={(e) => {
                      const amount = e.target.value;
                      setPaymentLines((prev) => prev.map((l, i) => (i === idx ? { ...l, amount } : l)));
                    }}
                    className="input-field"
                    required
                  />
                </div>
                {paymentLines.length > 1 && (
                  <button
                    type="button"
                    className="btn-secondary text-xs py-2"
                    onClick={() => setPaymentLines((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    {t('billing.removePaymentLine')}
                  </button>
                )}
              </div>
            ))}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{t('billing.reference')}</label>
            <input value={paymentForm.reference_number} onChange={(e) => setPaymentForm({ ...paymentForm, reference_number: e.target.value })} className="input-field" />
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => setPaymentModal(false)} className="btn-secondary">{t('common.cancel')}</button>
            <button type="submit" className="btn-primary">{t('billing.payment')}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
