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
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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
  useDeleteEvaluationCase,
  useResolveEvaluationReferences,
} from '@/hooks/use-evaluation-request';
import type { IEvaluationCase } from '@/interfaces/database/evaluation';
import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EvaluationCaseDialog } from './case-dialog';
import {
  EvaluationEmpty,
  EvaluationError,
  EvaluationLoading,
} from './feedback';
import { ImportCasesDialog } from './import-cases-dialog';
import {
  buildEvaluationCsv,
  formatCaseMetadata,
  previewChunkContent,
  shortId,
} from '../utils';

type Props = {
  datasetId: string;
  cases: IEvaluationCase[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
};

const ReferenceResolveCap = 500;

export function CasesPanel({
  datasetId,
  cases,
  isLoading,
  isError,
  error,
  refetch,
}: Props) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [pagination, setPagination] = useState({ current: 1, pageSize: 10 });
  const [caseDialogOpen, setCaseDialogOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<IEvaluationCase>();
  const [importingCases, setImportingCases] = useState(false);
  const [deletingCase, setDeletingCase] = useState<IEvaluationCase>();
  const { mutate: deleteCase, isPending: deleting } =
    useDeleteEvaluationCase(datasetId);

  const { docIds, chunkIds } = useMemo(() => {
    const docIdSet = new Set<string>();
    const chunkIdSet = new Set<string>();
    for (const item of cases) {
      for (const id of item.relevant_doc_ids ?? []) {
        if (docIdSet.size < ReferenceResolveCap) docIdSet.add(id);
      }
      for (const id of item.relevant_chunk_ids ?? []) {
        if (chunkIdSet.size < ReferenceResolveCap) chunkIdSet.add(id);
      }
      if (
        docIdSet.size >= ReferenceResolveCap &&
        chunkIdSet.size >= ReferenceResolveCap
      ) {
        break;
      }
    }
    return {
      docIds: Array.from(docIdSet),
      chunkIds: Array.from(chunkIdSet),
    };
  }, [cases]);
  const { documents: referenceDocs, chunks: referenceChunks } =
    useResolveEvaluationReferences(datasetId, docIds, chunkIds);

  const docLabel = useCallback(
    (id: string) => referenceDocs[id]?.name ?? shortId(id),
    [referenceDocs],
  );
  const chunkLabel = useCallback(
    (id: string) => {
      const chunk = referenceChunks[id];
      if (!chunk) return shortId(id);
      const preview = previewChunkContent(chunk.content);
      const source = chunk.document_name || chunk.document_id;
      return source
        ? `${source}: ${preview || shortId(id)}`
        : preview || shortId(id);
    },
    [referenceChunks],
  );
  const tooltipLines = useCallback(
    (labels: string[]) => {
      const shown = labels.slice(0, 6);
      if (labels.length > shown.length) {
        shown.push(
          t('evaluation.moreRows', { count: labels.length - shown.length }),
        );
      }
      return shown.join('\n');
    },
    [t],
  );

  const filteredCases = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return cases;
    return cases.filter((item) => {
      const docIdsOfCase = item.relevant_doc_ids ?? [];
      const chunkIdsOfCase = item.relevant_chunk_ids ?? [];
      return [
        item.question,
        item.reference_answer,
        ...docIdsOfCase,
        ...docIdsOfCase.map(docLabel),
        ...chunkIdsOfCase,
        ...chunkIdsOfCase.map(chunkLabel),
        formatCaseMetadata(item.case_metadata),
      ]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(keyword));
    });
  }, [cases, chunkLabel, docLabel, search]);

  const currentPage = Math.min(
    pagination.current,
    Math.max(1, Math.ceil(filteredCases.length / pagination.pageSize)),
  );
  const paginatedCases = useMemo(
    () =>
      filteredCases.slice(
        (currentPage - 1) * pagination.pageSize,
        currentPage * pagination.pageSize,
      ),
    [currentPage, filteredCases, pagination.pageSize],
  );

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(event.target.value);
      setPagination((current) => ({ ...current, current: 1 }));
    },
    [],
  );

  const handleClearSearch = useCallback(() => {
    setSearch('');
    setPagination((current) => ({ ...current, current: 1 }));
  }, []);
  const handlePaginationChange = useCallback(
    (current: number, pageSize: number) => setPagination({ current, pageSize }),
    [],
  );
  const handleOpenAddCase = useCallback(() => {
    setEditingCase(undefined);
    setCaseDialogOpen(true);
  }, []);
  const handleCloseCaseDialog = useCallback(() => {
    setCaseDialogOpen(false);
    setEditingCase(undefined);
  }, []);
  const handleEditClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const caseId = event.currentTarget.dataset.caseId;
      const selectedCase = cases.find((item) => item.id === caseId);
      if (!selectedCase) return;
      setEditingCase(selectedCase);
      setCaseDialogOpen(true);
    },
    [cases],
  );
  const handleOpenImport = useCallback(() => setImportingCases(true), []);
  const handleCloseImport = useCallback(() => setImportingCases(false), []);
  const handleDeleteOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !deleting) setDeletingCase(undefined);
    },
    [deleting],
  );
  const handleDeleteClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const caseId = event.currentTarget.dataset.caseId;
      setDeletingCase(cases.find((item) => item.id === caseId));
    },
    [cases],
  );

  const handleDelete = () => {
    if (!deletingCase) return;
    deleteCase(deletingCase.id, {
      onSuccess: () => setDeletingCase(undefined),
    });
  };

  const handleExport = () => {
    const blob = new Blob([buildEvaluationCsv(cases)], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'evaluation-cases.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <Card className="min-w-0">
        <CardHeader className="gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle>{t('evaluation.testCases')}</CardTitle>
              <Badge variant="secondary">{cases.length}</Badge>
            </div>
            <CardDescription className="mt-1">
              {t('evaluation.testCasesDescription')}
            </CardDescription>
          </div>
          <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <SearchInput
              aria-label={t('evaluation.searchCases')}
              value={search}
              onChange={handleSearchChange}
              placeholder={t('evaluation.searchCases')}
              className="lg:max-w-xs"
              rootClassName="min-w-0 flex-1"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={handleOpenImport}>
                <Upload className="size-4" />
                {t('evaluation.importCsv')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleExport}
                disabled={!cases.length}
              >
                <Download className="size-4" />
                {t('evaluation.exportCsv')}
              </Button>
              <Button size="sm" onClick={handleOpenAddCase}>
                <Plus className="size-4" />
                {t('evaluation.addCase')}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <EvaluationLoading label={t('evaluation.loadingCases')} />
          ) : isError ? (
            <EvaluationError
              message={error instanceof Error ? error.message : undefined}
              onRetry={refetch}
            />
          ) : filteredCases.length > 0 ? (
            <>
              <Table className="min-w-[820px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[32%]">
                      {t('evaluation.question')}
                    </TableHead>
                    <TableHead className="w-[26%]">
                      {t('evaluation.referenceAnswer')}
                    </TableHead>
                    <TableHead className="w-[16%]">
                      {t('evaluation.relevantDocs')}
                    </TableHead>
                    <TableHead className="w-[16%]">
                      {t('evaluation.relevantChunks')}
                    </TableHead>
                    <TableHead className="w-24">
                      <span className="sr-only">{t('evaluation.actions')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedCases.map((item) => {
                    const metadataEntries = Object.entries(
                      item.case_metadata ?? {},
                    );
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="min-w-0 space-y-1">
                            <TruncatedText
                              className="truncate"
                              tooltip={item.question}
                            >
                              {item.question}
                            </TruncatedText>
                            {metadataEntries.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {metadataEntries.slice(0, 3).map(([k, v]) => {
                                  const label = `${k}: ${
                                    typeof v === 'string'
                                      ? v
                                      : JSON.stringify(v)
                                  }`;
                                  return (
                                    <Badge
                                      key={k}
                                      variant="secondary"
                                      className="max-w-full text-[11px] font-normal"
                                    >
                                      <TruncatedText
                                        className="truncate"
                                        tooltip={label}
                                      >
                                        {label}
                                      </TruncatedText>
                                    </Badge>
                                  );
                                })}
                                {metadataEntries.length > 3 && (
                                  <Badge
                                    variant="secondary"
                                    className="text-[11px] font-normal"
                                  >
                                    +{metadataEntries.length - 3}
                                  </Badge>
                                )}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {item.reference_answer ? (
                            <TruncatedText
                              className="truncate text-text-secondary"
                              tooltip={item.reference_answer}
                            >
                              {item.reference_answer}
                            </TruncatedText>
                          ) : (
                            <span className="text-text-disabled">
                              {t('evaluation.notProvided')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {item.relevant_doc_ids?.length ? (
                            <TruncatedText
                              className="truncate text-xs text-text-secondary"
                              tooltip={tooltipLines(
                                item.relevant_doc_ids.map(docLabel),
                              )}
                            >
                              {item.relevant_doc_ids.map(docLabel).join(', ')}
                            </TruncatedText>
                          ) : (
                            <span className="text-text-disabled">
                              {t('evaluation.notProvided')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {item.relevant_chunk_ids?.length ? (
                            <TruncatedText
                              className="truncate text-xs text-text-secondary"
                              tooltip={tooltipLines(
                                item.relevant_chunk_ids.map(chunkLabel),
                              )}
                            >
                              {t('evaluation.chunkIdsValue', {
                                count: item.relevant_chunk_ids.length,
                              })}
                            </TruncatedText>
                          ) : (
                            <span className="text-text-disabled">
                              {t('evaluation.notProvided')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('evaluation.editCaseNamed', {
                                question: item.question,
                              })}
                              data-case-id={item.id}
                              onClick={handleEditClick}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('evaluation.deleteCaseNamed', {
                                question: item.question,
                              })}
                              data-case-id={item.id}
                              onClick={handleDeleteClick}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {filteredCases.length > pagination.pageSize && (
                <div className="mt-4">
                  <RAGFlowPagination
                    current={currentPage}
                    pageSize={pagination.pageSize}
                    total={filteredCases.length}
                    onChange={handlePaginationChange}
                  />
                </div>
              )}
            </>
          ) : (
            <EvaluationEmpty
              title={
                search
                  ? t('evaluation.noMatchingCases')
                  : t('evaluation.noCases')
              }
              description={
                search
                  ? t('evaluation.noMatchingCasesDescription')
                  : t('evaluation.noCasesDescription')
              }
              action={
                search ? (
                  <Button variant="outline" onClick={handleClearSearch}>
                    {t('evaluation.clearSearch')}
                  </Button>
                ) : (
                  <>
                    <Button onClick={handleOpenAddCase}>
                      <Plus className="size-4" />
                      {t('evaluation.addCase')}
                    </Button>
                    <Button variant="outline" onClick={handleOpenImport}>
                      <Upload className="size-4" />
                      {t('evaluation.importCsv')}
                    </Button>
                  </>
                )
              }
            />
          )}
        </CardContent>
      </Card>

      {caseDialogOpen && (
        <EvaluationCaseDialog
          hideModal={handleCloseCaseDialog}
          datasetId={datasetId}
          evaluationCase={editingCase}
        />
      )}
      <ImportCasesDialog
        visible={importingCases}
        hideModal={handleCloseImport}
        datasetId={datasetId}
      />
      <AlertDialog
        open={Boolean(deletingCase)}
        onOpenChange={handleDeleteOpenChange}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('evaluation.deleteCaseTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('evaluation.deleteCaseDescription', {
                question: deletingCase?.question ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>
              {t('common.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-state-error text-white hover:bg-state-error/90"
              onClick={handleDelete}
              disabled={deleting}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
