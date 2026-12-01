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
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useDeleteEvaluationRun } from '@/hooks/use-evaluation-request';
import type { IEvaluationRun } from '@/interfaces/database/evaluation';
import { formatDate } from '@/utils/date';
import { Play, Trash2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EvaluationEmpty,
  EvaluationError,
  EvaluationLoading,
} from './feedback';
import { RunStatusBadge } from './run-status-badge';

type Props = {
  datasetId: string;
  runs: IEvaluationRun[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  selectedRunId?: string;
  onSelect: (runId: string) => void;
  onStart: () => void;
  canStart: boolean;
};

export function RunsPanel({
  datasetId,
  runs,
  isLoading,
  isError,
  error,
  refetch,
  selectedRunId,
  onSelect,
  onStart,
  canStart,
}: Props) {
  const { t } = useTranslation();
  const [deletingRunTarget, setDeletingRunTarget] = useState<IEvaluationRun>();
  const { mutate: deleteRun, isPending: deletingRun } =
    useDeleteEvaluationRun(datasetId);
  const handleStart = useCallback(() => onStart(), [onStart]);
  const handleSelect = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) =>
      onSelect(event.currentTarget.value),
    [onSelect],
  );
  const handleDeleteClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const runId = event.currentTarget.dataset.runId;
      setDeletingRunTarget(runs.find((item) => item.id === runId));
    },
    [runs],
  );
  const handleDeleteOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !deletingRun) setDeletingRunTarget(undefined);
    },
    [deletingRun],
  );
  const handleConfirmDelete = useCallback(() => {
    if (!deletingRunTarget) return;
    deleteRun(deletingRunTarget.id, {
      onSuccess: () => setDeletingRunTarget(undefined),
    });
  }, [deleteRun, deletingRunTarget]);

  return (
    <>
      <Card className="min-w-0">
        <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle>{t('evaluation.runs')}</CardTitle>
              {!isLoading && !isError && (
                <span className="text-sm text-text-secondary">
                  {runs.length}
                </span>
              )}
            </div>
            <CardDescription className="mt-1">
              {t('evaluation.runsDescription')}
            </CardDescription>
          </div>
          <Button size="sm" onClick={handleStart} disabled={!canStart}>
            <Play className="size-4" />
            {t('evaluation.startRun')}
          </Button>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <EvaluationLoading label={t('evaluation.loadingRuns')} />
          ) : isError ? (
            <EvaluationError
              message={error instanceof Error ? error.message : undefined}
              onRetry={refetch}
            />
          ) : runs.length ? (
            <div className="-mx-1 flex min-w-0 gap-2 overflow-x-auto px-1 pb-2">
              {runs.map((run, index) => {
                const selected = selectedRunId === run.id;
                return (
                  <div
                    key={run.id}
                    className={`group relative min-w-52 max-w-72 shrink-0 rounded-lg border transition-colors ${
                      selected
                        ? 'border-primary bg-primary/5'
                        : 'border-border bg-bg-card hover:border-border-button'
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      value={run.id}
                      onClick={handleSelect}
                      className="block w-full min-w-0 rounded-[inherit] p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex min-w-0 items-center justify-between gap-2 pr-7">
                        <span
                          className="min-w-0 truncate text-sm font-medium"
                          title={run.name}
                        >
                          {run.name}
                        </span>
                        {index === 0 && !selected && (
                          <span className="shrink-0 text-xs text-text-secondary">
                            {t('evaluation.latest')}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <RunStatusBadge status={run.status} />
                        <span className="shrink-0 text-xs tabular-nums text-text-secondary">
                          {formatDate(run.create_time)}
                        </span>
                      </div>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="absolute right-1.5 top-1.5 size-7 text-text-secondary hover:text-state-error"
                      aria-label={t('evaluation.deleteRunNamed', {
                        name: run.name,
                      })}
                      data-run-id={run.id}
                      onClick={handleDeleteClick}
                      disabled={deletingRun}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <EvaluationEmpty
              title={t('evaluation.noRuns')}
              description={t('evaluation.noRunsDescription')}
              action={
                <Button onClick={handleStart} disabled={!canStart}>
                  <Play className="size-4" />
                  {t('evaluation.startRun')}
                </Button>
              }
            />
          )}
        </CardContent>
      </Card>

      <AlertDialog
        open={Boolean(deletingRunTarget)}
        onOpenChange={handleDeleteOpenChange}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('evaluation.deleteRunTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('evaluation.deleteRunDescription', {
                name: deletingRunTarget?.name ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingRun}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-state-error text-white hover:bg-state-error/90"
              onClick={handleConfirmDelete}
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
