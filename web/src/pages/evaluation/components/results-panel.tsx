import { TruncatedText } from '@/components/truncated-text';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SearchInput } from '@/components/ui/input';
import { RAGFlowPagination } from '@/components/ui/ragflow-pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  useCancelEvaluationRun,
  useDeleteEvaluationRun,
  useFetchEvaluationCases,
  useFetchEvaluationRecommendations,
  useFetchEvaluationRunResults,
  useJudgeEvaluationRun,
} from '@/hooks/use-evaluation-request';
import type {
  IEvaluationCase,
  IEvaluationRecommendation,
  IEvaluationResult,
  IEvaluationRun,
} from '@/interfaces/database/evaluation';
import {
  AlertTriangle,
  ChevronRight,
  Eye,
  RefreshCw,
  Scale,
  Square,
  Trash2,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatMetricValue,
  JudgeMetricKeys,
  metricLabelKey,
  recommendationDescriptionKey,
  recommendationIssueKey,
  recommendationSuggestionKey,
  RetrievalMetricKeys,
} from '../utils';
import {
  EvaluationEmpty,
  EvaluationError,
  EvaluationLoading,
} from './feedback';
import { RunStatusBadge } from './run-status-badge';

type Props = {
  datasetId: string;
  run: IEvaluationRun;
  caseCount: number;
};

const summarizeResults = (results: IEvaluationResult[]) => {
  const summary: Record<string, number> = { total_cases: results.length };
  if (!results.length) return summary;
  const totals = new Map<string, { sum: number; count: number }>();
  let executionTime = 0;
  results.forEach((result) => {
    executionTime += result.execution_time;
    Object.entries(result.metrics).forEach(([key, value]) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return;
      const current = totals.get(key) ?? { sum: 0, count: 0 };
      totals.set(key, { sum: current.sum + value, count: current.count + 1 });
    });
  });
  totals.forEach(({ sum, count }, key) => {
    summary[`avg_${key}`] = sum / count;
  });
  summary.avg_execution_time = executionTime / results.length;
  return summary;
};

const EmptyResults: IEvaluationResult[] = [];
const EmptyCases: IEvaluationCase[] = [];

