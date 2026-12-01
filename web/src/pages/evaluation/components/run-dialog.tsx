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
import { Spin } from '@/components/ui/spin';
import { Switch } from '@/components/ui/switch';
import {
  useFetchEvaluationAssistants,
  useStartEvaluationRun,
} from '@/hooks/use-evaluation-request';
import { Routes } from '@/routes';
import { useDebounce } from 'ahooks';
import dayjs from 'dayjs';
import { AlertTriangle, Bot, ChevronRight, Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EvaluationEmpty, EvaluationError } from './feedback';

type Props = {
  visible: boolean;
  hideModal: () => void;
  datasetId: string;
  datasetKbIds?: string[];
  caseCount: number;
  onCreated: (runId: string) => void;
};

export function RunDialog({
  visible,
  hideModal,
  datasetId,
  datasetKbIds,
  caseCount,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const [chatId, setChatId] = useState('');
  const [name, setName] = useState('');
  const [enableJudge, setEnableJudge] = useState(false);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, { wait: 300 });
  const {
    data,
    isPending: loading,
    isError,
    error,
    refetch,
  } = useFetchEvaluationAssistants(debouncedSearch, visible);
  const { mutate: startRun, isPending } = useStartEvaluationRun(datasetId);
  const chats = useMemo(() => data?.chats ?? [], [data]);
  const selectedChat = useMemo(
    () => chats.find((chat) => chat.id === chatId),
    [chatId, chats],
  );
  const hasKbMismatch = useMemo(() => {
    if (!selectedChat || !datasetKbIds?.length) return false;
    const chatKbIds = selectedChat.dataset_ids ?? [];
    if (!chatKbIds.length) return true;
    return !chatKbIds.some((id) => datasetKbIds.includes(id));
  }, [datasetKbIds, selectedChat]);

  useEffect(() => {
    if (visible) return;
    setChatId('');
    setName('');
    setEnableJudge(false);
    setSearch('');
  }, [visible]);

  useEffect(() => {
    if (!chats.length) {
      setChatId('');
      return;
    }
    if (!chats.some((chat) => chat.id === chatId)) {
      setChatId(chats[0].id);
    }
  }, [chatId, chats]);

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setSearch(event.target.value),
    [],
  );

  const handleSelectChat = useCallback((id: string) => setChatId(id), []);
  const handleChatChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      handleSelectChat(event.target.value),
    [handleSelectChat],
  );
  const handleClearSearch = useCallback(() => setSearch(''), []);
  const handleRetry = useCallback(() => {
    void refetch();
  }, [refetch]);

  const handleNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value),
    [],
  );

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && !isPending) hideModal();
    },
    [hideModal, isPending],
  );

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!chatId || !caseCount || isPending || isError) return;
    startRun(
      {
        dialog_id: chatId,
        name: name.trim() || dayjs().format('YYYY-MM-DD HH:mm:ss'),
        enable_judge: enableJudge,
      },
      {
        onSuccess: (result) => {
          hideModal();
          onCreated(result.id);
        },
      },
    );
  };

  return (
    <Dialog open={visible} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg" closeDisabled={isPending}>
        <DialogHeader>
          <DialogTitle>{t('evaluation.startRun')}</DialogTitle>
          <DialogDescription>
            {t('evaluation.startRunDescription', { count: caseCount })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="min-w-0 space-y-5">
          <div className="space-y-2">
            <Label htmlFor="evaluation-assistant-search">
              {t('evaluation.selectAssistant')}
            </Label>
            <Input
              id="evaluation-assistant-search"
              value={search}
              onChange={handleSearchChange}
              placeholder={t('evaluation.searchAssistants')}
            />
          </div>

          <div className="max-h-64 min-w-0 overflow-y-auto rounded-lg border border-border p-2">
            {loading && !chats.length ? (
              <div className="flex min-h-32 items-center justify-center">
                <Spin size="small" />
                <span className="sr-only">
                  {t('evaluation.loadingAssistants')}
                </span>
              </div>
            ) : isError && !chats.length ? (
              <EvaluationError
                message={error instanceof Error ? error.message : undefined}
                onRetry={handleRetry}
              />
            ) : chats.length ? (
              <div
                className="space-y-2"
                role="radiogroup"
                aria-label={t('evaluation.selectAssistant')}
              >
                {chats.map((chat) => (
                  <label
                    key={chat.id}
                    className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-md border p-3 transition-colors ${
                      chatId === chat.id
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:bg-bg-card'
                    }`}
                  >
                    <input
                      type="radio"
                      name="evaluation-assistant"
                      value={chat.id}
                      checked={chatId === chat.id}
                      onChange={handleChatChange}
                      className="size-4 accent-primary"
                    />
                    <Bot className="size-4 shrink-0 text-text-secondary" />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {chat.name}
                    </span>
                    {chatId === chat.id && (
                      <span className="text-xs font-medium text-primary">
                        {t('evaluation.selected')}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            ) : search ? (
              <EvaluationEmpty
                title={t('evaluation.noMatchingAssistants')}
                description={t('evaluation.noMatchingAssistantsDescription')}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleClearSearch}
                  >
                    {t('evaluation.clearSearch')}
                  </Button>
                }
              />
            ) : (
              <EvaluationEmpty
                title={t('evaluation.noAssistants')}
                description={t('evaluation.noAssistantsDescription')}
                action={
                  <Button variant="outline" size="sm" asChild>
                    <Link to={Routes.Chat}>
                      {t('evaluation.createAssistant')}
                      <ChevronRight className="size-4" />
                    </Link>
                  </Button>
                }
              />
            )}
          </div>

          {hasKbMismatch && (
            <div
              className="flex items-start gap-2 rounded-md border border-state-warning/30 bg-state-warning/5 p-3 text-xs text-text-secondary"
              role="status"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-state-warning" />
              <span>{t('evaluation.kbMismatchWarning')}</span>
            </div>
          )}

          {loading && chats.length > 0 && (
            <p
              className="flex items-center gap-2 text-xs text-text-secondary"
              role="status"
            >
              <Spin size="small" />
              {t('evaluation.refreshingAssistants')}
            </p>
          )}

          <div className="space-y-2">
            <Label htmlFor="evaluation-run-name">
              {t('evaluation.runName')}
            </Label>
            <Input
              id="evaluation-run-name"
              value={name}
              onChange={handleNameChange}
              maxLength={255}
              placeholder={t('evaluation.runNamePlaceholder')}
            />
            <p className="text-xs text-text-secondary">
              {t('evaluation.runNameHint')}
            </p>
          </div>

          <div className="flex items-start justify-between gap-3 rounded-md border border-border p-3">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="evaluation-enable-judge">
                {t('evaluation.enableJudge')}
              </Label>
              <p className="text-xs text-text-secondary">
                {t('evaluation.enableJudgeHint')}
              </p>
            </div>
            <Switch
              id="evaluation-enable-judge"
              checked={enableJudge}
              onCheckedChange={setEnableJudge}
            />
          </div>

          <p className="rounded-md bg-bg-card p-3 text-xs leading-5 text-text-secondary">
            {t('evaluation.runMetricHint')}
          </p>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={hideModal}
              disabled={isPending}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                !chatId ||
                !caseCount ||
                isPending ||
                isError ||
                (loading && !chats.length)
              }
            >
              {isPending ? <Spin size="small" /> : <Play className="size-4" />}
              {isPending ? t('evaluation.starting') : t('evaluation.startRun')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
