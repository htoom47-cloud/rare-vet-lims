import { useEffect, useState } from 'react';

import { useTranslation } from 'react-i18next';

import { Plus, Search, Scan, Printer, Route, Package } from 'lucide-react';

import toast from 'react-hot-toast';

import DataTable from '../components/ui/DataTable';

import StatusBadge from '../components/ui/StatusBadge';

import Modal from '../components/ui/Modal';

import BarcodeScanner from '../components/barcode/BarcodeScanner';

import BarcodeLabel from '../components/barcode/BarcodeLabel';
import BarcodeLabelErrorBoundary from '../components/barcode/BarcodeLabelErrorBoundary';
import { printSampleLabel } from '../utils/printLabel';
import { expandSampleLabelJobs, totalLabelCountForSample } from '../utils/labelCopies';

import WorkflowStepper from '../components/workflow/WorkflowStepper';
import CustomerSearch from '../components/customers/CustomerSearch';

import { samplesAPI, animalsAPI, testsAPI, billingAPI, resultsAPI } from '../services/api';
import { getResultsEntryTargets } from '../utils/parasitologyTests';
import { fmtCatalog } from '../utils/vat';
import { testDisplayName } from '../utils/formatResultValue';
import { packageLabel, packageTestIds } from '../utils/packageSelection';
import { useAuth } from '../context/AuthContext';
import { speciesLabel } from '../utils/speciesLabels';
import AiAnalysisPanel from '../components/ai/AiAnalysisPanel';

import { useNavigate, Link, useSearchParams } from 'react-router-dom';

const PAGE_SIZE = 20;

