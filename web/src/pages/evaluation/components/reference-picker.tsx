import { TruncatedText } from '@/components/truncated-text';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SearchInput } from '@/components/ui/input';
import { Spin } from '@/components/ui/spin';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import { IChunk } from '@/interfaces/database/dataset';
import { IDocumentInfo } from '@/interfaces/database/document';
import { useFetchKnowledgeList } from '@/hooks/use-knowledge-request';
import kbService, { listDocument } from '@/services/knowledge-service';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

type ReferenceKind = 'documents' | 'chunks';

type Props = {
  kind: ReferenceKind;
  kbIds: string[];
  onClose: () => void;
  onAdd: (ids: string[]) => void;
};

const PickerPageSize = 20;
const KbOptionPageSize = 100;

// Radix renders Checkbox as a button, so picker rows cannot be buttons
// themselves; keep them keyboard operable as role=button divs.
function rowKeyDown(handler: () => void) {
  return (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handler();
    }
  };
}

export const ReferencePickerKeys = {
  documents: (kbId: string, page: number, keywords: string) =>
    ['evaluationPickerDocuments', kbId, page, keywords] as const,
  chunks: (kbId: string, docId: string, page: number, keywords: string) =>
    ['evaluationPickerChunks', kbId, docId, page, keywords] as const,
};

function usePickerDocuments(kbId: string, page: number, keywords: string) {
  return useQuery({
    queryKey: ReferencePickerKeys.documents(kbId, page, keywords),
    enabled: !!kbId,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data: response } = await listDocument({
        id: kbId,
        page,
        page_size: PickerPageSize,
        keywords,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { docs: IDocumentInfo[]; total: number };
    },
  });
}

function usePickerChunks(
  kbId: string,
  docId: string | undefined,
  page: number,
  keywords: string,
) {
  return useQuery({
    queryKey: ReferencePickerKeys.chunks(kbId, docId ?? '', page, keywords),
    enabled: !!kbId && !!docId,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data: response } = await kbService.chunkList({
        kb_id: kbId,
        doc_id: docId,
        page,
        size: PickerPageSize,
        keywords,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { chunks: IChunk[]; total: number };
    },
  });
}

function PickerPagination({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const { t } = useTranslation();
  const pageCount = Math.max(1, Math.ceil(total / PickerPageSize));
  if (pageCount <= 1) return null;
  const handlePrevious = () => onChange(Math.max(1, page - 1));
  const handleNext = () => onChange(Math.min(pageCount, page + 1));
  return (
    <div className="flex items-center justify-end gap-2 text-xs text-text-secondary">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handlePrevious}
        disabled={page <= 1}
      >
        {t('common.previousPage')}
      </Button>
      <span>
        {page} / {pageCount}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleNext}
        disabled={page >= pageCount}
      >
        {t('common.nextPage')}
      </Button>
    </div>
  );
}

