import message from '@/components/ui/message';
import type { IDialog } from '@/interfaces/database/chat';
import {
  IEvaluationCase,
  IEvaluationDataset,
  IEvaluationRecommendation,
  IEvaluationReferenceChunk,
  IEvaluationReferenceDocument,
  IEvaluationReferences,
  IEvaluationResult,
  IEvaluationRun,
} from '@/interfaces/database/evaluation';
import evaluationService from '@/services/evaluation-service';
import chatService from '@/services/next-chat-service';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

export const EvaluationKeys = {
  Datasets: (page: number, pageSize: number, keywords = '') =>
    ['evaluationDatasets', page, pageSize, keywords] as const,
  DatasetsAll: () => ['evaluationDatasets'] as const,
  Dataset: (datasetId?: string) => ['evaluationDataset', datasetId] as const,
  Cases: (datasetId?: string) => ['evaluationCases', datasetId] as const,
  Runs: (datasetId?: string) => ['evaluationRuns', datasetId] as const,
  Results: (runId?: string) => ['evaluationResults', runId] as const,
  Recommendations: (runId?: string) =>
    ['evaluationRecommendations', runId] as const,
  Assistants: (keywords = '') => ['evaluationAssistants', keywords] as const,
  References: (datasetId?: string, docKey = '', chunkKey = '') =>
    ['evaluationReferences', datasetId, docKey, chunkKey] as const,
};

const EmptyReferenceDocuments: Record<string, IEvaluationReferenceDocument> =
  {};
const EmptyReferenceChunks: Record<string, IEvaluationReferenceChunk> = {};

const buildEvaluationIdKey = (ids?: string[]) =>
  ids && ids.length ? Array.from(new Set(ids)).sort().join(',') : '';

// Maps stored ground-truth ids to names/content previews for the case editor
// and the cases table. Ids the backend cannot resolve (deleted, or outside the
// dataset's knowledge bases) are simply absent; callers fall back to the raw id.
export const useResolveEvaluationReferences = (
  datasetId?: string,
  docIds?: string[],
  chunkIds?: string[],
) => {
  const docKey = buildEvaluationIdKey(docIds);
  const chunkKey = buildEvaluationIdKey(chunkIds);
  const { data, isLoading } = useQuery({
    queryKey: EvaluationKeys.References(datasetId, docKey, chunkKey),
    enabled: !!datasetId && Boolean(docKey || chunkKey),
    queryFn: async () => {
      const { data: response } =
        await evaluationService.getEvaluationReferences(
          {
            datasetId,
            params: {
              doc_ids: docKey || undefined,
              chunk_ids: chunkKey || undefined,
            },
          },
          true,
        );
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      const refs: IEvaluationReferences = response.data;
      return {
        documents: Object.fromEntries(
          refs.documents.map((document) => [document.id, document]),
        ),
        chunks: Object.fromEntries(
          refs.chunks.map((chunk) => [chunk.id, chunk]),
        ),
      };
    },
  });
  return {
    documents: data?.documents ?? EmptyReferenceDocuments,
    chunks: data?.chunks ?? EmptyReferenceChunks,
    loading: isLoading,
  };
};

export const useFetchEvaluationAssistants = (keywords = '', enabled = true) => {
  return useQuery({
    queryKey: EvaluationKeys.Assistants(keywords),
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data: response } = await chatService.listChats(
        {
          params: { keywords, page: 1, page_size: 100 },
        },
        true,
      );
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { chats: IDialog[]; total: number };
    },
  });
};

export const useFetchEvaluationDatasets = (
  page = 1,
  pageSize = 20,
  keywords = '',
) => {
  return useQuery({
    queryKey: EvaluationKeys.Datasets(page, pageSize, keywords),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data: response } = await evaluationService.listEvaluationDatasets(
        {
          params: { page, page_size: pageSize, keywords },
        },
        true,
      );
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { total: number; datasets: IEvaluationDataset[] };
    },
  });
};

export const useFetchEvaluationDataset = (datasetId?: string) => {
  return useQuery({
    queryKey: EvaluationKeys.Dataset(datasetId),
    enabled: !!datasetId,
    queryFn: async () => {
      const { data: response } =
        await evaluationService.getEvaluationDataset(datasetId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as IEvaluationDataset;
    },
  });
};

export const useCreateEvaluationDataset = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      name: string;
      description?: string;
      kb_ids: string[];
    }) => {
      const { data: response } =
        await evaluationService.createEvaluationDataset(body);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { id: string };
    },
    onSuccess: () => {
      message.success(t('message.created'));
      queryClient.invalidateQueries({ queryKey: EvaluationKeys.DatasetsAll() });
    },
  });
};

export const useUpdateEvaluationDataset = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      name?: string;
      description?: string;
      kb_ids?: string[];
    }) => {
      const { data: response } =
        await evaluationService.updateEvaluationDataset({
          datasetId,
          ...body,
        });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as IEvaluationDataset;
    },
    onSuccess: () => {
      message.success(t('message.updated'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Dataset(datasetId),
      });
      queryClient.invalidateQueries({ queryKey: EvaluationKeys.DatasetsAll() });
    },
  });
};

export const useDeleteEvaluationDataset = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (datasetId: string) => {
      const { data: response } =
        await evaluationService.deleteEvaluationDataset(datasetId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: () => {
      message.success(t('message.deleted'));
      queryClient.invalidateQueries({ queryKey: EvaluationKeys.DatasetsAll() });
    },
  });
};

