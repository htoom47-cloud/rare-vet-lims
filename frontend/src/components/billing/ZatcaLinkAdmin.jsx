import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { billingAPI } from '../../services/api';
import { describeZatcaLink } from '../../../../backend/src/utils/zatca-status-view';

const empty = () => ({
  environment: 'sandbox',
  vat_number: '',
  organization: '',
  organization_unit: '',
  common_name: 'RareVet-LIMS',
  address: '',
  street: '',
  building_number: '',
  city_subdivision: '',
  city: '',
  postal_code: '',
  country_subentity: 'Riyadh',
  invoice_types: '1100',
  status: 'not_linked',
  linked_at: null,
  has_certificate: false,
  last_error: null,
  last_live_submit: null,
  address_ready: false,
  send_live_invoices: false,
  compliance_status: 'not_run',
  compliance_ran_at: null,
  compliance_results: [],
  has_production_certificate: false,
  production_needs_refresh: false,
  production_status: 'not_issued',
  production_linked_at: null,
});

export default function ZatcaLinkAdmin({ canEdit }) {
  const { t } = useTranslation();
  const [form, setForm] = useState(empty);
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [requestingProduction, setRequestingProduction] = useState(false);

  const load = () => billingAPI.zatcaStatus()
    .then(({ data }) => setForm({ ...empty(), ...(data.data || {}) }))
    .catch(() => toast.error(t('zatca.loadFailed')));

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, [t]);

  const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    if (!canEdit) return;
    setSaving(true);
    try {
      const { data } = await billingAPI.updateZatca({
        environment: form.environment,
        vat_number: form.vat_number,
        organization: form.organization,
        organization_unit: form.organization_unit,
        common_name: form.common_name,
        address: form.address,
        street: form.street,
        building_number: form.building_number,
        city_subdivision: form.city_subdivision,
        city: form.city,
        postal_code: form.postal_code,
        country_subentity: form.country_subentity,
        invoice_types: form.invoice_types,
      });
      setForm({ ...empty(), ...(data.data || {}) });
      toast.success(t('zatca.saved'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('zatca.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const onboard = async () => {
    if (!canEdit) return;
    setLinking(true);
    try {
      await save();
      const { data } = await billingAPI.onboardZatca({ otp });
      setForm({ ...empty(), ...(data.data || {}) });
      setOtp('');
      toast.success(t('zatca.linked'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('zatca.linkFailed'));
      load();
    } finally {
      setLinking(false);
    }
  };

  const runCompliance = async () => {
    if (!canEdit) return;
    setTesting(true);
    try {
      const { data } = await billingAPI.zatcaComplianceTests();
      setForm({ ...empty(), ...(data.data || {}) });
      toast.success(t('zatca.complianceDone'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('zatca.complianceFailed'));
      load();
    } finally {
      setTesting(false);
    }
  };

  const requestProduction = async () => {
    if (!canEdit) return;
    setRequestingProduction(true);
    try {
      const { data } = await billingAPI.zatcaProductionCsid();
      setForm({ ...empty(), ...(data.data || {}) });
      toast.success(t('zatca.productionIssued'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('zatca.productionFailed'));
      load();
    } finally {
      setRequestingProduction(false);
    }
  };

  if (loading) {
    return <p className="text-center py-10 text-gray-500">{t('common.loading')}</p>;
  }

  const link = describeZatcaLink(form);
  const envLabel = t(`zatca.envName.${link.environment}`, { defaultValue: link.environment });
  const certificateLabel = t(`zatca.certificate.${link.complianceCertificate}`);
  const sendCertificateLabel = t(`zatca.certificate.${link.sendCertificate}`);
  const { lastSubmit } = link;

  return (
    <div className="card p-5 space-y-4">
      <div>
        <h2 className="font-semibold">{t('zatca.title')}</h2>
        <p className="text-sm text-gray-500 mt-1">{t('zatca.subtitle')}</p>
      </div>

      <div className="rounded-lg border p-3 text-sm bg-gray-50 dark:bg-gray-800">
        <p><strong>{t('zatca.environment')}:</strong> {envLabel}</p>
        <p className="text-gray-500 mt-1">
          {link.autoSend === 'on' ? t('zatca.liveOn') : t('zatca.liveOff')}
        </p>
        <p className="mt-2">
          <strong>{t('zatca.complianceCertificate')}:</strong> {certificateLabel}
        </p>
        {form.linked_at && <p className="text-gray-500 mt-1">{t('zatca.linkedAt')}: {new Date(form.linked_at).toLocaleString()}</p>}
        {form.last_error && <p className="text-red-700 mt-2">{form.last_error}</p>}
        <p className="mt-2">
          <strong>{t('zatca.complianceStatus')}:</strong>{' '}
          {t(`zatca.compliance.${form.compliance_status || 'not_run'}`, { defaultValue: form.compliance_status })}
        </p>
        {form.compliance_ran_at && (
          <p className="text-gray-500 mt-1">
            {t('zatca.complianceAt')}: {new Date(form.compliance_ran_at).toLocaleString()}
          </p>
        )}
        <p className="mt-2">
          <strong>{t(`zatca.sendCertificate.${link.environment}`)}:</strong> {sendCertificateLabel}
        </p>
        {form.production_linked_at && (
          <p className="text-gray-500 mt-1">
            {t('zatca.productionAt')}: {new Date(form.production_linked_at).toLocaleString()}
          </p>
        )}
        <p className="mt-2">
          <strong>{t('zatca.nationalAddress')}:</strong>{' '}
          {form.address_ready ? t('zatca.addressReady') : t('zatca.addressIncomplete')}
        </p>
        {lastSubmit.kind === 'succeeded' && (
          <p className="text-gray-700 mt-2">
            <strong>{t('zatca.lastSubmitSuccess')}:</strong> {lastSubmit.invoiceNumber}
            {' · '}
            {new Date(lastSubmit.at).toLocaleString()}
          </p>
        )}
        {lastSubmit.kind === 'attempt' && (
          <p className="text-amber-800 mt-2">
            <strong>{t('zatca.lastSubmitAttempt')}:</strong> {lastSubmit.invoiceNumber}
            {lastSubmit.status ? ` — ${t(`zatca.submitOutcome.${lastSubmit.status}`, { defaultValue: lastSubmit.status })}` : ''}
            {lastSubmit.reason ? ` (${lastSubmit.reason})` : ''}
            {' · '}
            {new Date(lastSubmit.at).toLocaleString()}
          </p>
        )}
        {lastSubmit.kind === 'none' && (
          <p className="text-gray-500 mt-2">{t('zatca.lastSubmitNone')}</p>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.environment')}</span>
          <select className="input-field" value={form.environment} disabled={!canEdit} onChange={(e) => setField('environment', e.target.value)}>
            <option value="sandbox">{t('zatca.envSandbox')}</option>
            <option value="simulation">{t('zatca.envSimulation')}</option>
            <option value="core">{t('zatca.envCore')}</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('invoiceSettings.vatNumber')}</span>
          <input className="input-field" value={form.vat_number} disabled={!canEdit} onChange={(e) => setField('vat_number', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.organization')}</span>
          <input className="input-field" value={form.organization} disabled={!canEdit} onChange={(e) => setField('organization', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.organizationUnit')}</span>
          <input className="input-field" value={form.organization_unit} disabled={!canEdit} onChange={(e) => setField('organization_unit', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.commonName')}</span>
          <input className="input-field" value={form.common_name} disabled={!canEdit} onChange={(e) => setField('common_name', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('invoiceSettings.address')}</span>
          <input className="input-field" value={form.address} disabled={!canEdit} onChange={(e) => setField('address', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.street')}</span>
          <input className="input-field" value={form.street} disabled={!canEdit} onChange={(e) => setField('street', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.buildingNumber')}</span>
          <input className="input-field" inputMode="numeric" maxLength={4} value={form.building_number} disabled={!canEdit} onChange={(e) => setField('building_number', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.district')}</span>
          <input className="input-field" value={form.city_subdivision} disabled={!canEdit} onChange={(e) => setField('city_subdivision', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.city')}</span>
          <input className="input-field" value={form.city} disabled={!canEdit} onChange={(e) => setField('city', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.postalCode')}</span>
          <input className="input-field" inputMode="numeric" maxLength={5} value={form.postal_code} disabled={!canEdit} onChange={(e) => setField('postal_code', e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="block mb-1">{t('zatca.countrySubentity')}</span>
          <input className="input-field" value={form.country_subentity} disabled={!canEdit} onChange={(e) => setField('country_subentity', e.target.value)} />
        </label>
      </div>
      <p className="text-xs text-gray-500">{t('zatca.nationalAddressHint')}</p>

      {canEdit && (
        <div className="flex flex-col sm:flex-row gap-3 items-end">
          <label className="text-sm flex-1">
            <span className="block mb-1">{t('zatca.otp')}</span>
            <input className="input-field" inputMode="numeric" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="••••••" />
            <span className="block text-xs text-gray-500 mt-1">{t('zatca.otpHint')}</span>
          </label>
          <button type="button" className="btn-secondary" onClick={save} disabled={saving}>
            {saving ? t('common.loading') : t('invoiceSettings.save')}
          </button>
          <button type="button" className="btn-primary" onClick={onboard} disabled={linking || otp.replace(/\D/g, '').length !== 6}>
            {linking ? t('common.loading') : t('zatca.connectNamed', { env: envLabel })}
          </button>
        </div>
      )}

      {canEdit && form.has_certificate && (
        <div className="border-t pt-4 space-y-3">
          <p className="text-sm text-gray-500">{t('zatca.complianceHint')}</p>
          <button
            type="button"
            className="btn-primary"
            onClick={runCompliance}
            disabled={testing || form.status !== 'sandbox_linked'}
          >
            {testing ? t('common.loading') : t('zatca.runComplianceNamed', { env: envLabel })}
          </button>
          {Array.isArray(form.compliance_results) && form.compliance_results.length > 0 && (
            <ul className="text-sm space-y-1">
              {form.compliance_results.map((row) => (
                <li key={row.key || row.label}>
                  <strong>{row.label}:</strong> {row.status}
                  {row.message && row.message !== row.status ? ` — ${row.message}` : ''}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-gray-500 pt-2">{t('zatca.productionHint')}</p>
          <button
            type="button"
            className="btn-primary"
            onClick={requestProduction}
            disabled={requestingProduction || form.compliance_status !== 'passed' || (form.has_production_certificate && !form.production_needs_refresh)}
          >
            {requestingProduction ? t('common.loading') : t('zatca.requestCertificateNamed', { env: envLabel })}
          </button>
        </div>
      )}
    </div>
  );
}
