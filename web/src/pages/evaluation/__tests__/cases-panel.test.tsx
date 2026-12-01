import { fireEvent, render, screen } from '@testing-library/react';
import { CasesPanel } from '../components/cases-panel';

const mockUpdateCase = jest.fn();

jest.mock('@/hooks/use-evaluation-request', () => ({
  useDeleteEvaluationCase: () => ({
    mutate: jest.fn(),
    isPending: false,
  }),
  useAddEvaluationCase: () => ({
    mutate: jest.fn(),
    isPending: false,
  }),
  useImportEvaluationCases: () => ({
    mutate: jest.fn(),
    isPending: false,
  }),
  useUpdateEvaluationCase: () => ({
    mutate: mockUpdateCase,
    isPending: false,
  }),
}));

jest.mock('@/components/ui/ragflow-pagination', () => ({
  RAGFlowPagination: ({
    current,
    pageSize,
    onChange,
  }: {
    current: number;
    pageSize: number;
    onChange?: (page: number, pageSize: number) => void;
  }) => (
    <button onClick={() => onChange?.(current + 1, pageSize)}>Next page</button>
  ),
}));

jest.mock('@/components/truncated-text', () => ({
  TruncatedText: ({ children }: { children: string }) => children,
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const cases = Array.from({ length: 11 }, (_, index) => ({
  id: `case-${index + 1}`,
  dataset_id: 'dataset-1',
  question: `Question ${index + 1}`,
  reference_answer: index === 0 ? 'Original answer' : undefined,
  relevant_doc_ids: index === 0 ? ['doc-1'] : [],
  relevant_chunk_ids: index === 0 ? ['chunk-1', 'chunk-2'] : [],
  case_metadata: index === 0 ? { category: 'faq' } : undefined,
  create_time: 1_700_000_000_000,
}));

it('shows cases page by page', () => {
  render(
    <CasesPanel
      datasetId="dataset-1"
      cases={cases}
      isLoading={false}
      isError={false}
      error={null}
      refetch={jest.fn()}
    />,
  );

  expect(screen.getByText('Question 1')).toBeInTheDocument();
  expect(screen.getByText('Question 10')).toBeInTheDocument();
  expect(screen.queryByText('Question 11')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

  expect(screen.queryByText('Question 1')).not.toBeInTheDocument();
  expect(screen.getByText('Question 11')).toBeInTheDocument();
});

it('opens an existing case for editing and saves changes', () => {
  mockUpdateCase.mockReset();
  render(
    <CasesPanel
      datasetId="dataset-1"
      cases={cases}
      isLoading={false}
      isError={false}
      error={null}
      refetch={jest.fn()}
    />,
  );

  fireEvent.click(
    screen.getAllByRole('button', { name: 'evaluation.editCaseNamed' })[0],
  );

  expect(screen.getByText('evaluation.editCase')).toBeInTheDocument();
  expect(
    screen.getByPlaceholderText('evaluation.questionPlaceholder'),
  ).toHaveValue('Question 1');
  expect(
    screen.getByPlaceholderText('evaluation.referenceAnswerPlaceholder'),
  ).toHaveValue('Original answer');
  expect(
    screen.getByPlaceholderText('evaluation.docIdsPlaceholder'),
  ).toHaveValue('doc-1');
  expect(
    screen.getByPlaceholderText('evaluation.chunkIdsPlaceholder'),
  ).toHaveValue('chunk-1, chunk-2');
  expect(
    screen.getByPlaceholderText('evaluation.caseMetadataPlaceholder'),
  ).toHaveValue('{"category":"faq"}');

  fireEvent.change(
    screen.getByPlaceholderText('evaluation.questionPlaceholder'),
    {
      target: { value: 'Updated question' },
    },
  );
  fireEvent.change(
    screen.getByPlaceholderText('evaluation.docIdsPlaceholder'),
    {
      target: { value: 'doc-2, doc-3' },
    },
  );
  fireEvent.change(
    screen.getByPlaceholderText('evaluation.caseMetadataPlaceholder'),
    {
      target: { value: '{"category":"multi_hop"}' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

  expect(mockUpdateCase).toHaveBeenCalledWith(
    expect.objectContaining({
      caseId: 'case-1',
      question: 'Updated question',
      reference_answer: 'Original answer',
      relevant_doc_ids: ['doc-2', 'doc-3'],
      relevant_chunk_ids: ['chunk-1', 'chunk-2'],
      case_metadata: { category: 'multi_hop' },
    }),
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
});
