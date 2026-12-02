import { fireEvent, render, screen, within } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ResultsPanel } from '../components/results-panel';

let mockResultsQuery: any;
let mockCasesQuery: any;
let mockRecommendationsQuery: any;

jest.mock('@/hooks/use-evaluation-request', () => ({
  useFetchEvaluationRunResults: () => mockResultsQuery,
  useFetchEvaluationCases: () => mockCasesQuery,
  useFetchEvaluationRecommendations: () => mockRecommendationsQuery,
  useCancelEvaluationRun: () => ({ mutate: jest.fn(), isPending: false }),
  useDeleteEvaluationRun: () => ({ mutate: jest.fn(), isPending: false }),
  useJudgeEvaluationRun: () => ({ mutate: jest.fn(), isPending: false }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

const testCase = {
  id: 'case-1',
  dataset_id: 'dataset-1',
  question: 'Full question with enough detail to identify the case?',
  reference_answer: 'Full reference answer for manual comparison.',
  relevant_chunk_ids: ['chunk-1'],
  created_by: 'user-1',
  create_time: 1,
};
const result = {
  id: 'result-1',
  run_id: 'run-1',
  case_id: 'case-1',
  generated_answer: '<img src=x onerror="alert(1)">Full generated answer',
  execution_time: 1.25,
  metrics: {},
  token_usage: { prompt_tokens: 12 },
  retrieved_chunks: [
    {
      chunk_id: 'chunk-1',
      document_name: 'Manual.pdf',
      content: 'Full retrieved chunk content.',
    },
  ],
};
const run = {
  id: 'run-1',
  dataset_id: 'dataset-1',
  dialog_id: 'chat-1',
  name: 'Regression run',
  config_snapshot: {},
  status: 'COMPLETED',
  created_by: 'user-1',
  create_time: 1,
};

function renderPanel(runOverride: Record<string, unknown> = {}) {
  return render(
    <TooltipProvider>
      <ResultsPanel
        datasetId="dataset-1"
        run={{ ...run, ...runOverride } as any}
        caseCount={1}
      />
    </TooltipProvider>,
  );
}

beforeEach(() => {
  mockResultsQuery = {
    data: { run, results: [result] },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  };
  mockCasesQuery = {
    data: { cases: [testCase], total: 1 },
    isError: false,
    error: null,
    refetch: jest.fn(),
  };
  mockRecommendationsQuery = {
    data: { recommendations: [] },
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  };
});

it('shows unavailable retrieval metrics without treating them as zero', () => {
  renderPanel();
  expect(screen.getByText(/— \/ —/)).toHaveTextContent('— / —');
  expect(screen.getByText('evaluation.notMeasured')).toBeInTheDocument();
});

it('opens full result text and retrieved chunks without interpreting server HTML', () => {
  const { container } = renderPanel();
  fireEvent.click(
    screen.getByRole('button', { name: 'evaluation.viewDetails' }),
  );

  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getAllByText(testCase.question).length).toBeGreaterThan(
    0,
  );
  expect(within(dialog).getByText(testCase.reference_answer)).toBeVisible();
  expect(within(dialog).getByText(result.generated_answer)).toBeVisible();
  expect(container.querySelector('img')).not.toBeInTheDocument();

  const chunk = within(dialog).getByText('Manual.pdf').closest('details')!;
  fireEvent.click(within(chunk).getByText('Manual.pdf'));
  expect(chunk).toHaveAttribute('open');
  expect(
    within(dialog).getByText('Full retrieved chunk content.'),
  ).toBeVisible();
});

it('distinguishes pending, failed, and completed results', () => {
  mockResultsQuery = { ...mockResultsQuery, data: { run, results: [] } };
  const pending = renderPanel({ status: 'PENDING' });
  expect(screen.getByText('evaluation.resultsPending')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  pending.unmount();

  renderPanel({ status: 'FAILED' });
  expect(screen.getByRole('alert')).toHaveTextContent('evaluation.runFailed');

  mockResultsQuery = { ...mockResultsQuery, data: { run, results: [] } };
  const completed = renderPanel({ status: 'COMPLETED' });
  expect(screen.getByText('evaluation.missingResults')).toBeVisible();
  completed.unmount();
});

it('shows results page by page', () => {
  const results = Array.from({ length: 11 }, (_, index) => ({
    ...result,
    id: `result-${index + 1}`,
    question: `Result question ${index + 1}`,
  }));
  mockResultsQuery = {
    ...mockResultsQuery,
    data: { run, results },
  };

  renderPanel({ total_cases: results.length, completed_cases: results.length });

  expect(screen.getByText('Result question 1')).toBeInTheDocument();
  expect(screen.getByText('Result question 10')).toBeInTheDocument();
  expect(screen.queryByText('Result question 11')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

  expect(screen.queryByText('Result question 1')).not.toBeInTheDocument();
  expect(screen.getByText('Result question 11')).toBeInTheDocument();
});
