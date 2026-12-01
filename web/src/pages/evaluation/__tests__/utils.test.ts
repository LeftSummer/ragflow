import type { IEvaluationCase } from '@/interfaces/database/evaluation';
import {
  buildEvaluationCsv,
  buildEvaluationCsvTemplate,
  formatMetricValue,
  normalizeChunkIds,
  normalizeIds,
  parseCaseMetadata,
  parseEvaluationCsv,
} from '../utils';

describe('evaluation CSV utilities', () => {
  it('parses quoted commas, escaped quotes, multiline fields and BOM headers', () => {
    const csv =
      '\uFEFFquestion,reference_answer,relevant_doc_ids,relevant_chunk_ids,case_metadata\r\n' +
      '"How do I reset, then verify?","First line\nSecond ""quoted"" line","doc-1|doc-1|doc-2","chunk-1|chunk-1|chunk-2","{""category"":""faq""}"\r\n' +
      '"问题, 包含逗号",参考答案,doc-3,chunk-3,\r\n';

    expect(parseEvaluationCsv(csv)).toEqual({
      rows: [
        {
          question: 'How do I reset, then verify?',
          reference_answer: 'First line\nSecond "quoted" line',
          relevant_doc_ids: ['doc-1', 'doc-2'],
          relevant_chunk_ids: ['chunk-1', 'chunk-2'],
          case_metadata: { category: 'faq' },
        },
        {
          question: '问题, 包含逗号',
          reference_answer: '参考答案',
          relevant_doc_ids: ['doc-3'],
          relevant_chunk_ids: ['chunk-3'],
          case_metadata: undefined,
        },
      ],
      issues: [],
    });
  });

  it('accepts Chinese headers and reports the physical row for missing questions or invalid metadata', () => {
    const result = parseEvaluationCsv(
      '问题,参考答案,相关文档ID,相关分块ID,元数据\n,答案,doc-1,chunk-1,\n有效问题,,doc-2,,\n坏元数据,,,,not-json\n',
    );

    expect(result.rows).toEqual([
      {
        question: '有效问题',
        reference_answer: undefined,
        relevant_doc_ids: ['doc-2'],
        relevant_chunk_ids: undefined,
        case_metadata: undefined,
      },
    ]);
    expect(result.issues).toEqual([
      { code: 'missingQuestion', row: 2 },
      { code: 'invalidMetadata', row: 4 },
    ]);
  });

  it('blocks files without a question column', () => {
    expect(parseEvaluationCsv('answer,chunks\nyes,chunk-1')).toEqual({
      rows: [],
      issues: [{ code: 'missingQuestionColumn' }],
    });
  });

  it('exports cases in a form that can be imported again', () => {
    const cases = [
      {
        id: 'case-1',
        dataset_id: 'dataset-1',
        question: 'Question, with comma?',
        reference_answer: 'Line one\nLine "two"',
        relevant_doc_ids: ['doc-1', 'doc-2'],
        relevant_chunk_ids: ['chunk-1', 'chunk-2'],
        case_metadata: { category: 'multi_hop', difficulty: 'hard' },
        create_time: 1,
      },
    ] satisfies IEvaluationCase[];

    const exported = buildEvaluationCsv(cases);
    expect(parseEvaluationCsv(exported)).toEqual({
      rows: [
        {
          question: cases[0].question,
          reference_answer: cases[0].reference_answer,
          relevant_doc_ids: ['doc-1', 'doc-2'],
          relevant_chunk_ids: ['chunk-1', 'chunk-2'],
          case_metadata: { category: 'multi_hop', difficulty: 'hard' },
        },
      ],
      issues: [],
    });
    expect(buildEvaluationCsvTemplate().split(/\r?\n/)[0]).toBe(
      'question,reference_answer,relevant_doc_ids,relevant_chunk_ids,case_metadata',
    );
  });

  it('normalizes id separators, validates metadata and formats metric units', () => {
    expect(normalizeChunkIds(' chunk-1, chunk-2 | chunk-1 ')).toEqual([
      'chunk-1',
      'chunk-2',
    ]);
    expect(normalizeIds(' doc-1 | doc-2 , doc-1 ')).toEqual(['doc-1', 'doc-2']);
    expect(parseCaseMetadata('{"tag":"faq"}')).toEqual({
      value: { tag: 'faq' },
      valid: true,
    });
    expect(parseCaseMetadata('[]')).toEqual({ value: undefined, valid: false });
    expect(formatMetricValue('avg_precision', 0.756)).toBe('75.6%');
    expect(formatMetricValue('avg_mrr', 0.5)).toBe('0.500');
    expect(formatMetricValue('avg_execution_time', 2.345)).toBe('2.35s');
  });
});