export default function Samples() {

  const { t, i18n } = useTranslation();

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission, hasAnyPermission, user } = useAuth();
  const canGenerateReport = hasPermission('reports.generate');
  const canReviewResults = hasAnyPermission(
    'results.validate', 'results.edit', 'results.unvalidate', 'results.enter'
  );
  const canAddTest = !!user?.features?.addTestToSample && hasPermission('sample_tests.add');

  const [samples, setSamples] = useState([]);

  const [detailSample, setDetailSample] = useState(null);
  const [detailAnimals, setDetailAnimals] = useState([]);
  const [reassignAnimalId, setReassignAnimalId] = useState('');
  const [reassigning, setReassigning] = useState(false);

  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');

  const [statusFilter, setStatusFilter] = useState('');

  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, page: 1, limit: PAGE_SIZE, totalPages: 0 });

  const [modalOpen, setModalOpen] = useState(false);

  const [scanOpen, setScanOpen] = useState(false);

  const [printSample, setPrintSample] = useState(null);

  const [animals, setAnimals] = useState([]);

  const [tests, setTests] = useState([]);

  const [packages, setPackages] = useState([]);

  const [form, setForm] = useState({
    customer_id: '', animal_id: '', test_ids: [], package_ids: [], priority: 'normal', notes: '',
  });



  const load = () => {

    setLoading(true);

    samplesAPI.list({ search, status: statusFilter, page, limit: PAGE_SIZE })
      .then(({ data }) => {
        setSamples(data.data || []);
        setPagination(data.pagination || { total: 0, page: 1, limit: PAGE_SIZE, totalPages: 0 });
      })
      .finally(() => setLoading(false));

  };



  useEffect(() => { load(); }, [search, statusFilter, page]);

  useEffect(() => {
    const id = searchParams.get('id');
    if (!id) return;
    samplesAPI.get(id)
      .then(({ data }) => {
        setDetailSample(data.data);
        setReassignAnimalId(data.data.animal_id || '');
        if (data.data.customer_id) {
          animalsAPI.listByOwner(data.data.customer_id)
            .then(setDetailAnimals)
            .catch(() => setDetailAnimals([]));
        } else {
          setDetailAnimals([]);
        }
      })
      .catch(() => toast.error('Sample not found'))
      .finally(() => {
        const next = new URLSearchParams(searchParams);
        next.delete('id');
        setSearchParams(next, { replace: true });
      });
  }, []);



  useEffect(() => {

    testsAPI.list({ limit: 500 }).then(({ data }) => setTests(data.data));

    testsAPI.listPackages().then(({ data }) => setPackages(data.data || [])).catch(() => {});

  }, []);



  useEffect(() => {

    if (form.customer_id) {

      animalsAPI.listByOwner(form.customer_id).then(setAnimals).catch(() => setAnimals([]));

    }

  }, [form.customer_id]);



  const handleSubmit = async (e) => {

    e.preventDefault();

    try {

      const { data } = await samplesAPI.create(form);

      toast.success(`${t('workflow.sampleCreated')}: ${data.data.sample_code}`);

      setModalOpen(false);

      setPrintSample(data.data);

      load();

    } catch (err) {

      toast.error(err.response?.data?.error?.message || 'Error');

    }

  };



  const handlePrintLabel = async (sample) => {
    try {
      await printSampleLabel(sample, { showDialog: true });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[Samples] handlePrintLabel', error);
      toast.error(t('samples.barcodeLabelBuildFailed'));
    }
  };

  const openPrintLabel = async (row) => {
    try {
      const { data } = await samplesAPI.get(row.id);
      setPrintSample(data.data);
    } catch {
      setPrintSample(row);
    }
  };



  const handleScan = async (barcode) => {

    try {

      const { data } = await samplesAPI.scan(barcode);

      const sample = data.data;

      setScanOpen(false);

      if (sample.status === 'pending') {

        if (window.confirm(t('workflow.markReceivedPrompt'))) {

          await samplesAPI.updateStatus(sample.id, { status: 'received' });

          toast.success(t('workflow.sampleReceived'));

          load();

        }

      } else {

        toast.success(`${sample.sample_code} — ${t(`samples.statuses.${sample.status}`)}`);

      }

      viewDetail(sample);

    } catch {

      toast.error('Sample not found');

    }

  };



  const updateStatus = async (id, status) => {

    await samplesAPI.updateStatus(id, { status });

    toast.success('تم تحديث الحالة');

    load();

    if (detailSample?.id === id) {

      const { data } = await samplesAPI.get(id);

      setDetailSample(data.data);

    }

  };



  const viewDetail = async (sample) => {
    const { data } = await samplesAPI.get(sample.id);
    setDetailSample(data.data);
    setReassignAnimalId(data.data.animal_id || '');
    if (data.data.customer_id) {
      animalsAPI.listByOwner(data.data.customer_id)
        .then(setDetailAnimals)
        .catch(() => setDetailAnimals([]));
    } else {
      setDetailAnimals([]);
    }
  };

  const reassignSampleAnimal = async () => {
    if (!detailSample || !reassignAnimalId || reassignAnimalId === detailSample.animal_id) return;
    setReassigning(true);
    try {
      const { data } = await samplesAPI.reassignAnimal(detailSample.id, reassignAnimalId);
      setDetailSample(data.data);
      toast.success(t('samples.reassignAnimalDone'));
      load();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('common.error'));
    } finally {
      setReassigning(false);
    }
  };



  const createInvoiceFromSample = async () => {

    if (!detailSample) return;

    try {

      const items = detailSample.tests.map((t) => ({

        test_id: t.test_id,

        description: t.test_name,

        quantity: 1,

        unit_price: parseFloat(t.price) || 0,

      }));

      const vetId = detailSample.supervising_veterinarian_id || null;
      const billToVet = !!user?.features?.vetSupervisedSamples && !!vetId;

      await billingAPI.createInvoice({

        customer_id: billToVet ? vetId : detailSample.customer_id,

        sample_id: detailSample.id,

        supervising_veterinarian_id: billToVet ? vetId : null,

        sample_owner_customer_id: billToVet ? detailSample.customer_id : null,

        items,

        discount_amount: 0,

      });

      toast.success(t('workflow.invoiceCreated'));

      viewDetail(detailSample);

    } catch (err) {

      toast.error(err.response?.data?.error?.message || 'خطأ');

    }

  };

  const saveSampleSupervisor = async (vetId) => {
    if (!detailSample || !user?.features?.vetSupervisedSamples) return;
    try {
      const { data } = await samplesAPI.setSupervisor(detailSample.id, vetId || null);
      setDetailSample(data.data);
      toast.success(t('common.save'));
      load();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('common.error'));
    }
  };



  const generateReportOnly = () => {
    if (!detailSample) return;
    setDetailSample(null);
    navigate(`/reports?generate=${detailSample.id}`);
  };

  const canRemoveTest = hasAnyPermission('sample_tests.remove', 'samples.delete');
  const canCancelTest = hasAnyPermission('sample_tests.cancel', 'samples.update');
  const canReactivateTest = hasAnyPermission('sample_tests.reactivate');

  const [testMenuId, setTestMenuId] = useState(null);
  const [historyModal, setHistoryModal] = useState(null);
  const [duplicates, setDuplicates] = useState([]);
  const [addTestModal, setAddTestModal] = useState(false);
  const [addTestIds, setAddTestIds] = useState([]);
  const [addingTests, setAddingTests] = useState(false);

  const refreshDetail = async () => {
    if (!detailSample) return;
    try {
      const { data } = await samplesAPI.get(detailSample.id);
      setDetailSample(data.data);
      const { data: dupData } = await samplesAPI.duplicateTests(detailSample.id);
      setDuplicates(dupData.data || []);
    } catch { /* */ }
  };

  const handleRemoveTest = async (test) => {
    if (!window.confirm(t('samples.testActions.confirmRemove'))) return;
    try {
      await samplesAPI.removeTest(detailSample.id, test.id);
      toast.success(t('samples.testActions.removed'));
      refreshDetail();
      load();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('samples.testActions.reportLocked'));
    }
  };

  const handleCancelTest = async (test) => {
    if (!window.confirm(t('samples.testActions.confirmCancel'))) return;
    try {
      await samplesAPI.cancelTest(detailSample.id, test.id);
      toast.success(t('samples.testActions.cancelled'));
      refreshDetail();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('samples.testActions.reportLocked'));
    }
  };

  const handleReactivateTest = async (test) => {
    const msg = test.has_results
      ? `${t('samples.testActions.warnReactivateResults')}\n\n${t('samples.testActions.confirmReactivate')}`
      : t('samples.testActions.confirmReactivate');
    if (!window.confirm(msg)) return;
    try {
      await samplesAPI.reactivateTest(detailSample.id, test.id);
      toast.success(t('samples.testActions.reactivated'));
      refreshDetail();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'خطأ');
    }
  };

  const handleViewHistory = async (test) => {
    try {
      const { data } = await samplesAPI.testHistory(detailSample.id, test.id);
      setHistoryModal({ test, entries: data.data || [] });
    } catch { setHistoryModal({ test, entries: [] }); }
  };

  const openAddTestModal = () => {
    setAddTestIds([]);
    setAddTestModal(true);
  };

  const handleAddTests = async () => {
    if (!detailSample || !addTestIds.length) return;
    if (!window.confirm(t('samples.testActions.addConfirm'))) return;
    setAddingTests(true);
    try {
      const { data } = await samplesAPI.addTests(detailSample.id, addTestIds);
      const inv = data.data?.supplemental_invoice?.invoice_number || '—';
      toast.success(t('samples.testActions.added', { invoice: inv }));
      setAddTestModal(false);
      setAddTestIds([]);
      await refreshDetail();
      load();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('samples.testActions.reportLocked'));
    } finally {
      setAddingTests(false);
    }
  };

  const existingActiveTestIds = new Set(
    (detailSample?.tests || [])
      .filter((st) => st.status !== 'cancelled')
      .map((st) => st.test_id)
  );
  const addableTests = tests.filter((t) => t.is_active !== false && !existingActiveTestIds.has(t.id));

  useEffect(() => {
    if (detailSample) {
      samplesAPI.duplicateTests(detailSample.id)
        .then(({ data }) => setDuplicates(data.data || []))
        .catch(() => setDuplicates([]));
    } else {
      setDuplicates([]);
      setTestMenuId(null);
    }
  }, [detailSample?.id]);

  const columns = [

    { key: 'sample_code', label: 'Sample ID' },

    { key: 'barcode', label: t('samples.barcode') },

    { key: 'customer_name', label: t('customers.fullName') },

    { key: 'animal_code', label: t('animals.animalId'), render: (r) => (
      <span title={r.animal_name || ''}>
        {r.animal_code}
        {r.animal_name ? ` · ${r.animal_name}` : ''}
      </span>
    ) },

    { key: 'animal_type', label: t('samples.animalType'), render: (r) => (
      speciesLabel(r.animal_type, i18n.language === 'ar') || '—'
    ) },

    { key: 'received_at', label: t('samples.receivedAt'), render: (r) => {
      const value = r.received_date || r.created_at;
      if (!value) return '—';
      return new Date(value).toLocaleString(i18n.language === 'ar' ? 'ar-SA' : 'en-GB', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Riyadh',
      });
    } },

    { key: 'status', label: t('common.status'), render: (r) => <StatusBadge status={r.status} label={t(`samples.statuses.${r.status}`)} /> },

    { key: 'test_count', label: 'Tests' },

    { key: 'actions', label: t('common.actions'), render: (r) => (

      <div className="flex gap-2 flex-wrap">

        <button onClick={(e) => { e.stopPropagation(); viewDetail(r); }} className="text-primary-600 text-xs">{t('common.view')}</button>

        {r.status === 'pending' && <button onClick={(e) => { e.stopPropagation(); updateStatus(r.id, 'received'); }} className="text-blue-600 text-xs">{t('workflow.steps.deliver')}</button>}

        {r.status === 'received' && <button onClick={(e) => { e.stopPropagation(); updateStatus(r.id, 'running'); }} className="text-purple-600 text-xs">{t('samples.statuses.running')}</button>}

        <button onClick={(e) => { e.stopPropagation(); openPrintLabel(r); }} className="text-gray-600 text-xs flex items-center gap-1"><Printer size={12} /> {t('common.print')}</button>

      </div>

    )},

  ];



  return (

    <div>

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">

        <h1 className="text-2xl font-bold">{t('samples.title')}</h1>

        <div className="flex flex-wrap gap-2">

          <div className="relative">

            <Search size={18} className="absolute start-3 top-1/2 -translate-y-1/2 text-gray-400" />

            <input
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder={t('common.search')}
              className="input-field ps-10 w-48"
            />

          </div>

          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="input-field w-auto"
          >

            <option value="">All Status</option>

            {['pending', 'received', 'running', 'completed', 'rejected'].map((s) => (

              <option key={s} value={s}>{t(`samples.statuses.${s}`)}</option>

            ))}

          </select>

          <button onClick={() => setScanOpen(true)} className="btn-secondary flex items-center gap-2"><Scan size={18} /> {t('samples.scan')}</button>

          <Link to="/workflow" className="btn-secondary flex items-center gap-2"><Route size={18} /> {t('nav.workflow')}</Link>

          <button onClick={() => { setForm({ customer_id: '', animal_id: '', test_ids: [], package_ids: [], priority: 'normal', notes: '' }); setModalOpen(true); }} className="btn-primary flex items-center gap-2"><Plus size={18} /> {t('samples.register')}</button>

        </div>

      </div>



      <DataTable columns={columns} data={samples} loading={loading} onRowClick={viewDetail} />

      {pagination.total > 0 && (
        <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-600">
          <span>
            {i18n.language?.startsWith('ar')
              ? `عرض ${samples.length} من ${pagination.total}`
              : `Showing ${samples.length} of ${pagination.total}`}
            {pagination.totalPages > 1 && (
              <> · {i18n.language?.startsWith('ar') ? `صفحة ${pagination.page} / ${pagination.totalPages}` : `Page ${pagination.page} / ${pagination.totalPages}`}</>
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
                {i18n.language?.startsWith('ar') ? 'السابق' : 'Previous'}
              </button>
              <button
                type="button"
                className="btn-secondary py-1 px-3 disabled:opacity-40"
                disabled={page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                {i18n.language?.startsWith('ar') ? 'التالي' : 'Next'}
              </button>
            </div>
          )}
        </div>
      )}



      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title={t('samples.register')} size="lg">

        <p className="text-sm text-amber-600 dark:text-amber-400 mb-4">

          {t('workflow.caseSubtitle')} — <Link to="/workflow" className="underline font-medium">{t('nav.workflow')}</Link>

        </p>

        <form onSubmit={handleSubmit} className="space-y-4">

          <div className="grid grid-cols-2 gap-4">

            <div>

              <label className="block text-sm font-medium mb-1">{t('customers.fullName')}</label>

              <CustomerSearch

                value={form.customer_id}

                onChange={(id) => setForm({ ...form, customer_id: id, animal_id: '' })}

              />

            </div>

            <div>

              <label className="block text-sm font-medium mb-1">{t('animals.animalId')}</label>

              <select value={form.animal_id} onChange={(e) => setForm({ ...form, animal_id: e.target.value })} className="input-field" required>

                <option value="">Select</option>

                {animals.map((a) => <option key={a.id} value={a.id}>{a.animal_code} - {a.name_tag}</option>)}

              </select>

            </div>

          </div>

          {packages.length > 0 && (
            <div>
              <label className="block text-sm font-medium mb-1 flex items-center gap-1.5">
                <Package size={16} />
                {t('samples.selectPackages')}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-32 overflow-y-auto border rounded-lg p-2 mb-3">
                {packages.map((pkg) => (
                  <label key={pkg.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={form.package_ids.includes(pkg.id)}
                      onChange={(e) => {
                        const ids = e.target.checked
                          ? [...form.package_ids, pkg.id]
                          : form.package_ids.filter((id) => id !== pkg.id);
                        setForm({ ...form, package_ids: ids });
                      }}
                    />
                    <span className="flex-1">
                      {packageLabel(pkg, i18n)}
                      <span className="text-xs text-gray-500 ms-1">
                        ({t('samples.packageTestCount', { count: packageTestIds(pkg).length })})
                      </span>
                    </span>
                    <span className="text-primary-600">{fmtCatalog(pkg.price)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div>

            <label className="block text-sm font-medium mb-1">{t('samples.selectTests')}</label>

            <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border rounded-lg p-2">

              {tests.map((test) => (

                <label key={test.id} className="flex items-center gap-2 text-sm">

                  <input

                    type="checkbox"

                    checked={form.test_ids.includes(test.id)}

                    onChange={(e) => {

                      const ids = e.target.checked

                        ? [...form.test_ids, test.id]

                        : form.test_ids.filter((id) => id !== test.id);

                      setForm({ ...form, test_ids: ids });

                    }}

                  />

                  {test.name} ({fmtCatalog(test.price)})

                </label>

              ))}

            </div>

          </div>

          <div className="flex gap-2 justify-end">

            <button type="button" onClick={() => setModalOpen(false)} className="btn-secondary">{t('common.cancel')}</button>

            <button type="submit" className="btn-primary" disabled={!form.test_ids.length && !form.package_ids.length}>{t('common.save')}</button>

          </div>

        </form>

      </Modal>



      <Modal isOpen={scanOpen} onClose={() => setScanOpen(false)} title={t('samples.scan')}>

        <BarcodeScanner onScan={handleScan} onClose={() => setScanOpen(false)} />

      </Modal>



      <Modal isOpen={!!detailSample} onClose={() => setDetailSample(null)} title={detailSample?.sample_code} size="xl">

        {detailSample && (

          <div className="space-y-4">

            <WorkflowStepper context={{ sample: detailSample, workflow: detailSample.workflow }} compact />



            <div className="grid grid-cols-2 gap-3 text-sm">

              <div><span className="text-gray-500">{t('customers.fullName')}:</span> {detailSample.customer_name}</div>

              <div><span className="text-gray-500">{t('animals.animalId')}:</span> {detailSample.animal_code}{detailSample.animal_name ? ` · ${detailSample.animal_name}` : ''}</div>

              {!!user?.features?.vetSupervisedSamples && (
                <div className="col-span-2 space-y-2 rounded-lg border border-primary-200 dark:border-primary-800 p-3">
                  <div className="text-sm font-medium">{t('customers.supervisingVeterinarian')}</div>
                  <p className="text-xs text-primary-500">{t('customers.supervisingVeterinarianHint')}</p>
                  {detailSample.supervising_veterinarian_name && (
                    <p className="text-sm">
                      {detailSample.supervising_veterinarian_name}
                      {detailSample.supervising_veterinarian_mobile
                        ? ` — ${detailSample.supervising_veterinarian_mobile}`
                        : ''}
                    </p>
                  )}
                  {hasPermission('samples.update') && (
                    <CustomerSearch
                      value={detailSample.supervising_veterinarian_id || ''}
                      kind="veterinarian"
                      onChange={(id) => saveSampleSupervisor(id)}
                      placeholder={t('customers.supervisingVeterinarian')}
                    />
                  )}
                </div>
              )}

              {hasPermission('samples.update') && detailAnimals.length > 0 && (
                <div className="col-span-2 flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[12rem]">
                    <label className="block text-xs text-gray-500 mb-1">{t('samples.reassignAnimal')}</label>
                    <select
                      value={reassignAnimalId}
                      onChange={(e) => setReassignAnimalId(e.target.value)}
                      className="input-field text-sm"
                    >
                      {detailAnimals.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.animal_code}{a.name_tag ? ` · ${a.name_tag}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={reassignSampleAnimal}
                    disabled={reassigning || reassignAnimalId === detailSample.animal_id}
                    className="btn-secondary text-sm py-2"
                  >
                    {reassigning ? t('common.loading') : t('samples.saveAnimalLink')}
                  </button>
                </div>
              )}

              <div><span className="text-gray-500">{t('samples.barcode')}:</span> {detailSample.barcode}</div>

              <div><span className="text-gray-500">{t('common.status')}:</span> <StatusBadge status={detailSample.status} label={t(`samples.statuses.${detailSample.status}`)} /></div>

              {detailSample.invoice_number && (

                <div className="col-span-2"><span className="text-gray-500">{t('workflow.steps.invoice')}:</span> {detailSample.invoice_number} ({detailSample.invoice_status})</div>

              )}

            </div>



            {duplicates.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-800">
                <strong>⚠ {t('samples.testActions.duplicateWarning')}</strong>
                <p className="text-xs mt-1">{t('samples.testActions.duplicateHint')}</p>
                <ul className="mt-1 list-disc list-inside text-xs">
                  {duplicates.map((d) => (
                    <li key={d.test_id}>{d.test_name} ({d.count}x)</li>
                  ))}
                </ul>
              </div>
            )}

            <div>

              <div className="flex items-center justify-between gap-2 mb-2">
                <h4 className="font-medium">{t('samples.selectTests')}</h4>
                {canAddTest && (
                  <button type="button" onClick={openAddTestModal} className="btn-secondary text-xs py-1 px-2">
                    {t('samples.testActions.add')}
                  </button>
                )}
              </div>

              {detailSample.tests?.map((test) => (

                <div key={test.id} className={`flex justify-between items-center gap-2 text-sm py-1.5 border-b ${test.status === 'cancelled' ? 'opacity-50 line-through' : ''}`}>

                  <span className="flex items-center gap-1.5">
                    {testDisplayName(test, i18n.language)}
                    {test.status === 'cancelled' && (
                      <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded no-underline inline-block">{t('samples.statuses.cancelled')}</span>
                    )}
                  </span>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="no-underline">{fmtCatalog(test.price)} — <StatusBadge status={test.status} label={t(`samples.statuses.${test.status}`)} /></span>
                    {test.is_validated && hasPermission('results.unvalidate') && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(t('resultValidation.unvalidateConfirm'))) return;
                          try {
                            await resultsAPI.unvalidate(test.id);
                            toast.success(t('resultValidation.unvalidated'));
                            refreshDetail();
                          } catch (err) {
                            toast.error(err.response?.data?.error?.message || 'خطأ');
                          }
                        }}
                        className="text-xs text-amber-700 hover:underline no-underline"
                      >
                        {t('resultValidation.unvalidate')}
                      </button>
                    )}
                    {test.is_validated && hasPermission('results.edit') && (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailSample(null);
                          navigate(`/vet-review?sample=${detailSample.id}`);
                        }}
                        className="text-xs text-primary-600 hover:underline no-underline"
                      >
                        {t('resultValidation.editResults')}
                      </button>
                    )}

                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setTestMenuId(testMenuId === test.id ? null : test.id)}
                        className="text-gray-400 hover:text-gray-700 px-1 no-underline"
                        title={t('common.actions')}
                      >⋮</button>
                      {testMenuId === test.id && (
                        <div className="absolute right-0 top-6 z-50 bg-white dark:bg-gray-800 border rounded-lg shadow-lg py-1 min-w-[160px] text-xs no-underline" style={{ textDecoration: 'none' }}>
                          {test.status === 'pending' && !test.has_results && canRemoveTest && (
                            <button onClick={() => { setTestMenuId(null); handleRemoveTest(test); }}
                              className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-red-600 no-underline" style={{ textDecoration: 'none' }}>
                              {t('samples.testActions.remove')}
                            </button>
                          )}
                          {test.status !== 'cancelled' && (test.has_results || test.status !== 'pending') && canCancelTest && (
                            <button onClick={() => { setTestMenuId(null); handleCancelTest(test); }}
                              className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-amber-600 no-underline" style={{ textDecoration: 'none' }}>
                              {t('samples.testActions.cancel')}
                            </button>
                          )}
                          {test.status !== 'cancelled' && !test.has_results && test.status === 'pending' && canCancelTest && (
                            <button onClick={() => { setTestMenuId(null); handleCancelTest(test); }}
                              className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-amber-600 no-underline" style={{ textDecoration: 'none' }}>
                              {t('samples.testActions.cancel')}
                            </button>
                          )}
                          {test.status === 'cancelled' && canReactivateTest && (
                            <button onClick={() => { setTestMenuId(null); handleReactivateTest(test); }}
                              className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-green-600 no-underline" style={{ textDecoration: 'none' }}>
                              {t('samples.testActions.reactivate')}
                            </button>
                          )}
                          <button onClick={() => { setTestMenuId(null); handleViewHistory(test); }}
                            className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 no-underline" style={{ textDecoration: 'none' }}>
                            {t('samples.testActions.history')}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                </div>

              ))}

            </div>

            <AiAnalysisPanel
              sampleId={detailSample.id}
              reportId={detailSample.latest_report_id || null}
            />

            <div className="flex gap-2 flex-wrap">

              {!detailSample.workflow?.has_invoice && (

                <button onClick={createInvoiceFromSample} className="btn-primary text-sm">{t('workflow.issueInvoice')}</button>

              )}

              <button onClick={() => openPrintLabel(detailSample)} className="btn-secondary text-sm">{t('samples.printLabel')}</button>

              {detailSample.status === 'pending' && (

                <button onClick={() => updateStatus(detailSample.id, 'received')} className="btn-secondary text-sm">{t('workflow.markDelivered')}</button>

              )}

              {['received', 'running'].includes(detailSample.status) && !detailSample.workflow?.all_validated && (() => {
                const entry = getResultsEntryTargets(detailSample.id, detailSample.tests);
                return (
                  <>
                    {entry.workbench && (
                      <button onClick={() => { setDetailSample(null); navigate(entry.workbench); }} className="btn-secondary text-sm">{t('workflow.goEnterResults')}</button>
                    )}
                    {entry.parasitology && (
                      <button onClick={() => { setDetailSample(null); navigate(entry.parasitology); }} className="btn-secondary text-sm">{t('nav.parasitology')}</button>
                    )}
                  </>
                );
              })()}

              {detailSample.workflow?.has_results && !detailSample.workflow?.all_validated && canReviewResults && (

                <button onClick={() => { setDetailSample(null); navigate(`/vet-review?sample=${detailSample.id}`); }} className="btn-secondary text-sm">{t('workflow.goApprove')}</button>

              )}

              {detailSample.workflow?.all_validated && (hasPermission('results.edit') || hasPermission('results.unvalidate')) && (

                <button onClick={() => { setDetailSample(null); navigate(`/vet-review?sample=${detailSample.id}`); }} className="btn-secondary text-sm">{t('resultValidation.editResults')}</button>

              )}

              {detailSample.workflow?.all_validated && !detailSample.workflow?.has_report && canGenerateReport && (

                <button onClick={generateReportOnly} className="btn-primary text-sm">{t('workflow.goExtract')}</button>

              )}

              {!!user?.features?.preliminaryReports && canGenerateReport && (() => {
                const allValidated = !!detailSample.workflow?.all_validated;
                const hasReport = !!detailSample.workflow?.has_report;
                const hasValidated = Number(detailSample.validated_results_count) > 0;
                const latestIsPrelim = hasReport && detailSample.latest_report_is_final === false;
                const showPrelimExtract = (hasValidated && !allValidated) || (allValidated && latestIsPrelim);
                if (!showPrelimExtract) return null;
                return (
                  <button onClick={generateReportOnly} className="btn-primary text-sm">
                    {allValidated ? t('workflow.goExtract') : t('workflow.goExtractPrelim')}
                  </button>
                );
              })()}

            </div>

          </div>

        )}

      </Modal>



      <Modal isOpen={!!historyModal} onClose={() => setHistoryModal(null)} title={`${t('samples.testActions.history')} — ${historyModal?.test?.test_name || ''}`}>
        {historyModal && (
          historyModal.entries.length > 0 ? (
            <div className="space-y-2 max-h-80 overflow-y-auto text-sm">
              {historyModal.entries.map((e) => (
                <div key={e.id} className="border rounded p-2">
                  <div className="flex justify-between text-xs text-gray-500">
                    <span>{e.user_name || 'System'}</span>
                    <span>{new Date(e.created_at).toLocaleString('ar-SA')}</span>
                  </div>
                  <div className="font-medium mt-1">{e.action}</div>
                  {e.old_values?.reason && <div className="text-xs text-gray-600 mt-0.5">{e.old_values.reason}</div>}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-gray-500">{t('samples.testActions.noHistory')}</p>
          )
        )}
      </Modal>

      <Modal isOpen={addTestModal} onClose={() => !addingTests && setAddTestModal(false)} title={t('samples.testActions.addTitle')}>
        <div className="space-y-3">
          <p className="text-sm text-gray-600">{t('samples.testActions.addHint')}</p>
          <div className="max-h-72 overflow-y-auto border rounded-lg divide-y">
            {addableTests.length === 0 ? (
              <p className="p-3 text-sm text-gray-500">{t('samples.testActions.selectTestsToAdd')}</p>
            ) : (
              addableTests.map((test) => {
                const checked = addTestIds.includes(test.id);
                const title = testDisplayName(test, i18n.language) || test.code;
                const otherName = i18n.language === 'ar' ? test.name : test.name_ar;
                const category = i18n.language === 'ar'
                  ? (test.category_name_ar || test.category_name)
                  : (test.category_name || test.category_name_ar);
                const meta = [test.code, otherName && otherName !== title ? otherName : null, category]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <label key={test.id} className="flex items-start gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800">
                    <input
                      type="checkbox"
                      checked={checked}
                      className="mt-1"
                      onChange={() => {
                        setAddTestIds((prev) =>
                          checked ? prev.filter((id) => id !== test.id) : [...prev, test.id]
                        );
                      }}
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block font-medium">{title}</span>
                      {meta ? <span className="block text-xs text-gray-500">{meta}</span> : null}
                    </span>
                    <span className="text-gray-500 shrink-0">{fmtCatalog(test.price)}</span>
                  </label>
                );
              })
            )}
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" disabled={addingTests} onClick={() => setAddTestModal(false)} className="btn-secondary">
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={addingTests || !addTestIds.length}
              onClick={handleAddTests}
              className="btn-primary"
            >
              {addingTests ? t('common.loading') : t('samples.testActions.add')}
            </button>
          </div>
        </div>
      </Modal>

      {printSample && (

        <Modal isOpen={!!printSample} onClose={() => setPrintSample(null)} title={t('samples.printLabel')}>

          {totalLabelCountForSample(printSample) > 1 && (
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
              {t('samples.labelCopiesHint', { count: totalLabelCountForSample(printSample) })}
            </p>
          )}
          <div className="label-print-area space-y-3 max-h-96 overflow-y-auto">
            {expandSampleLabelJobs(printSample).map((job, idx) => (
              <BarcodeLabelErrorBoundary key={`${job.panelKey}-${idx}`}>
                <BarcodeLabel
                  sample={job}
                />
              </BarcodeLabelErrorBoundary>
            ))}
          </div>

          <button type="button" onClick={() => handlePrintLabel(printSample)} className="btn-primary w-full mt-4 no-print">{t('common.print')}</button>

        </Modal>

      )}

    </div>

  );

}