export function ReferencePicker({ kind, kbIds, onClose, onAdd }: Props) {
  const { t } = useTranslation();
  const [kbId, setKbId] = useState(kbIds[0] ?? '');
  const [docId, setDocId] = useState<string>();
  const [documentPage, setDocumentPage] = useState(1);
  const [documentKeywords, setDocumentKeywords] = useState('');
  const [chunkPage, setChunkPage] = useState(1);
  const [chunkKeywords, setChunkKeywords] = useState('');
  const [selectedDocuments, setSelectedDocuments] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedChunks, setSelectedChunks] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedChunkId, setExpandedChunkId] = useState<string>();

  const { list: kbs } = useFetchKnowledgeList(false, '', KbOptionPageSize);
  const kbOptions = useMemo(
    () =>
      kbIds
        .map((id) => ({
          id,
          name: kbs.find((kb) => kb.id === id)?.name ?? id,
        }))
        .filter((kb) => Boolean(kb.id)),
    [kbIds, kbs],
  );
  const activeKbId = kbId || kbOptions[0]?.id || '';

  const {
    data: documentsData,
    isFetching: documentsLoading,
    isError: documentsError,
  } = usePickerDocuments(activeKbId, documentPage, documentKeywords);
  const {
    data: chunksData,
    isFetching: chunksLoading,
    isError: chunksError,
  } = usePickerChunks(activeKbId, docId, chunkPage, chunkKeywords);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) onClose();
    },
    [onClose],
  );

  const handleKbChange = useCallback((nextKbId: string) => {
    setKbId(nextKbId);
    setDocId(undefined);
    setDocumentPage(1);
    setChunkPage(1);
  }, []);

  const handleDocumentKeywordsChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setDocumentKeywords(event.target.value);
      setDocumentPage(1);
    },
    [],
  );

  const handleChunkKeywordsChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setChunkKeywords(event.target.value);
      setChunkPage(1);
      setExpandedChunkId(undefined);
    },
    [],
  );

  const handleToggleDocument = useCallback((id: string) => {
    setSelectedDocuments((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleChunk = useCallback((id: string) => {
    setSelectedChunks((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleFocusDocument = useCallback((id: string) => {
    setDocId(id);
    setChunkPage(1);
    setChunkKeywords('');
    setExpandedChunkId(undefined);
  }, []);

  const handleToggleChunkExpand = useCallback(
    (id: string) => (event: React.MouseEvent) => {
      event.stopPropagation();
      setExpandedChunkId((current) => (current === id ? undefined : id));
    },
    [],
  );

  const selectedCount =
    kind === 'documents' ? selectedDocuments.size : selectedChunks.size;

  const handleConfirm = useCallback(() => {
    onAdd(
      kind === 'documents'
        ? Array.from(selectedDocuments)
        : Array.from(selectedChunks),
    );
  }, [kind, onAdd, selectedChunks, selectedDocuments]);

  const documents = documentsData?.docs ?? [];
  const chunks = chunksData?.chunks ?? [];

  const renderDocumentsPane = () => {
    if (documentsError) {
      return (
        <p className="p-4 text-sm text-state-error">
          {t('evaluation.loadFailed')}
        </p>
      );
    }
    if (documentsLoading && !documents.length) {
      return (
        <div className="flex items-center justify-center gap-2 p-8 text-sm text-text-secondary">
          <Spin size="small" />
          {t('evaluation.loadingDocuments')}
        </div>
      );
    }
    if (!documents.length) {
      return (
        <p className="p-8 text-center text-sm text-text-secondary">
          {documentKeywords
            ? t('evaluation.noMatchingDocuments')
            : t('evaluation.noDocuments')}
        </p>
      );
    }
    const rowClassName =
      'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-bg-card';
    return (
      <div className="flex flex-col">
        {documents.map((document) => {
          const active = kind === 'chunks' && docId === document.id;
          const checked = selectedDocuments.has(document.id);
          const handleRowClick =
            kind === 'documents'
              ? () => handleToggleDocument(document.id)
              : () => handleFocusDocument(document.id);
          return (
            <div
              key={document.id}
              role="button"
              tabIndex={0}
              className={`${rowClassName} ${active ? 'bg-bg-card' : ''}`}
              onClick={handleRowClick}
              onKeyDown={rowKeyDown(handleRowClick)}
            >
              {kind === 'documents' && (
                <Checkbox
                  checked={checked}
                  className="pointer-events-none"
                  aria-hidden
                />
              )}
              <TruncatedText
                className="min-w-0 flex-1 truncate"
                tooltip={document.name}
              >
                {document.name}
              </TruncatedText>
              <span className="shrink-0 text-xs text-text-secondary">
                {t('evaluation.chunkIdsValue', {
                  count: document.chunk_count ?? 0,
                })}
              </span>
            </div>
          );
        })}
      </div>
    );
  };

  const renderChunksPane = () => {
    if (!docId) {
      return (
        <p className="p-8 text-center text-sm text-text-secondary">
          {t('evaluation.selectDocumentFirst')}
        </p>
      );
    }
    if (chunksError) {
      return (
        <p className="p-4 text-sm text-state-error">
          {t('evaluation.loadFailed')}
        </p>
      );
    }
    if (chunksLoading && !chunks.length) {
      return (
        <div className="flex items-center justify-center gap-2 p-8 text-sm text-text-secondary">
          <Spin size="small" />
          {t('evaluation.loadingChunks')}
        </div>
      );
    }
    if (!chunks.length) {
      return (
        <p className="p-8 text-center text-sm text-text-secondary">
          {chunkKeywords
            ? t('evaluation.noMatchingChunks')
            : t('evaluation.noChunks')}
        </p>
      );
    }
    return (
      <div className="flex flex-col">
        {chunks.map((chunk) => {
          const checked = selectedChunks.has(chunk.chunk_id);
          const handleRowClick = () => handleToggleChunk(chunk.chunk_id);
          const content = chunk.content_with_weight || '';
          const expanded = expandedChunkId === chunk.chunk_id;
          return (
            <div
              key={chunk.chunk_id}
              role="button"
              tabIndex={0}
              className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-bg-card"
              onClick={handleRowClick}
              onKeyDown={rowKeyDown(handleRowClick)}
            >
              <Checkbox
                checked={checked}
                className="pointer-events-none mt-0.5"
                aria-hidden
              />
              <div
                className={
                  expanded
                    ? 'max-h-48 min-w-0 flex-1 overflow-y-auto break-words text-xs leading-5 text-text-secondary'
                    : 'line-clamp-3 min-w-0 flex-1 break-words text-xs leading-5 text-text-secondary'
                }
              >
                {content || chunk.chunk_id}
              </div>
              <button
                type="button"
                aria-label={t(
                  expanded
                    ? 'evaluation.collapseChunk'
                    : 'evaluation.expandChunk',
                )}
                onClick={handleToggleChunkExpand(chunk.chunk_id)}
                className="shrink-0 rounded p-1 text-text-secondary hover:bg-border-button"
              >
                <ChevronDown
                  className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
                />
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92dvh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {kind === 'documents'
              ? t('evaluation.pickDocuments')
              : t('evaluation.pickChunks')}
          </DialogTitle>
          <DialogDescription>
            {kind === 'documents'
              ? t('evaluation.pickDocumentsDescription')
              : t('evaluation.pickChunksDescription')}
          </DialogDescription>
        </DialogHeader>
        {kbOptions.length > 1 && (
          <SelectWithSearch
            triggerClassName="w-64 justify-between"
            value={activeKbId}
            onChange={handleKbChange}
            options={kbOptions.map((kb) => ({
              label: kb.name,
              value: kb.id,
            }))}
          />
        )}
        <div
          className={
            kind === 'chunks'
              ? 'grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2'
              : 'flex min-w-0 flex-col gap-2'
          }
        >
          <div className="flex min-w-0 flex-col gap-2">
            <SearchInput
              aria-label={t('evaluation.searchDocuments')}
              value={documentKeywords}
              onChange={handleDocumentKeywordsChange}
              placeholder={t('evaluation.searchDocuments')}
            />
            <div className="h-[26rem] overflow-y-auto rounded-md border border-border">
              {renderDocumentsPane()}
            </div>
            <PickerPagination
              page={documentPage}
              total={documentsData?.total ?? 0}
              onChange={setDocumentPage}
            />
          </div>
          {kind === 'chunks' && (
            <div className="flex min-w-0 flex-col gap-2">
              <SearchInput
                aria-label={t('evaluation.searchChunks')}
                value={chunkKeywords}
                onChange={handleChunkKeywordsChange}
                placeholder={t('evaluation.searchChunks')}
                disabled={!docId}
              />
              <div className="h-[26rem] overflow-y-auto rounded-md border border-border">
                {renderChunksPane()}
              </div>
              <PickerPagination
                page={chunkPage}
                total={chunksData?.total ?? 0}
                onChange={(page) => {
                  setChunkPage(page);
                  setExpandedChunkId(undefined);
                }}
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            onClick={handleConfirm}
            disabled={!selectedCount}
          >
            {t('evaluation.addSelected', { count: selectedCount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