export function ResultsPanel({ datasetId, run, caseCount }: Props) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [pagination, setPagination] = useState({ current: 1, pageSize: 10 });
  const [selectedResultId, setSelectedResultId] = useState<string>();
  const [confirmingDeleteRun, setConfirmingDeleteRun] = useState(false);
  const resultsQuery = useFetchEvaluationRunResults(run.id, run.status);
  const casesQuery = useFetchEvaluationCases(datasetId);
  const recommendationsQuery = useFetchEvaluationRecommendations(
    run.id,
    run.status,
  );
  const { mutate: cancelRun, isPending: cancellingRun } =
    useCancelEvaluationRun(datasetId);
  const { mutate: judgeRun, isPending: judgingRun } = useJudgeEvaluationRun(
    datasetId,
    run.id,
  );
  const { mutate: deleteRun, isPending: deletingRun } =
    useDeleteEvaluationRun(datasetId);
  const { refetch: refetchCases } = casesQuery;
  const { refetch: refetchResults } = resultsQuery;
  const { refetch: refetchRecommendations } = recommendationsQuery;
  const results = resultsQuery.data?.results ?? EmptyResults;
  const cases = casesQuery.data?.cases ?? EmptyCases;
  const caseMap = useMemo(
    () => new Map(cases.map((item) => [item.id, item])),
    [cases],
  );
  const summary =
    run.status === 'COMPLETED' && run.metrics_summary
      ? run.metrics_summary
      : summarizeResults(results);
  const recommendations = recommendationsQuery.data?.recommendations ?? [];

  const filteredResults = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return results;
    return results.filter((result) => {
      const testCase = caseMap.get(result.case_id);
      return [result.question ?? testCase?.question, result.generated_answer]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(keyword));
    });
  }, [caseMap, results, search]);

  const currentPage = Math.min(
    pagination.current,
    Math.max(1, Math.ceil(filteredResults.length / pagination.pageSize)),
  );
  const paginatedResults = useMemo(
    () =>
      filteredResults.slice(
        (currentPage - 1) * pagination.pageSize,
        currentPage * pagination.pageSize,
      ),
    [currentPage, filteredResults, pagination.pageSize],
  );

  const selectedResult = results.find(
    (result) => result.id === selectedResultId,
  );
  const selectedCase = selectedResult
    ? caseMap.get(selectedResult.case_id)
    : undefined;
  const total = run.total_cases || caseCount || cases.length;
  const completedCount = run.completed_cases ?? results.length;
  const progress = total ? Math.min(100, (completedCount / total) * 100) : 0;
  const hasMissingResults =
    run.status === 'COMPLETED' && results.length < total;
  const isActiveRun = run.status === 'PENDING' || run.status === 'RUNNING';

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(event.target.value);
      setPagination((current) => ({ ...current, current: 1 }));
    },
    [],
  );
  const handleDetailOpenChange = useCallback((open: boolean) => {
    if (!open) setSelectedResultId(undefined);
  }, []);
  const handleClearSearch = useCallback(() => {
    setSearch('');
    setPagination((current) => ({ ...current, current: 1 }));
  }, []);
  const handlePaginationChange = useCallback(
    (current: number, pageSize: number) => setPagination({ current, pageSize }),
    [],
  );
  const handleViewResult = useCallback(
    (resultId: string) => setSelectedResultId(resultId),
    [],
  );
  const handleRetryCases = useCallback(() => {
    void refetchCases();
  }, [refetchCases]);
  const handleRetryResults = useCallback(() => {
    void refetchResults();
  }, [refetchResults]);
  const handleRetryRecommendations = useCallback(() => {
    void refetchRecommendations();
  }, [refetchRecommendations]);
  const handleCancelRun = useCallback(() => {
    cancelRun(run.id);
  }, [cancelRun, run.id]);
  const handleJudgeRun = useCallback(() => {
    judgeRun({});
  }, [judgeRun]);
  const handleOpenDeleteRun = useCallback(() => {
    setConfirmingDeleteRun(true);
  }, []);
  const handleDeleteRunOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !deletingRun) setConfirmingDeleteRun(false);
    },
    [deletingRun],
  );
  const handleConfirmDeleteRun = useCallback(() => {
    deleteRun(run.id, {
      onSuccess: () => setConfirmingDeleteRun(false),
    });
  }, [deleteRun, run.id]);

  return (
    <>
      <section
        className="min-w-0 space-y-4"
        aria-labelledby="evaluation-results-title"
      >
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="evaluation-results-title"
                className="truncate text-lg font-semibold"
                title={run.name}
              >
                {run.name}
              </h2>
              <RunStatusBadge status={run.status} />
            </div>
            <p
              className="mt-1 text-sm text-text-secondary"
              role="status"
              aria-live="polite"
            >
              {t('evaluation.resultProgress', {
                completed: results.length,
                total,
              })}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {resultsQuery.isFetching && (
              <span className="flex items-center gap-2 text-xs text-text-secondary">
                <RefreshCw className="size-3 animate-spin" />
                {t('evaluation.refreshingResults')}
              </span>
            )}
            {isActiveRun && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleCancelRun}
                disabled={cancellingRun}
              >
                <Square className="size-3.5" />
                {t('evaluation.cancelRun')}
              </Button>
            )}
            {run.status === 'COMPLETED' && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleJudgeRun}
                disabled={judgingRun}
              >
                {judgingRun ? (
                  <RefreshCw className="size-3.5 animate-spin" />
                ) : (
                  <Scale className="size-3.5" />
                )}
                {judgingRun
                  ? t('evaluation.judging')
                  : t('evaluation.runJudge')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleOpenDeleteRun}
              disabled={deletingRun}
            >
              <Trash2 className="size-4" />
              {t('evaluation.deleteRun')}
            </Button>
          </div>
        </div>

        <div
          className="h-1.5 overflow-hidden rounded-full bg-border"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>

        {run.status === 'FAILED' && (
          <div
            className="flex gap-3 rounded-lg border border-state-error/20 bg-state-error/5 p-4"
            role="alert"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-state-error" />
            <div className="min-w-0 text-sm">
              <p className="font-medium text-state-error">
                {t('evaluation.runFailed')}
              </p>
              <p className="mt-1 break-words text-text-secondary">
                {run.error_message || t('evaluation.runFailedDescription')}
              </p>
            </div>
          </div>
        )}
        {hasMissingResults && (
          <p
            className="rounded-md bg-state-warning/5 p-3 text-sm text-text-secondary"
            role="status"
          >
            {t('evaluation.missingResults', { count: total - results.length })}
          </p>
        )}

        <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-8">
          {[
            ...RetrievalMetricKeys,
            ...JudgeMetricKeys,
            'avg_execution_time',
          ].map((key) => (
            <div
              key={key}
              className="min-w-0 rounded-lg border border-border bg-bg-card p-4"
            >
              <p
                className="truncate text-xs text-text-secondary"
                title={t(`evaluation.metric.${metricLabelKey(key)}`)}
              >
                {t(`evaluation.metric.${metricLabelKey(key)}`)}
              </p>
              <p className="mt-2 text-xl font-semibold tabular-nums">
                {typeof summary[key] === 'number'
                  ? formatMetricValue(key, summary[key])
                  : '—'}
              </p>
            </div>
          ))}
        </div>

        <div className="min-w-0 space-y-2 rounded-lg border border-border bg-bg-card p-4 text-sm text-text-secondary">
          <p className="break-words">{t('evaluation.retrievalMetricHint')}</p>
          <p className="break-words">{t('evaluation.answerQualityHint')}</p>
        </div>

        {casesQuery.isError && (
          <EvaluationError
            message={
              casesQuery.error instanceof Error
                ? casesQuery.error.message
                : undefined
            }
            onRetry={handleRetryCases}
          />
        )}

        {run.status === 'COMPLETED' && (
          <div className="min-w-0 rounded-lg border border-border">
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <AlertTriangle className="size-4 text-state-warning" />
              <h3 className="font-medium">{t('evaluation.recommendations')}</h3>
              {recommendations.length > 0 && (
                <Badge variant="secondary">{recommendations.length}</Badge>
              )}
            </div>
            <div className="p-4">
              {recommendationsQuery.isLoading ? (
                <EvaluationLoading
                  label={t('evaluation.loadingRecommendations')}
                />
              ) : recommendationsQuery.isError ? (
                <EvaluationError
                  message={
                    recommendationsQuery.error instanceof Error
                      ? recommendationsQuery.error.message
                      : undefined
                  }
                  onRetry={handleRetryRecommendations}
                />
              ) : recommendations.length ? (
                <div className="space-y-4">
                  {recommendations.map((recommendation, index) => (
                    <RecommendationItem
                      key={`${recommendation.issue}-${index}`}
                      recommendation={recommendation}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-sm text-text-secondary">
                  {t('evaluation.noRecommendations')}
                </p>
              )}
            </div>
          </div>
        )}

        {resultsQuery.isLoading ? (
          <EvaluationLoading label={t('evaluation.loadingResults')} />
        ) : resultsQuery.isError ? (
          <EvaluationError
            message={
              resultsQuery.error instanceof Error
                ? resultsQuery.error.message
                : undefined
            }
            onRetry={handleRetryResults}
          />
        ) : filteredResults.length ? (
          <div className="min-w-0 rounded-lg border border-border bg-bg-card">
            <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="font-medium">{t('evaluation.resultDetails')}</h3>
              <SearchInput
                value={search}
                onChange={handleSearchChange}
                aria-label={t('evaluation.searchResults')}
                placeholder={t('evaluation.searchResults')}
                className="sm:max-w-xs"
                rootClassName="min-w-0 sm:max-w-xs"
              />
            </div>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[24%] whitespace-nowrap">
                    {t('evaluation.question')}
                  </TableHead>
                  <TableHead className="w-[18%] whitespace-nowrap">
                    {t('evaluation.precisionRecall')}
                  </TableHead>
                  <TableHead className="w-[34%] whitespace-nowrap">
                    {t('evaluation.generatedAnswer')}
                  </TableHead>
                  <TableHead className="w-[12%] whitespace-nowrap">
                    {t('evaluation.executionTime')}
                  </TableHead>
                  <TableHead className="w-[12%] whitespace-nowrap">
                    <span className="sr-only">{t('evaluation.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedResults.map((result) => {
                  const testCase = caseMap.get(result.case_id);
                  return (
                    <TableRow key={result.id}>
                      <TableCell>
                        <TruncatedText
                          className="truncate"
                          tooltip={result.question ?? testCase?.question}
                        >
                          {result.question ??
                            testCase?.question ??
                            t('evaluation.caseUnavailable')}
                        </TruncatedText>
                      </TableCell>
                      <TableCell>
                        <span className="whitespace-nowrap text-xs tabular-nums">
                          {result.metrics.precision === undefined
                            ? '—'
                            : formatMetricValue(
                                'precision',
                                result.metrics.precision,
                              )}
                          {' / '}
                          {result.metrics.recall === undefined
                            ? '—'
                            : formatMetricValue(
                                'recall',
                                result.metrics.recall,
                              )}
                        </span>
                        {(result.metrics.precision === undefined ||
                          result.metrics.recall === undefined) && (
                          <span className="sr-only">
                            {t('evaluation.notMeasured')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <TruncatedText
                          className="truncate text-text-secondary"
                          tooltip={result.generated_answer}
                        >
                          {result.generated_answer ||
                            t('evaluation.emptyAnswer')}
                        </TruncatedText>
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {formatMetricValue(
                          'execution_time',
                          result.execution_time,
                        )}
                      </TableCell>
                      <TableCell>
                        <ResultDetailButton
                          resultId={result.id}
                          onView={handleViewResult}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {filteredResults.length > pagination.pageSize && (
              <div className="border-t border-border p-3">
                <RAGFlowPagination
                  current={currentPage}
                  pageSize={pagination.pageSize}
                  total={filteredResults.length}
                  onChange={handlePaginationChange}
                />
              </div>
            )}
          </div>
        ) : results.length ? (
          <EvaluationEmpty
            title={t('evaluation.noMatchingResults')}
            description={t('evaluation.noMatchingResultsDescription')}
            action={
              <Button variant="outline" onClick={handleClearSearch}>
                {t('evaluation.clearSearch')}
              </Button>
            }
          />
        ) : run.status === 'PENDING' || run.status === 'RUNNING' ? (
          <EvaluationEmpty
            title={t('evaluation.resultsPending')}
            description={t('evaluation.resultsPendingDescription')}
          />
        ) : (
          <EvaluationEmpty
            title={t('evaluation.noResults')}
            description={t('evaluation.noResultsDescription')}
          />
        )}
      </section>

      <ResultDetailDialog
        result={selectedResult}
        testCase={selectedCase}
        open={Boolean(selectedResult)}
        onOpenChange={handleDetailOpenChange}
      />
      <AlertDialog
        open={confirmingDeleteRun}
        onOpenChange={handleDeleteRunOpenChange}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('evaluation.deleteRunTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('evaluation.deleteRunDescription', { name: run.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingRun}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-state-error text-white hover:bg-state-error/90"
              onClick={handleConfirmDeleteRun}
              disabled={deletingRun}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ResultDetailButton({
  resultId,
  onView,
}: {
  resultId: string;
  onView: (resultId: string) => void;
}) {
  const { t } = useTranslation();
  const handleClick = useCallback(() => onView(resultId), [onView, resultId]);

  return (
    <Button variant="ghost" size="sm" onClick={handleClick}>
      <Eye className="size-4" />
      {t('evaluation.viewDetails')}
    </Button>
  );
}

function RecommendationItem({
  recommendation,
}: {
  recommendation: IEvaluationRecommendation;
}) {
  const { t } = useTranslation();
  const issueKey =
    recommendation.issue_code || recommendationIssueKey(recommendation.issue);
  const descriptionKey =
    recommendation.description_code ||
    recommendationDescriptionKey(recommendation.description);
  const averageTime =
    recommendation.description_params?.time ??
    recommendation.description.match(/Average response time is ([\d.]+)s/)?.[1];
  const description =
    descriptionKey === 'slowResponseTime' && averageTime !== undefined
      ? t('evaluation.recommendation.description.slowResponseTime', {
          time: averageTime,
        })
      : descriptionKey
        ? t(`evaluation.recommendation.description.${descriptionKey}`, {
            defaultValue: recommendation.description,
          })
        : recommendation.description;
  const severityKey = ['high', 'medium', 'low'].includes(
    recommendation.severity,
  )
    ? recommendation.severity
    : undefined;
  return (
    <div className="min-w-0 border-l-2 border-state-warning pl-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">
          {issueKey
            ? t(`evaluation.recommendation.issue.${issueKey}`)
            : recommendation.issue}
        </p>
        {severityKey && (
          <Badge variant="outline" className="text-state-warning">
            {t(`evaluation.severity.${severityKey}`)}
          </Badge>
        )}
      </div>
      <p className="mt-1 break-words text-sm text-text-secondary">
        {description}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        {recommendation.suggestions.map((suggestion, index) => {
          const key =
            recommendation.suggestion_codes?.[index] ||
            recommendationSuggestionKey(suggestion);
          return (
            <li key={suggestion} className="break-words">
              {key
                ? t(`evaluation.recommendation.suggestion.${key}`, {
                    defaultValue: suggestion,
                  })
                : suggestion}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ResultDetailDialog({
  result,
  testCase,
  open,
  onOpenChange,
}: {
  result?: IEvaluationResult;
  testCase?: IEvaluationCase;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  if (!result) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('evaluation.resultDetailTitle')}</DialogTitle>
          <DialogDescription className="break-words">
            {result.question ??
              testCase?.question ??
              t('evaluation.caseUnavailable')}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-5">
          <DetailSection title={t('evaluation.question')}>
            <FullText>
              {result.question ??
                testCase?.question ??
                t('evaluation.caseUnavailable')}
            </FullText>
          </DetailSection>
          <DetailSection title={t('evaluation.referenceAnswer')}>
            {(result.reference_answer ?? testCase?.reference_answer) ? (
              <FullText>
                {(result.reference_answer ?? testCase?.reference_answer)!}
              </FullText>
            ) : (
              <p className="text-sm text-text-disabled">
                {t('evaluation.notProvided')}
              </p>
            )}
          </DetailSection>
          <DetailSection title={t('evaluation.generatedAnswer')}>
            <FullText>
              {result.generated_answer || t('evaluation.emptyAnswer')}
            </FullText>
          </DetailSection>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(result.metrics).map(([key, value]) => (
              <div
                key={key}
                className="min-w-0 rounded-md border border-border p-3"
              >
                <p className="break-words text-xs text-text-secondary">
                  {t(`evaluation.metric.${metricLabelKey(key)}`, {
                    defaultValue: metricLabelKey(key),
                  })}
                </p>
                <p className="mt-1 font-medium tabular-nums">
                  {formatMetricValue(key, value)}
                </p>
              </div>
            ))}
            <div className="min-w-0 rounded-md border border-border p-3">
              <p className="text-xs text-text-secondary">
                {t('evaluation.executionTime')}
              </p>
              <p className="mt-1 font-medium tabular-nums">
                {formatMetricValue('execution_time', result.execution_time)}
              </p>
            </div>
          </div>

          {result.token_usage && Object.keys(result.token_usage).length > 0 && (
            <DetailSection title={t('evaluation.tokenUsage')}>
              <dl className="grid gap-2 sm:grid-cols-3">
                {Object.entries(result.token_usage).map(([key, value]) => (
                  <div key={key} className="min-w-0 rounded-md bg-bg-card p-3">
                    <dt className="break-words text-xs text-text-secondary">
                      {t(`evaluation.metric.${metricLabelKey(key)}`, {
                        defaultValue: metricLabelKey(key),
                      })}
                    </dt>
                    <dd className="mt-1 break-words font-medium tabular-nums">
                      {typeof value === 'number'
                        ? formatMetricValue(key, value)
                        : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </DetailSection>
          )}

          <DetailSection
            title={t('evaluation.retrievedChunks', {
              count: result.retrieved_chunks.length,
            })}
          >
            {result.retrieved_chunks.length ? (
              <div className="space-y-2">
                {result.retrieved_chunks.map((chunk, index) => (
                  <RetrievedChunk key={index} chunk={chunk} index={index} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-text-disabled">
                {t('evaluation.noRetrievedChunks')}
              </p>
            )}
          </DetailSection>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DetailSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function FullText({ children }: { children: string }) {
  return (
    <div className="max-w-full whitespace-pre-wrap break-words rounded-md border border-border bg-bg-card p-4 text-sm leading-6">
      {children}
    </div>
  );
}

function RetrievedChunk({
  chunk,
  index,
}: {
  chunk: Record<string, unknown>;
  index: number;
}) {
  const { t } = useTranslation();
  const id = String(chunk.chunk_id ?? chunk.id ?? '');
  const name = String(
    chunk.document_name ?? chunk.title ?? chunk.file_name ?? '',
  );
  const content = typeof chunk.content === 'string' ? chunk.content : '';
  return (
    <details className="min-w-0 rounded-md border border-border">
      <summary className="flex cursor-pointer items-center gap-2 p-3 text-sm">
        <ChevronRight className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {name || id || t('evaluation.chunkNumber', { number: index + 1 })}
        </span>
        {id && name && (
          <span className="max-w-48 truncate text-xs text-text-secondary">
            {id}
          </span>
        )}
      </summary>
      <div className="min-w-0 border-t border-border p-3">
        {content ? (
          <FullText>{content}</FullText>
        ) : (
          <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-bg-card p-3 text-xs">
            {JSON.stringify(chunk, null, 2)}
          </pre>
        )}
      </div>
    </details>
  );
}
