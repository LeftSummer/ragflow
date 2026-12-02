import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  useAddEvaluationCase,
  useFetchEvaluationDataset,
  useResolveEvaluationReferences,
  useUpdateEvaluationCase,
} from '@/hooks/use-evaluation-request';
import type { IEvaluationCase } from '@/interfaces/database/evaluation';
import { ChevronDown } from 'lucide-react';
import { useCallback, useId, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCaseMetadata, parseCaseMetadata, shortId } from '../utils';
import { ReferencePicker } from './reference-picker';

type Props = {
  hideModal: () => void;
  datasetId: string;
  evaluationCase?: IEvaluationCase;
};

export function EvaluationCaseDialog({
  hideModal,
  datasetId,
  evaluationCase,
}: Props) {
  const { t } = useTranslation();
  const fieldId = useId();
  const [form, setForm] = useState(() => ({
    question: evaluationCase?.question ?? '',
    referenceAnswer: evaluationCase?.reference_answer ?? '',
    metadata: formatCaseMetadata(evaluationCase?.case_metadata),
  }));
  const [docIds, setDocIds] = useState<string[]>(
    () => evaluationCase?.relevant_doc_ids ?? [],
  );
  const [chunkIds, setChunkIds] = useState<string[]>(
    () => evaluationCase?.relevant_chunk_ids ?? [],
  );
  const [pickerKind, setPickerKind] = useState<'documents' | 'chunks'>();
  const [expandedChunkId, setExpandedChunkId] = useState<string>();
  const datasetQuery = useFetchEvaluationDataset(datasetId);
  const { documents: referenceDocs, chunks: referenceChunks } =
    useResolveEvaluationReferences(datasetId, docIds, chunkIds);
  const { mutate: addCase, isPending: adding } =
    useAddEvaluationCase(datasetId);
  const { mutate: updateCase, isPending: updating } =
    useUpdateEvaluationCase(datasetId);
  const isPending = adding || updating;
  const parsedMetadata = useMemo(
    () => parseCaseMetadata(form.metadata),
    [form.metadata],
  );
  const canSubmit =
    Boolean(form.question.trim()) && parsedMetadata.valid && !isPending;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !isPending && !pickerKind) hideModal();
    },
    [hideModal, isPending, pickerKind],
  );

  const handleQuestionChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setForm((current) => ({ ...current, question: event.target.value })),
    [],
  );

  const handleReferenceAnswerChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setForm((current) => ({
        ...current,
        referenceAnswer: event.target.value,
      })),
    [],
  );

  const handleMetadataChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setForm((current) => ({ ...current, metadata: event.target.value })),
    [],
  );

  const handleOpenDocPicker = useCallback(() => setPickerKind('documents'), []);
  const handleOpenChunkPicker = useCallback(() => setPickerKind('chunks'), []);
  const handleClosePicker = useCallback(() => setPickerKind(undefined), []);

  const handleAddDocs = useCallback((ids: string[]) => {
    setDocIds((current) => Array.from(new Set([...current, ...ids])));
    setPickerKind(undefined);
  }, []);
  const handleAddChunks = useCallback((ids: string[]) => {
    setChunkIds((current) => Array.from(new Set([...current, ...ids])));
    setPickerKind(undefined);
  }, []);
  const handleRemoveDoc = useCallback(
    (id: string) =>
      setDocIds((current) => current.filter((item) => item !== id)),
    [],
  );
  const handleRemoveChunk = useCallback((id: string) => {
    setChunkIds((current) => current.filter((item) => item !== id));
    setExpandedChunkId((current) => (current === id ? undefined : current));
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const onSuccess = () => {
      hideModal();
    };
    if (evaluationCase) {
      updateCase(
        {
          caseId: evaluationCase.id,
          question: form.question.trim(),
          reference_answer: form.referenceAnswer.trim() || undefined,
          relevant_doc_ids: docIds,
          relevant_chunk_ids: chunkIds,
          case_metadata: parsedMetadata.value ?? {},
        },
        { onSuccess },
      );
    } else {
      addCase(
        {
          question: form.question.trim(),
          reference_answer: form.referenceAnswer.trim() || undefined,
          relevant_doc_ids: docIds,
          relevant_chunk_ids: chunkIds,
          case_metadata: parsedMetadata.value,
        },
        { onSuccess },
      );
    }
  };

  const renderDocChips = () =>
    docIds.map((id) => {
      const name = referenceDocs[id]?.name;
      const handleRemove = () => handleRemoveDoc(id);
      return (
        <Badge key={id} variant="secondary" className="max-w-full gap-1 py-1">
          <TruncatedText className="min-w-0 truncate" tooltip={name ?? id}>
            {name ?? shortId(id)}
          </TruncatedText>
          {!name && (
            <span className="shrink-0 text-[10px] text-text-disabled">
              {t('evaluation.referenceMissing')}
            </span>
          )}
          <button
            type="button"
            aria-label={t('evaluation.removeReference', { name: name ?? id })}
            className="shrink-0 text-text-secondary hover:text-text-primary"
            onClick={handleRemove}
          >
            ×
          </button>
        </Badge>
      );
    });

  const renderChunkCards = () =>
    chunkIds.map((id) => {
      const chunk = referenceChunks[id];
      const docName = chunk?.document_name || chunk?.document_id || '';
      const expanded = expandedChunkId === id;
      const handleRemove = () => handleRemoveChunk(id);
      const handleToggleExpand = () =>
        setExpandedChunkId((current) => (current === id ? undefined : id));
      return (
        <div
          key={id}
          className="rounded-md border border-border bg-bg-card px-3 py-2"
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
              {docName || t('evaluation.referenceMissing')}
            </span>
            {chunk && (
              <button
                type="button"
                aria-label={t(
                  expanded
                    ? 'evaluation.collapseChunk'
                    : 'evaluation.expandChunk',
                )}
                onClick={handleToggleExpand}
                className="shrink-0 rounded p-1 text-text-secondary hover:bg-border-button hover:text-text-primary"
              >
                <ChevronDown
                  className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
                />
              </button>
            )}
            <button
              type="button"
              aria-label={t('evaluation.removeReference', {
                name: chunk ? docName || id : shortId(id),
              })}
              className="shrink-0 px-1 text-text-secondary hover:text-text-primary"
              onClick={handleRemove}
            >
              ×
            </button>
          </div>
          <div
            className={
              expanded
                ? 'mt-1 max-h-48 overflow-y-auto break-words text-xs leading-5 text-text-primary'
                : 'mt-1 line-clamp-2 break-words text-xs leading-5 text-text-primary'
            }
          >
            {chunk?.content || shortId(id)}
          </div>
        </div>
      );
    });

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t(evaluationCase ? 'evaluation.editCase' : 'evaluation.addCase')}
          </DialogTitle>
          <DialogDescription>
            {t('evaluation.addCaseDescription')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-question`}>
                {t('evaluation.question')}
                <span className="ms-1 text-state-error" aria-hidden="true">
                  *
                </span>
              </Label>
              <Textarea
                id={`${fieldId}-question`}
                value={form.question}
                onChange={handleQuestionChange}
                placeholder={t('evaluation.questionPlaceholder')}
                rows={3}
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-reference-answer`}>
                {t('evaluation.referenceAnswer')}
              </Label>
              <Textarea
                id={`${fieldId}-reference-answer`}
                value={form.referenceAnswer}
                onChange={handleReferenceAnswerChange}
                placeholder={t('evaluation.referenceAnswerPlaceholder')}
                rows={3}
              />
              <p className="text-xs text-text-secondary">
                {t('evaluation.referenceAnswerHint')}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{t('evaluation.relevantDocs')}</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleOpenDocPicker}
                >
                  {t('evaluation.pickDocuments')}
                </Button>
              </div>
              {docIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5">{renderDocChips()}</div>
              )}
              <p className="text-xs text-text-secondary">
                {t('evaluation.docIdsHint')}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{t('evaluation.relevantChunks')}</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleOpenChunkPicker}
                >
                  {t('evaluation.pickChunks')}
                </Button>
              </div>
              {chunkIds.length > 0 && (
                <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                  {renderChunkCards()}
                </div>
              )}
              <p className="text-xs text-text-secondary">
                {t('evaluation.chunkIdsHint')}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-metadata`}>
                {t('evaluation.caseMetadata')}
              </Label>
              <Textarea
                id={`${fieldId}-metadata`}
                value={form.metadata}
                onChange={handleMetadataChange}
                placeholder={t('evaluation.caseMetadataPlaceholder')}
                rows={2}
                aria-invalid={!parsedMetadata.valid}
              />
              {!parsedMetadata.valid ? (
                <p className="text-xs text-state-error" role="alert">
                  {t('evaluation.invalidCaseMetadata')}
                </p>
              ) : (
                <p className="text-xs text-text-secondary">
                  {t('evaluation.caseMetadataHint')}
                </p>
              )}
            </div>
          </div>
          <DialogFooter className="mt-6">
            <Button
              type="button"
              variant="outline"
              onClick={hideModal}
              disabled={isPending}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={isPending} disabled={!canSubmit}>
              {isPending ? t('evaluation.saving') : t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {pickerKind && (
        <ReferencePicker
          kind={pickerKind}
          kbIds={datasetQuery.data?.kb_ids ?? []}
          onClose={handleClosePicker}
          onAdd={pickerKind === 'documents' ? handleAddDocs : handleAddChunks}
        />
      )}
    </Dialog>
  );
}
