import { Button } from '@/components/ui/button';
import {
  useFetchEvaluationCases,
  useFetchEvaluationDataset,
  useFetchEvaluationRuns,
} from '@/hooks/use-evaluation-request';
import type { IEvaluationRun } from '@/interfaces/database/evaluation';
import { Routes } from '@/routes';
import dayjs from 'dayjs';
import { ArrowLeft, Pencil, Play } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { CreateEvaluationDatasetDialog } from '../evaluations/create-dataset-dialog';
import { CasesPanel } from './components/cases-panel';
import { EvaluationError, EvaluationLoading } from './components/feedback';
import { ResultsPanel } from './components/results-panel';
import { RunDialog } from './components/run-dialog';
import { RunsPanel } from './components/runs-panel';

const EmptyRuns: IEvaluationRun[] = [];

export default function EvaluationDetailPage() {
  const { id: datasetId } = useParams();
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [runDialogVisible, setRunDialogVisible] = useState(false);
  const [editDialogVisible, setEditDialogVisible] = useState(false);
  const [scrollToResults, setScrollToResults] = useState(false);
  const [createdRunId, setCreatedRunId] = useState<string>();
  const datasetQuery = useFetchEvaluationDataset(datasetId);
  const casesQuery = useFetchEvaluationCases(datasetId);
  const runsQuery = useFetchEvaluationRuns(datasetId);
  const { refetch: refetchDataset } = datasetQuery;
  const { refetch: refetchCases } = casesQuery;
  const { refetch: refetchRuns } = runsQuery;
  const dataset = datasetQuery.data;
  const cases = casesQuery.data?.cases ?? [];
  const runs = runsQuery.data?.runs ?? EmptyRuns;
  const requestedRunId = searchParams.get('run') ?? undefined;
  const requestedRun = runs.find((run) => run.id === requestedRunId);
  const activeRun =
    runs.find((run) => run.status === 'RUNNING') ??
    runs.find((run) => run.status === 'PENDING');
  const selectedRun = requestedRun ?? activeRun ?? runs[0];

  const selectRun = useCallback(
    (runId: string, replace = false) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.set('run', runId);
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (!datasetId || runsQuery.isLoading) return;
    if (runsQuery.isError) {
      setCreatedRunId(undefined);
      return;
    }
    if (createdRunId) {
      if (runs.some((run) => run.id === createdRunId)) {
        setCreatedRunId(undefined);
      } else {
        return;
      }
    }
    if (selectedRun) {
      if (selectedRun.id !== requestedRunId) {
        selectRun(selectedRun.id, true);
      }
    } else if (requestedRunId) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('run');
          return next;
        },
        { replace: true },
      );
    }
  }, [
    createdRunId,
    datasetId,
    requestedRunId,
    runs,
    runsQuery.isError,
    runsQuery.isLoading,
    selectedRun,
    selectRun,
    setSearchParams,
  ]);

  useEffect(() => {
    if (!scrollToResults || createdRunId || !selectedRun) return;
    setScrollToResults(false);
    document.getElementById('evaluation-results-title')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
      block: 'start',
    });
  }, [createdRunId, scrollToResults, selectedRun]);

  const handleOpenRunDialog = useCallback(() => setRunDialogVisible(true), []);
  const handleCloseRunDialog = useCallback(
    () => setRunDialogVisible(false),
    [],
  );
  const handleOpenEditDialog = useCallback(
    () => setEditDialogVisible(true),
    [],
  );
  const handleCloseEditDialog = useCallback(
    () => setEditDialogVisible(false),
    [],
  );
  const handleSelectRun = useCallback(
    (runId: string) => {
      setCreatedRunId(undefined);
      selectRun(runId);
    },
    [selectRun],
  );
  const handleRetryDataset = useCallback(() => {
    void refetchDataset();
  }, [refetchDataset]);
  const handleRetryCases = useCallback(() => {
    void refetchCases();
  }, [refetchCases]);
  const handleRetryRuns = useCallback(() => {
    void refetchRuns();
  }, [refetchRuns]);
  const handleRunCreated = useCallback(
    (runId: string) => {
      setCreatedRunId(runId);
      setScrollToResults(true);
      selectRun(runId);
    },
    [selectRun],
  );

  if (datasetQuery.isLoading) {
    return (
      <div className="size-full overflow-auto p-5 py-8">
        <EvaluationLoading label={t('evaluation.loadingDataset')} />
      </div>
    );
  }

  if (datasetQuery.isError) {
    return (
      <div className="size-full overflow-auto p-5 py-8">
        <BackLink />
        <EvaluationError
          message={
            datasetQuery.error instanceof Error
              ? datasetQuery.error.message
              : undefined
          }
          onRetry={handleRetryDataset}
        />
      </div>
    );
  }

  if (!dataset) {
    return (
      <div className="size-full overflow-auto p-5 py-8">
        <BackLink />
        <EvaluationError
          message={t('evaluation.datasetNotFound')}
          onRetry={handleRetryDataset}
        />
      </div>
    );
  }

  return (
    <div className="size-full min-w-0 space-y-6 overflow-auto p-5 py-8">
      <header className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start">
        <BackLink />
        <div className="min-w-0 flex-1">
          <h1
            className="break-words text-2xl font-semibold"
            title={dataset.name}
          >
            {dataset.name}
          </h1>
          {dataset.description && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-text-secondary">
              {dataset.description}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
            <span>
              {t('evaluation.knowledgeBaseCount', {
                count: dataset.kb_ids.length,
              })}
            </span>
            <span>
              {t('evaluation.createdAt', {
                date: dayjs(dataset.create_time).format('YYYY-MM-DD HH:mm:ss'),
              })}
            </span>
          </div>
          {!casesQuery.isLoading && !casesQuery.isError && !cases.length && (
            <p className="mt-2 text-sm text-state-warning">
              {t('evaluation.addCasesBeforeRun')}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" onClick={handleOpenEditDialog}>
            <Pencil className="size-4" />
            {t('evaluation.editDataset')}
          </Button>
          <Button
            onClick={handleOpenRunDialog}
            disabled={!cases.length || casesQuery.isLoading}
          >
            <Play className="size-4" />
            {t('evaluation.runEvaluation')}
          </Button>
        </div>
      </header>

      {createdRunId && (
        <p
          className="rounded-md border border-border bg-bg-card p-3 text-sm text-text-secondary"
          role="status"
        >
          {t('evaluation.preparingResults')}
        </p>
      )}

      <CasesPanel
        datasetId={dataset.id}
        cases={cases}
        isLoading={casesQuery.isLoading}
        isError={casesQuery.isError}
        error={casesQuery.error}
        refetch={handleRetryCases}
      />
      <RunsPanel
        datasetId={dataset.id}
        runs={runs}
        isLoading={runsQuery.isLoading}
        isError={runsQuery.isError}
        error={runsQuery.error}
        refetch={handleRetryRuns}
        selectedRunId={selectedRun?.id}
        onSelect={handleSelectRun}
        onStart={handleOpenRunDialog}
        canStart={
          !casesQuery.isLoading && !casesQuery.isError && cases.length > 0
        }
      />
      {selectedRun && !createdRunId && (
        <ResultsPanel
          datasetId={dataset.id}
          run={selectedRun}
          caseCount={casesQuery.data?.total ?? cases.length}
        />
      )}

      <RunDialog
        visible={runDialogVisible}
        hideModal={handleCloseRunDialog}
        datasetId={dataset.id}
        datasetKbIds={dataset.kb_ids}
        caseCount={cases.length}
        onCreated={handleRunCreated}
      />
      <CreateEvaluationDatasetDialog
        visible={editDialogVisible}
        hideModal={handleCloseEditDialog}
        dataset={dataset}
      />
    </div>
  );
}

function BackLink() {
  const { t } = useTranslation();
  return (
    <Button variant="ghost" size="icon" asChild>
      <Link to={Routes.Evaluations} aria-label={t('common.back')}>
        <ArrowLeft className="size-4" />
      </Link>
    </Button>
  );
}
