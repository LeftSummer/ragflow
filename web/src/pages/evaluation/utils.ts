import type { IEvaluationCase } from '@/interfaces/database/evaluation';
import Papa from 'papaparse';

export type EvaluationImportRow = {
  question: string;
  reference_answer?: string;
  relevant_doc_ids?: string[];
  relevant_chunk_ids?: string[];
  case_metadata?: Record<string, unknown>;
};

export type EvaluationCsvIssue = {
  code:
    | 'missingQuestionColumn'
    | 'missingQuestion'
    | 'invalidRow'
    | 'invalidMetadata';
  row?: number;
};

const HeaderAliases: Record<string, string> = {
  question: 'question',
  问题: 'question',
  reference_answer: 'reference_answer',
  referenceanswer: 'reference_answer',
  参考答案: 'reference_answer',
  relevant_doc_ids: 'relevant_doc_ids',
  relevantdocids: 'relevant_doc_ids',
  相关文档id: 'relevant_doc_ids',
  relevant_chunk_ids: 'relevant_chunk_ids',
  relevantchunkids: 'relevant_chunk_ids',
  相关分块id: 'relevant_chunk_ids',
  case_metadata: 'case_metadata',
  casemetadata: 'case_metadata',
  metadata: 'case_metadata',
  元数据: 'case_metadata',
};

const normalizeHeader = (header: string) => {
  const normalized = header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return HeaderAliases[normalized] ?? normalized;
};

export const normalizeIds = (value?: string) => {
  if (!value) return undefined;
  const ids = Array.from(
    new Set(
      value
        .split(/[|,]/)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  );
  return ids.length ? ids : undefined;
};

export const normalizeChunkIds = normalizeIds;

export const shortId = (id: string) =>
  id.length > 8 ? `${id.slice(0, 8)}…` : id;

export const previewChunkContent = (content: string) =>
  content.replace(/\s+/g, ' ').trim().slice(0, 40);

export const parseCaseMetadata = (
  value?: string,
): { value?: Record<string, unknown>; valid: boolean } => {
  const trimmed = value?.trim();
  if (!trimmed) return { value: undefined, valid: true };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return { value: undefined, valid: false };
    }
    const record = parsed as Record<string, unknown>;
    return {
      value: Object.keys(record).length > 0 ? record : undefined,
      valid: true,
    };
  } catch {
    return { value: undefined, valid: false };
  }
};

export const formatCaseMetadata = (metadata?: Record<string, unknown>) => {
  if (!metadata || Object.keys(metadata).length === 0) return '';
  return JSON.stringify(metadata);
};

export function parseEvaluationCsv(text: string): {
  rows: EvaluationImportRow[];
  issues: EvaluationCsvIssue[];
} {
  const result = Papa.parse<Record<string, string>>(
    text.replace(/^\uFEFF/, ''),
    {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: normalizeHeader,
    },
  );
  const issues: EvaluationCsvIssue[] = result.errors.map((error) => ({
    code: 'invalidRow',
    row: error.row === undefined ? undefined : error.row + 2,
  }));

  if (!result.meta.fields?.includes('question')) {
    return {
      rows: [],
      issues: [{ code: 'missingQuestionColumn' }, ...issues],
    };
  }

  const rows: EvaluationImportRow[] = [];
  result.data.forEach((row, index) => {
    const question = row.question?.trim();
    if (!question) {
      issues.push({ code: 'missingQuestion', row: index + 2 });
      return;
    }
    const parsedMetadata = parseCaseMetadata(row.case_metadata);
    if (!parsedMetadata.valid) {
      issues.push({ code: 'invalidMetadata', row: index + 2 });
      return;
    }
    rows.push({
      question,
      reference_answer: row.reference_answer?.trim() || undefined,
      relevant_doc_ids: normalizeIds(row.relevant_doc_ids),
      relevant_chunk_ids: normalizeIds(row.relevant_chunk_ids),
      case_metadata: parsedMetadata.value,
    });
  });

  if (!rows.length && !issues.length) {
    issues.push({ code: 'missingQuestion' });
  }

  return { rows, issues };
}

