import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  useAddEvaluationCase,
  useUpdateEvaluationCase,
} from '@/hooks/use-evaluation-request';
import type { IEvaluationCase } from '@/interfaces/database/evaluation';
import { useCallback, useId, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCaseMetadata, normalizeIds, parseCaseMetadata } from '../utils';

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
    docIds: evaluationCase?.relevant_doc_ids?.join(', ') ?? '',
    chunkIds: evaluationCase?.relevant_chunk_ids?.join(', ') ?? '',
    metadata: formatCaseMetadata(evaluationCase?.case_metadata),
  }));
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
      if (!open && !isPending) hideModal();
    },
    [hideModal, isPending],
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

  const handleDocIdsChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, docIds: event.target.value })),
    [],
  );

  const handleChunkIdsChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, chunkIds: event.target.value })),
    [],
  );

  const handleMetadataChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setForm((current) => ({ ...current, metadata: event.target.value })),
    [],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const relevantDocIds = normalizeIds(form.docIds);
    const relevantChunkIds = normalizeIds(form.chunkIds);
    const onSuccess = () => {
      hideModal();
    };
    if (evaluationCase) {
      updateCase(
        {
          caseId: evaluationCase.id,
          question: form.question.trim(),
          reference_answer: form.referenceAnswer.trim() || undefined,
          relevant_doc_ids: relevantDocIds ?? [],
          relevant_chunk_ids: relevantChunkIds ?? [],
          case_metadata: parsedMetadata.value ?? {},
        },
        { onSuccess },
      );
    } else {
      addCase(
        {
          question: form.question.trim(),
          reference_answer: form.referenceAnswer.trim() || undefined,
          relevant_doc_ids: relevantDocIds,
          relevant_chunk_ids: relevantChunkIds,
          case_metadata: parsedMetadata.value,
        },
        { onSuccess },
      );
    }
  };

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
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
              <Label htmlFor={`${fieldId}-doc-ids`}>
                {t('evaluation.relevantDocIds')}
              </Label>
              <Input
                id={`${fieldId}-doc-ids`}
                value={form.docIds}
                onChange={handleDocIdsChange}
                placeholder={t('evaluation.docIdsPlaceholder')}
              />
              <p className="text-xs text-text-secondary">
                {t('evaluation.docIdsHint')}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-chunk-ids`}>
                {t('evaluation.relevantChunkIds')}
              </Label>
              <Input
                id={`${fieldId}-chunk-ids`}
                value={form.chunkIds}
                onChange={handleChunkIdsChange}
                placeholder={t('evaluation.chunkIdsPlaceholder')}
              />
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
    </Dialog>
  );
}
