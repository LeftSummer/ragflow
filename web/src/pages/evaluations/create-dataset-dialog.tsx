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
import { MultiSelect } from '@/components/ui/multi-select';
import { Spin } from '@/components/ui/spin';
import { Textarea } from '@/components/ui/textarea';
import {
  useCreateEvaluationDataset,
  useUpdateEvaluationDataset,
} from '@/hooks/use-evaluation-request';
import { useFetchKnowledgeList } from '@/hooks/use-knowledge-request';
import type { IEvaluationDataset } from '@/interfaces/database/evaluation';
import { Routes } from '@/routes';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

type Props = {
  visible: boolean;
  hideModal: () => void;
  dataset?: IEvaluationDataset;
  onSuccess?: (datasetId: string) => void;
};

const KnowledgeBasePageSize = 100;

export function CreateEvaluationDatasetDialog({
  visible,
  hideModal,
  dataset,
  onSuccess,
}: Props) {
  const { t } = useTranslation();
  const fieldId = useId();
  const isEditing = Boolean(dataset);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kbIds, setKbIds] = useState<string[]>([]);
  const {
    list: kbs,
    loading,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useFetchKnowledgeList(false, '', KnowledgeBasePageSize);
  const { mutate: createDataset, isPending: isCreating } =
    useCreateEvaluationDataset();
  const { mutate: updateDataset, isPending: isUpdating } =
    useUpdateEvaluationDataset(dataset?.id ?? '');
  const isPending = isCreating || isUpdating;
  const canSubmit = Boolean(name.trim()) && kbIds.length > 0 && !isPending;

  useEffect(() => {
    if (visible && dataset) {
      setName(dataset.name);
      setDescription(dataset.description ?? '');
      setKbIds(dataset.kb_ids ?? []);
    } else if (!visible) {
      setName('');
      setDescription('');
      setKbIds([]);
    }
  }, [dataset, visible]);

  const handleNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value),
    [],
  );

  const handleDescriptionChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      setDescription(event.target.value),
    [],
  );

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !isPending) hideModal();
    },
    [hideModal, isPending],
  );

  const handleLoadMoreKbs = useCallback(() => {
    fetchNextPage();
  }, [fetchNextPage]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const payload = {
      name: name.trim(),
      description: description.trim(),
      kb_ids: kbIds,
    };
    if (isEditing && dataset) {
      updateDataset(payload, {
        onSuccess: () => {
          hideModal();
          onSuccess?.(dataset.id);
        },
      });
      return;
    }
    createDataset(payload, {
      onSuccess: (data) => {
        hideModal();
        onSuccess?.(data.id);
      },
    });
  };

  const kbOptions = useMemo(
    () => kbs.map((kb) => ({ label: kb.name, value: kb.id })),
    [kbs],
  );

  return (
    <Dialog open={visible} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? t('evaluation.editDataset')
              : t('evaluation.createDataset')}
          </DialogTitle>
          <DialogDescription>
            {t('evaluation.createDatasetDescription')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-name`}>
                {t('evaluation.name')}
                <span className="ms-1 text-state-error" aria-hidden="true">
                  *
                </span>
              </Label>
              <Input
                id={`${fieldId}-name`}
                value={name}
                onChange={handleNameChange}
                placeholder={t('evaluation.datasetNamePlaceholder')}
                maxLength={255}
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-description`}>
                {t('evaluation.description')}
              </Label>
              <Textarea
                id={`${fieldId}-description`}
                value={description}
                onChange={handleDescriptionChange}
                rows={3}
                placeholder={t('evaluation.datasetDescriptionPlaceholder')}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${fieldId}-knowledge-bases`}>
                {t('evaluation.knowledgeBases')}
                <span className="ms-1 text-state-error" aria-hidden="true">
                  *
                </span>
              </Label>
              <MultiSelect
                id={`${fieldId}-knowledge-bases`}
                options={kbOptions}
                value={kbIds}
                onValueChange={setKbIds}
                placeholder={t('evaluation.selectKnowledgeBases')}
                maxCount={2}
                disabled={loading || !kbs.length}
              />
              {loading && !kbs.length ? (
                <div className="flex items-center gap-2 text-xs text-text-secondary">
                  <Spin size="small" />
                  {t('evaluation.loadingKnowledgeBases')}
                </div>
              ) : !kbs.length ? (
                <p className="text-xs text-text-secondary">
                  {t('evaluation.noKnowledgeBases')}{' '}
                  <Link
                    to={Routes.Datasets}
                    className="text-text-primary underline underline-offset-4"
                  >
                    {t('evaluation.goToKnowledgeBases')}
                  </Link>
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-text-secondary">
                    {t('evaluation.knowledgeBasesHint')}
                  </p>
                  {hasNextPage && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleLoadMoreKbs}
                      disabled={isFetchingNextPage}
                    >
                      {isFetchingNextPage ? (
                        <Spin size="small" />
                      ) : (
                        t('evaluation.loadMoreKnowledgeBases')
                      )}
                    </Button>
                  )}
                </div>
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
              {isPending
                ? isEditing
                  ? t('evaluation.saving')
                  : t('evaluation.creating')
                : isEditing
                  ? t('common.save')
                  : t('evaluation.createAndContinue')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