export function buildEvaluationCsv(cases: IEvaluationCase[]) {
  return Papa.unparse(
    cases.map((item) => ({
      question: item.question,
      reference_answer: item.reference_answer ?? '',
      relevant_doc_ids: item.relevant_doc_ids?.join('|') ?? '',
      relevant_chunk_ids: item.relevant_chunk_ids?.join('|') ?? '',
      case_metadata: formatCaseMetadata(item.case_metadata),
    })),
  );
}

export function buildEvaluationCsvTemplate() {
  return Papa.unparse([
    {
      question: 'Example question?',
      reference_answer: 'Example reference answer',
      relevant_doc_ids: 'doc-1|doc-2',
      relevant_chunk_ids: 'chunk-1|chunk-2',
      case_metadata: '{"category":"faq"}',
    },
  ]);
}

export const RetrievalMetricKeys = [
  'avg_precision',
  'avg_recall',
  'avg_f1_score',
  'avg_hit_rate',
  'avg_mrr',
] as const;

export const JudgeMetricKeys = [
  'avg_faithfulness',
  'avg_answer_relevancy',
] as const;

const MetricLabelKeys: Record<string, string> = {
  avg_precision: 'precision',
  avg_recall: 'recall',
  avg_f1_score: 'f1Score',
  avg_hit_rate: 'hitRate',
  avg_mrr: 'mrr',
  avg_execution_time: 'executionTime',
  avg_faithfulness: 'faithfulness',
  avg_answer_relevancy: 'answerRelevancy',
  precision: 'precision',
  recall: 'recall',
  f1_score: 'f1Score',
  hit_rate: 'hitRate',
  mrr: 'mrr',
  faithfulness: 'faithfulness',
  answer_relevancy: 'answerRelevancy',
  answer_length: 'answerLength',
  has_answer: 'hasAnswer',
  total_cases: 'totalCases',
  total_tokens: 'totalTokens',
  prompt_tokens: 'promptTokens',
  completion_tokens: 'completionTokens',
  judge_total_tokens: 'judgeTokens',
  judge_prompt_tokens: 'judgeTokens',
  judge_completion_tokens: 'judgeTokens',
};

const PercentageMetricKeys = new Set([
  'avg_precision',
  'avg_recall',
  'avg_f1_score',
  'avg_hit_rate',
  'avg_faithfulness',
  'avg_answer_relevancy',
  'precision',
  'recall',
  'f1_score',
  'hit_rate',
  'faithfulness',
  'answer_relevancy',
]);

export const metricLabelKey = (key: string) =>
  MetricLabelKeys[key] ?? key.replace(/^avg_/, '').replaceAll('_', ' ');

export const formatMetricValue = (key: string, value: number | string) => {
  if (typeof value !== 'number') return String(value);
  if (PercentageMetricKeys.has(key)) return `${(value * 100).toFixed(1)}%`;
  if (key.includes('execution_time')) return `${value.toFixed(2)}s`;
  if (key === 'mrr' || key === 'avg_mrr') return value.toFixed(3);
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(3);
};

export const recommendationIssueKey = (issue: string) => {
  const keys: Record<string, string> = {
    'Low Precision': 'lowPrecision',
    'Low Recall': 'lowRecall',
    'Slow Response Time': 'slowResponseTime',
  };
  return keys[issue];
};

export const recommendationDescriptionKey = (description: string) => {
  const keys: Record<string, string> = {
    'System is retrieving many irrelevant chunks': 'manyIrrelevantChunks',
    'System is missing relevant chunks': 'missingRelevantChunks',
  };
  return keys[description];
};

export const recommendationSuggestionKey = (suggestion: string) => {
  const keys: Record<string, string> = {
    'Increase similarity_threshold to filter out less relevant chunks':
      'increaseSimilarityThreshold',
    'Enable reranking to improve chunk ordering': 'enableReranking',
    'Reduce top_k to return fewer chunks': 'reduceTopK',
    'Increase top_k to retrieve more chunks': 'increaseTopK',
    'Lower similarity_threshold to be more inclusive':
      'lowerSimilarityThreshold',
    'Enable hybrid search (keyword + semantic)': 'enableHybridSearch',
    'Check chunk size - may be too large or too small': 'checkChunkSize',
    'Optimize embedding model selection': 'optimizeEmbeddingModel',
    'Consider caching frequently asked questions': 'cacheFrequentQuestions',
  };
  return keys[suggestion];
};
