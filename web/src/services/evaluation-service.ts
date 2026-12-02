import api from '@/utils/api';
import { registerNextServer } from '@/utils/register-server';

type DatasetIdParam = string | { datasetId: string };
type RunIdParam = string | { runId: string };

const datasetIdFrom = (param: DatasetIdParam) =>
  typeof param === 'string' ? param : param.datasetId;

const runIdFrom = (param: RunIdParam) =>
  typeof param === 'string' ? param : param.runId;

const methods = {
  listEvaluationDatasets: {
    url: api.listEvaluationDatasets,
    method: 'get',
  },
  createEvaluationDataset: {
    url: api.createEvaluationDataset,
    method: 'post',
  },
  getEvaluationDataset: {
    url: (param: DatasetIdParam) =>
      api.getEvaluationDataset(datasetIdFrom(param)),
    method: 'get',
  },
  updateEvaluationDataset: {
    url: (param: DatasetIdParam) =>
      api.updateEvaluationDataset(datasetIdFrom(param)),
    method: 'put',
  },
  deleteEvaluationDataset: {
    url: (param: DatasetIdParam) =>
      api.deleteEvaluationDataset(datasetIdFrom(param)),
    method: 'delete',
  },
  listEvaluationCases: {
    url: (param: DatasetIdParam) =>
      api.listEvaluationCases(datasetIdFrom(param)),
    method: 'get',
  },
  addEvaluationCase: {
    url: (param: { datasetId: string }) =>
      api.addEvaluationCase(param.datasetId),
    method: 'post',
  },
  importEvaluationCases: {
    url: (param: { datasetId: string }) =>
      api.importEvaluationCases(param.datasetId),
    method: 'post',
  },
  getEvaluationReferences: {
    url: (param: { datasetId: string }) =>
      api.evaluationReferences(param.datasetId),
    method: 'get',
  },
  updateEvaluationCase: {
    url: (param: { datasetId: string; caseId: string }) =>
      api.updateEvaluationCase(param.datasetId, param.caseId),
    method: 'put',
  },
  deleteEvaluationCase: {
    url: (param: { datasetId: string; caseId: string }) =>
      api.deleteEvaluationCase(param.datasetId, param.caseId),
    method: 'delete',
  },
  listEvaluationRuns: {
    url: (param: DatasetIdParam) =>
      api.listEvaluationRuns(datasetIdFrom(param)),
    method: 'get',
  },
  startEvaluationRun: {
    url: (param: { datasetId: string }) =>
      api.startEvaluationRun(param.datasetId),
    method: 'post',
  },
  getEvaluationRun: {
    url: (param: RunIdParam) => api.getEvaluationRun(runIdFrom(param)),
    method: 'get',
  },
  cancelEvaluationRun: {
    url: (param: RunIdParam) => api.cancelEvaluationRun(runIdFrom(param)),
    method: 'post',
  },
  deleteEvaluationRun: {
    url: (param: RunIdParam) => api.deleteEvaluationRun(runIdFrom(param)),
    method: 'delete',
  },
  getEvaluationRunResults: {
    url: (param: RunIdParam) => api.getEvaluationRunResults(runIdFrom(param)),
    method: 'get',
  },
  getEvaluationRecommendations: {
    url: (param: RunIdParam) =>
      api.getEvaluationRecommendations(runIdFrom(param)),
    method: 'get',
  },
  judgeEvaluationRun: {
    url: (param: RunIdParam) => api.judgeEvaluationRun(runIdFrom(param)),
    method: 'post',
  },
} as const;

const evaluationService = registerNextServer<keyof typeof methods>(methods);

export default evaluationService;