export const useFetchEvaluationCases = (datasetId?: string) => {
  return useQuery({
    queryKey: EvaluationKeys.Cases(datasetId),
    enabled: !!datasetId,
    queryFn: async () => {
      const { data: response } =
        await evaluationService.listEvaluationCases(datasetId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { cases: IEvaluationCase[]; total: number };
    },
  });
};

export const useAddEvaluationCase = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      question: string;
      reference_answer?: string;
      relevant_doc_ids?: string[];
      relevant_chunk_ids?: string[];
      case_metadata?: Record<string, unknown>;
    }) => {
      const { data: response } = await evaluationService.addEvaluationCase({
        datasetId,
        ...body,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: () => {
      message.success(t('message.created'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Cases(datasetId),
      });
    },
  });
};

export const useUpdateEvaluationCase = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      caseId: string;
      question: string;
      reference_answer?: string;
      relevant_doc_ids?: string[];
      relevant_chunk_ids?: string[];
      case_metadata?: Record<string, unknown>;
    }) => {
      const { data: response } = await evaluationService.updateEvaluationCase({
        datasetId,
        ...body,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: () => {
      message.success(t('message.updated'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Cases(datasetId),
      });
    },
  });
};

export const useDeleteEvaluationCase = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (caseId: string) => {
      const { data: response } = await evaluationService.deleteEvaluationCase({
        datasetId,
        caseId,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: () => {
      message.success(t('message.deleted'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Cases(datasetId),
      });
    },
  });
};

export const useImportEvaluationCases = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      cases: Array<{
        question: string;
        reference_answer?: string;
        relevant_doc_ids?: string[];
        relevant_chunk_ids?: string[];
        case_metadata?: Record<string, unknown>;
      }>,
    ) => {
      const { data: response } = await evaluationService.importEvaluationCases({
        datasetId,
        cases,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { success_count: number; failure_count: number };
    },
    onSuccess: (data: { success_count: number; failure_count: number }) => {
      if (data.failure_count > 0) {
        message.warning(
          t('evaluation.importPartial', {
            count: data.success_count,
            failed: data.failure_count,
          }),
        );
      } else {
        message.success(
          t('evaluation.importSuccess', {
            count: data.success_count,
          }),
        );
      }
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Cases(datasetId),
      });
    },
  });
};

export const useFetchEvaluationRuns = (datasetId?: string) => {
  return useQuery({
    queryKey: EvaluationKeys.Runs(datasetId),
    enabled: !!datasetId,
    refetchInterval: (query: {
      state: { data?: { runs?: IEvaluationRun[] } };
    }) => {
      const runs = query.state.data?.runs;
      if (runs?.some((r) => r.status === 'RUNNING' || r.status === 'PENDING')) {
        return 3000;
      }
      return false;
    },
    queryFn: async () => {
      const { data: response } =
        await evaluationService.listEvaluationRuns(datasetId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { runs: IEvaluationRun[]; total: number };
    },
  });
};

export const useStartEvaluationRun = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      dialog_id: string;
      name?: string;
      enable_judge?: boolean;
      judge_model?: string;
    }) => {
      const { data: response } = await evaluationService.startEvaluationRun({
        datasetId,
        dialog_id: body.dialog_id,
        name: body.name,
        enable_judge: body.enable_judge,
        judge_model: body.judge_model,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { id: string };
    },
    onSuccess: () => {
      message.success(t('evaluation.runStarted'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Runs(datasetId),
      });
    },
  });
};

export const useJudgeEvaluationRun = (datasetId: string, runId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { model?: string; force?: boolean }) => {
      const { data: response } = await evaluationService.judgeEvaluationRun({
        runId,
        ...body,
      });
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as { run: IEvaluationRun; judged: number };
    },
    onSuccess: (result) => {
      message.success(t('evaluation.judgeFinished', { count: result.judged }));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Runs(datasetId),
      });
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Results(runId),
      });
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Recommendations(runId),
      });
    },
  });
};

export const useCancelEvaluationRun = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string) => {
      const { data: response } =
        await evaluationService.cancelEvaluationRun(runId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: (_data, runId) => {
      message.success(t('evaluation.runCancelled'));
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Runs(datasetId),
      });
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Results(runId),
      });
    },
  });
};

export const useDeleteEvaluationRun = (datasetId: string) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string) => {
      const { data: response } =
        await evaluationService.deleteEvaluationRun(runId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
    },
    onSuccess: (_data, runId) => {
      message.success(t('message.deleted'));
      queryClient.removeQueries({
        queryKey: EvaluationKeys.Results(runId),
      });
      queryClient.removeQueries({
        queryKey: EvaluationKeys.Recommendations(runId),
      });
      queryClient.invalidateQueries({
        queryKey: EvaluationKeys.Runs(datasetId),
      });
    },
  });
};

export const useFetchEvaluationRunResults = (
  runId?: string,
  runStatus?: string,
) => {
  return useQuery({
    queryKey: EvaluationKeys.Results(runId),
    enabled: !!runId,
    refetchInterval:
      runStatus === 'RUNNING' || runStatus === 'PENDING' ? 3000 : false,
    queryFn: async () => {
      const { data: response } =
        await evaluationService.getEvaluationRunResults(runId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as {
        run: IEvaluationRun;
        results: IEvaluationResult[];
        total?: number;
      };
    },
  });
};

export const useFetchEvaluationRecommendations = (
  runId?: string,
  runStatus?: string,
) => {
  return useQuery({
    queryKey: EvaluationKeys.Recommendations(runId),
    enabled: !!runId && runStatus === 'COMPLETED',
    queryFn: async () => {
      const { data: response } =
        await evaluationService.getEvaluationRecommendations(runId);
      if (response.code !== 0) {
        throw new Error(response.message);
      }
      return response.data as {
        recommendations: IEvaluationRecommendation[];
      };
    },
  });
};
