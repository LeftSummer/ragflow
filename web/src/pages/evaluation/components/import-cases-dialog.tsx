import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spin } from '@/components/ui/spin';
import { useImportEvaluationCases } from '@/hooks/use-evaluation-request';
import { AlertCircle, Download, FileText, Upload } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ChangeEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  buildEvaluationCsvTemplate,
  parseEvaluationCsv,
  type EvaluationCsvIssue,
  type EvaluationImportRow,
} from '../utils';

type Props = {
  visible: boolean;
  hideModal: () => void;
  datasetId: string;
};

export function ImportCasesDialog({ visible, hideModal, datasetId }: Props) {
  const { t } = useTranslation();
  const inputId = useId();
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<EvaluationImportRow[]>([]);
  const [issues, setIssues] = useState<EvaluationCsvIssue[]>([]);
  const [isParsing, setIsParsing] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const { mutate: importCases, isPending } =
    useImportEvaluationCases(datasetId);
  const canImport = rows.length > 0 && issues.length === 0 && !isPending;

  useEffect(() => {
    if (!visible) {
      setFileName('');
      setRows([]);
      setIssues([]);
      setReadFailed(false);
      setIsParsing(false);
    }
  }, [visible]);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !isPending) hideModal();
    },
    [hideModal, isPending],
  );

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setFileName(file.name);
    setReadFailed(false);
    setIsParsing(true);
    try {
      const parsed = parseEvaluationCsv(await file.text());
      setRows(parsed.rows);
      setIssues(parsed.issues);
    } catch {
      setRows([]);
      setIssues([]);
      setReadFailed(true);
    } finally {
      setIsParsing(false);
    }
  };

  const handleDownloadTemplate = () => {
    const blob = new Blob([buildEvaluationCsvTemplate()], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'evaluation-cases-template.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    if (!canImport) return;
    importCases(rows, { onSuccess: hideModal });
  };

  return (
    <Dialog open={visible} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('evaluation.importCsv')}</DialogTitle>
          <DialogDescription>
            {t('evaluation.importCsvDescription')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border-button bg-bg-card p-4">
            <Button asChild variant="outline" disabled={isParsing || isPending}>
              <label htmlFor={inputId} className="cursor-pointer">
                {isParsing ? (
                  <Spin size="small" />
                ) : (
                  <Upload className="size-4" />
                )}
                {t('evaluation.chooseCsv')}
              </label>
            </Button>
            <input
              id={inputId}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={handleFileChange}
              disabled={isParsing || isPending}
            />
            <div className="min-w-0 flex-1">
              {fileName ? (
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <FileText className="size-4 shrink-0 text-text-secondary" />
                  <span className="truncate" title={fileName}>
                    {fileName}
                  </span>
                </div>
              ) : (
                <span className="text-sm text-text-secondary">
                  {t('evaluation.noCsvSelected')}
                </span>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDownloadTemplate}
              disabled={isPending}
            >
              <Download className="size-4" />
              {t('evaluation.downloadTemplate')}
            </Button>
          </div>

          {readFailed && (
            <div
              className="flex items-start gap-2 rounded-lg border border-state-error/20 bg-state-error/5 p-3 text-sm text-state-error"
              role="alert"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              {t('evaluation.csvReadFailed')}
            </div>
          )}

          {fileName && !isParsing && !readFailed && (
            <div className="rounded-lg border border-border-button p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-text-primary">
                  {t('evaluation.importPreview', { count: rows.length })}
                </p>
                {issues.length > 0 && (
                  <span className="text-sm text-state-error">
                    {t('evaluation.csvIssueCount', { count: issues.length })}
                  </span>
                )}
              </div>
              {rows.length > 0 && (
                <ul className="mt-3 space-y-2">
                  {rows.slice(0, 3).map((row, index) => (
                    <li
                      key={`${row.question}-${index}`}
                      className="line-clamp-2 break-words rounded bg-bg-card px-3 py-2 text-sm text-text-secondary"
                    >
                      {row.question}
                    </li>
                  ))}
                  {rows.length > 3 && (
                    <li className="text-xs text-text-secondary">
                      {t('evaluation.moreRows', { count: rows.length - 3 })}
                    </li>
                  )}
                </ul>
              )}
              {issues.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs text-state-error">
                  {issues.slice(0, 3).map((issue, index) => (
                    <li key={`${issue.code}-${issue.row}-${index}`}>
                      {t(`evaluation.csvIssues.${issue.code}`, {
                        row: issue.row ?? '',
                      })}
                    </li>
                  ))}
                  {issues.length > 3 && (
                    <li>
                      {t('evaluation.moreIssues', {
                        count: issues.length - 3,
                      })}
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={hideModal} disabled={isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={handleImport}
            loading={isPending}
            disabled={!canImport}
          >
            {isPending
              ? t('evaluation.importing')
              : t('evaluation.importCount', { count: rows.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
