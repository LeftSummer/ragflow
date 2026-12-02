import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { CasesPanel } from '../components/cases-panel';

const mockUpdateCase = jest.fn();
const mockListDocument = jest.fn();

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
  useFetchEvaluationDataset: () => ({ data: { kb_ids: ['kb-1'] } }),
  useResolveEvaluationReferences: () => ({
    documents: {
      'doc-1': { id: 'doc-1', name: 'Alpha manual.pdf', kb_id: 'kb-1' },
    },
    chunks: {
      'chunk-1': {
        id: 'chunk-1',
        content: 'Chunk one body text',
        document_id: 'doc-1',
        document_name: 'Alpha manual.pdf',
      },
    },
    loading: false,
  }),
}));

jest.mock('@/hooks/use-knowledge-request', () => ({
  useFetchKnowledgeList: () => ({
    list: [{ id: 'kb-1', name: 'KB one' }],
    loading: false,
  }),
}));

jest.mock('@/services/knowledge-service', () => ({
  __esModule: true,
  default: {
    chunkList: jest.fn().mockResolvedValue({
      data: { code: 0, data: { chunks: [], total: 0 } },
    }),
  },
  listDocument: (params: unknown) => mockListDocument(params),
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

const renderPanel = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CasesPanel
        datasetId="dataset-1"
        cases={cases}
        isLoading={false}
        isError={false}
        error={null}
        refetch={jest.fn()}
      />
    </QueryClientProvider>,
  );
};

it('shows cases page by page', () => {
  renderPanel();

  expect(screen.getByText('Question 1')).toBeInTheDocument();
  expect(screen.getByText('Question 10')).toBeInTheDocument();
  expect(screen.queryByText('Question 11')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

  expect(screen.queryByText('Question 1')).not.toBeInTheDocument();
  expect(screen.getByText('Question 11')).toBeInTheDocument();
});

it('shows the resolved document name in the cases table', () => {
  renderPanel();

  // The first row renders the readable name instead of the raw doc-1 id.
  expect(screen.getAllByText('Alpha manual.pdf').length).toBeGreaterThan(0);
  expect(
    screen.queryByText('88b17c7a000000000000000000000001'),
  ).not.toBeInTheDocument();
});

it('opens an existing case with readable chips and saves edits', async () => {
  mockUpdateCase.mockReset();
  mockListDocument.mockResolvedValue({
    data: {
      code: 0,
      data: {
        docs: [{ id: 'doc-9', name: 'New doc.pdf', chunk_count: 3 }],
        total: 1,
      },
    },
  });
  renderPanel();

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
  // Selected ground truth renders as readable labels: the resolved document
  // name and the chunk content preview, not the bare ids. The name also
  // appears in the table row behind the dialog, so match all occurrences.
  expect(screen.getAllByText('Alpha manual.pdf').length).toBeGreaterThan(1);
  expect(screen.getAllByText('Chunk one body text').length).toBeGreaterThan(0);
  // chunk-2 cannot be resolved and falls back to the shortened id with a
  // "not found" marker.
  expect(screen.getByText('evaluation.referenceMissing')).toBeInTheDocument();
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
    screen.getByPlaceholderText('evaluation.caseMetadataPlaceholder'),
    {
      target: { value: '{"category":"multi_hop"}' },
    },
  );

  // Add a document through the picker.
  fireEvent.click(
    screen.getByRole('button', { name: 'evaluation.pickDocuments' }),
  );
  const docRow = await screen.findByText('New doc.pdf');
  fireEvent.click(docRow);
  fireEvent.click(
    screen.getByRole('button', { name: 'evaluation.addSelected' }),
  );
  expect(
    screen.getAllByText('evaluation.pickDocuments').length,
  ).toBeGreaterThan(0);

  // Remove the unresolvable chunk chip.
  const removeButtons = screen.getAllByRole('button', {
    name: 'evaluation.removeReference',
  });
  fireEvent.click(removeButtons[removeButtons.length - 1]);

  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

  expect(mockUpdateCase).toHaveBeenCalledWith(
    expect.objectContaining({
      caseId: 'case-1',
      question: 'Updated question',
      reference_answer: 'Original answer',
      // Existing ids stay; doc-9 was added by the picker; chunk-2 removed.
      relevant_doc_ids: expect.arrayContaining(['doc-1', 'doc-9']),
      relevant_chunk_ids: ['chunk-1'],
      case_metadata: { category: 'multi_hop' },
    }),
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
  expect(mockListDocument).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'kb-1' }),
  );
});
