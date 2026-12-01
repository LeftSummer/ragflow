import { CardContainer } from '@/components/card-container';
import ListFilterBar from '@/components/list-filter-bar';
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
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader } from '@/components/ui/card';
import { RAGFlowPagination } from '@/components/ui/ragflow-pagination';
import { Spin } from '@/components/ui/spin';
import { useSetModalState } from '@/hooks/common-hooks';
import {
  useDeleteEvaluationDataset,
  useFetchEvaluationDatasets,
} from '@/hooks/use-evaluation-request';
import type { IEvaluationDataset } from '@/interfaces/database/evaluation';
import { Routes } from '@/routes';
import { useDebounce } from 'ahooks';
import dayjs from 'dayjs';
import { ArrowUpRight, FlaskConical, Plus, Trash2 } from 'lucide-react';
import { useCallback, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { CreateEvaluationDatasetDialog } from './create-dataset-dialog';
import {
  EvaluationEmpty,
  EvaluationError,
  EvaluationLoading,
} from '../evaluation/components/feedback';

const PageSize = 20;

function EvaluationDatasetCard({
  dataset,
  onDelete,
}: {
  dataset: IEvaluationDataset;
  onDelete: (datasetId: string) => void;
}) {
  const { t } = useTranslation();
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const handleDeleteClick = useCallback((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setConfirmingDelete(true);
  }, []);

  const handleConfirmDelete = useCallback(() => {
    onDelete(dataset.id);
  }, [dataset.id, onDelete]);

  return (
    <Card className="group relative min-w-0 transition-colors hover:border-text-primary">
      <Link
        to={`${Routes.Evaluation}/${dataset.id}`}
        className="absolute inset-0 z-0 rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label={dataset.name}
      />
      <CardHeader className="relative z-10 flex min-w-0 flex-row items-start justify-between gap-4 px-4 py-4 pr-12 pointer-events-none sm:px-6">
        <div className="flex min-w-0 gap-3">
          <FlaskConical className="mt-0.5 size-5 shrink-0 text-text-secondary" />
          <div className="min-w-0">
            <TruncatedText
              className="truncate text-base font-semibold"
              tooltip={dataset.name}
            >
              {dataset.name}
            </TruncatedText>
            {dataset.description ? (
              <CardDescription className="mt-1 line-clamp-2 break-words">
                {dataset.description}
              </CardDescription>
            ) : (
              <CardDescription className="mt-1">
                {t('evaluation.noDescription')}
              </CardDescription>
            )}
            <CardDescription className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {t('evaluation.kbCount', {
                  count: dataset.kb_ids?.length ?? 0,
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t('evaluation.createdAt', {
                  date: dayjs(dataset.create_time).format('YYYY-MM-DD'),
                })}
              </span>
            </CardDescription>
          </div>
        </div>
        <ArrowUpRight className="size-4 shrink-0 text-text-secondary" />
      </CardHeader>
      <div className="absolute right-3 top-3 z-20">
        <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('evaluation.deleteDatasetNamed', {
              name: dataset.name,
            })}
            onClick={handleDeleteClick}
          >
            <Trash2 className="size-4" />
          </Button>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t('evaluation.deleteDatasetTitle')}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t('evaluation.deleteDatasetDescription', {
                  name: dataset.name,
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-state-error text-white hover:bg-state-error/90"
                onClick={handleConfirmDelete}
              >
                {t('common.delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Card>
  );
}

export default function EvaluationsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const keywords = useDebounce(search, { wait: 300 }).trim();
  const { visible, showModal, hideModal } = useSetModalState();
  const { data, refetch, isLoading, isFetching, isError, error } =
    useFetchEvaluationDatasets(page, PageSize, keywords);
  const { mutate: deleteDataset } = useDeleteEvaluationDataset();

  const datasets = data?.datasets ?? [];
  const total = data?.total ?? 0;

  const handlePageChange = useCallback((nextPage: number) => {
    setPage(nextPage);
  }, []);

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(event.target.value);
      setPage(1);
    },
    [],
  );

  const handleClearSearch = useCallback(() => {
    setSearch('');
    setPage(1);
  }, []);

  const handleDelete = useCallback(
    (datasetId: string) => {
      deleteDataset(datasetId, {
        onSuccess: () => {
          if (datasets.length === 1 && page > 1) setPage(page - 1);
        },
      });
    },
    [datasets.length, deleteDataset, page],
  );

  const handleCreateSuccess = useCallback(
    (id: string) => {
      navigate(`${Routes.Evaluation}/${id}`);
    },
    [navigate],
  );

  return (
    <>
      <article
        className="flex size-full min-w-0 flex-col"
        data-testid="evaluations-list"
      >
        <header className="mb-4 min-w-0 px-5 pt-8">
          <ListFilterBar
            icon="datasets"
            title={t('header.evaluations')}
            searchString={search}
            onSearchChange={handleSearchChange}
            preChildren={
              isFetching && datasets.length > 0 ? (
                <Spin size="small" className="text-text-secondary" />
              ) : undefined
            }
          >
            <Button onClick={showModal}>
              <Plus className="size-[1em]" />
              {t('evaluation.createDataset')}
            </Button>
          </ListFilterBar>
        </header>

        {isLoading ? (
          <EvaluationLoading />
        ) : isError ? (
          <EvaluationError
            message={error instanceof Error ? error.message : undefined}
            onRetry={refetch}
          />
        ) : datasets.length > 0 ? (
          <>
            <CardContainer className="min-h-0 flex-1 overflow-auto px-5">
              {datasets.map((dataset) => (
                <EvaluationDatasetCard
                  key={dataset.id}
                  dataset={dataset}
                  onDelete={handleDelete}
                />
              ))}
            </CardContainer>
            {total > PageSize && (
              <footer className="mt-4 px-5 pb-5">
                <RAGFlowPagination
                  current={page}
                  pageSize={PageSize}
                  total={total}
                  onChange={handlePageChange}
                />
              </footer>
            )}
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center py-8">
            <EvaluationEmpty
              title={
                keywords
                  ? t('evaluation.noMatchingDatasets')
                  : t('evaluation.noDatasets')
              }
              description={
                keywords
                  ? t('evaluation.noMatchingDatasetsDescription')
                  : t('evaluation.noDatasetsDescription')
              }
              action={
                keywords ? (
                  <Button variant="outline" onClick={handleClearSearch}>
                    {t('evaluation.clearSearch')}
                  </Button>
                ) : (
                  <Button onClick={showModal}>
                    <Plus className="size-4" />
                    {t('evaluation.createDataset')}
                  </Button>
                )
              }
            />
          </div>
        )}
      </article>

      <CreateEvaluationDatasetDialog
        visible={visible}
        hideModal={hideModal}
        onSuccess={handleCreateSuccess}
      />
    </>
  );
}
