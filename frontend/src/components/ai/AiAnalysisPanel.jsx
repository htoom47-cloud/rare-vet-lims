import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Sparkles, Copy, Loader2 } from 'lucide-react';
import { rarevetAiAPI, reportsAPI } from '../../services/api';
import { useAuth } from '../../context/AuthContext';

const SECTIONS = [
  ['clinical_summary', 'clinicalSummary'],
  ['abnormal_findings', 'abnormalFindings'],
  ['laboratory_interpretation', 'laboratoryInterpretation'],
  ['differential_diagnosis', 'differentialDiagnosis'],
  ['recommended_additional_tests', 'recommendedTests'],
  ['previous_results_comparison', 'previousComparison'],
  ['limitations', 'limitations'],
  ['scientific_references', 'scientificReferences'],
];

export default function AiAnalysisPanel({ sampleId, reportId = null, onCommentCopied }) {
  const { t, i18n } = useTranslation();
  const { hasPermission, user } = useAuth();
  const enabled = !!user?.features?.rarevetAiPro && hasPermission('ai.pro.use');
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState(null);

  if (!enabled || !sampleId) return null;

  const run = async () => {
    setLoading(true);
    try {
      const { data } = await rarevetAiAPI.analyzeSample(sampleId, {
        language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
      });
      setAnalysis(data.data);
      toast.success(t('rarevetAi.analysisReady'));
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.analysisFailed'));
    } finally {
      setLoading(false);
    }
  };

  const copyComment = async () => {
    const comment = analysis?.suggested_report_comment || '';
    if (!comment) {
      toast.error(t('rarevetAi.noComment'));
      return;
    }
    try {
      await navigator.clipboard?.writeText(comment);
    } catch { /* ignore */ }
    if (reportId && window.confirm(t('rarevetAi.confirmPasteComment'))) {
      try {
        await reportsAPI.updateNotes(reportId, { ai_interpretation: comment });
        toast.success(t('rarevetAi.commentSaved'));
        onCommentCopied?.(comment);
      } catch (err) {
        toast.error(err.response?.data?.error?.message || t('common.error'));
      }
    } else {
      toast.success(t('rarevetAi.commentCopied'));
      onCommentCopied?.(comment);
    }
  };

  return (
    <div className="rounded-xl border border-primary-200 dark:border-primary-800 p-4 space-y-3 bg-primary-50/40 dark:bg-primary-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-primary-800 dark:text-primary-200 flex items-center gap-2">
          <Sparkles size={16} /> {t('rarevetAi.analyzeButton')}
        </h4>
        <button type="button" className="btn-primary text-sm" onClick={run} disabled={loading}>
          {loading ? <Loader2 className="animate-spin inline" size={16} /> : null}
          {' '}{loading ? t('rarevetAi.analyzing') : t('rarevetAi.runAnalysis')}
        </button>
      </div>
      {analysis && (
        <div className="space-y-3 text-sm">
          {SECTIONS.map(([key, labelKey]) => (
            <div key={key} className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
              <p className="font-medium mb-1">{t(`rarevetAi.sections.${labelKey}`)}</p>
              <p className="whitespace-pre-wrap text-gray-700 dark:text-gray-300">{analysis[key] || '—'}</p>
            </div>
          ))}
          <div className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
            <p className="font-medium mb-1">{t('rarevetAi.suggestedComment')}</p>
            <p className="whitespace-pre-wrap mb-2">{analysis.suggested_report_comment || '—'}</p>
            <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1" onClick={copyComment}>
              <Copy size={14} /> {t('rarevetAi.copyComment')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
