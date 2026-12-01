import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import EvaluationDetailPage from '..';

let mockDatasetQuery: any;
let mockCasesQuery: any;
let mockRunsQuery: any;
const mockRefetchRuns = jest.fn();

jest.mock('@/hooks/use-evaluation-request', () => ({
  useFetchEvaluationDataset: () => mockDatasetQuery,
  useFetchEvaluationCases: () => mockCasesQuery,
  useFetchEvaluationRuns: () => mockRunsQuery,
}));

jest.mock('../components/cases-panel', () => ({
  CasesPanel: () => <div data-testid="cases-panel" />,
}));

jest.mock('../components/runs-panel', () => ({
  RunsPanel: ({ selectedRunId }: any) => (
    <div data-testid="selected-run">{selectedRunId}</div>
  ),
}));

jest.mock('../components/results-panel', () => ({
  ResultsPanel: ({ run }: any) => (
    <h2 id="evaluation-results-title" data-testid="results-panel">
      {run.id}
    </h2>
  ),
}));

jest.mock('../components/run-dialog', () => ({
  RunDialog: ({ onCreated }: any) => (
    <button onClick={() => onCreated('run-new')}>create-run</button>
  ),
}));

jest.mock('../../evaluations/create-dataset-dialog', () => ({
  CreateEvaluationDatasetDialog: () => null,
}));

jest.mock('../components/feedback', () => ({
  EvaluationLoading: ({ label }: any) => <div role="status">{label}</div>,
  EvaluationError: ({ message }: any) => <div role="alert">{message}</div>,
}));

jest.mock('@/routes', () => ({
  Routes: { Evaluations: '/evaluations' },
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const dataset = {
  id: 'dataset-1',
  tenant_id: 'tenant-1',
  name: 'Dataset',
  kb_ids: ['kb-1'],
  created_by: 'user-1',
  create_time: 1_700_000_000_000,
  update_time: 1_700_000_000_000,
  status: 1,
};

const completedRun = {
  id: 'run-completed',
  dataset_id: 'dataset-1',
  dialog_id: 'chat-1',
  name: 'Completed run',
  config_snapshot: {},
  status: 'COMPLETED',
  created_by: 'user-1',
  create_time: 3,
};
const runningRun = {
  ...completedRun,
  id: 'run-running',
  name: 'Running run',
  status: 'RUNNING',
  create_time: 2,
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function renderPage(path = '/evaluation/dataset-1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/evaluation/:id" element={<EvaluationDetailPage />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = jest.fn();
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
});

beforeEach(() => {
  mockRefetchRuns.mockReset();
  mockDatasetQuery = {
    data: dataset,
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  };
  mockCasesQuery = {
    data: { cases: [{ id: 'case-1' }], total: 1 },
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  };
  mockRunsQuery = {
    data: { runs: [completedRun, runningRun], total: 2 },
    isLoading: false,
    isError: false,
    error: null,
    refetch: mockRefetchRuns,
  };
});

it('selects an active run ahead of a newer completed run and persists it in the URL', async () => {
  renderPage();
  await waitFor(() =>
    expect(screen.getByTestId('selected-run')).toHaveTextContent('run-running'),
  );
  expect(screen.getByTestId('results-panel')).toHaveTextContent('run-running');
  expect(screen.getByTestId('location')).toHaveTextContent('?run=run-running');
});

it('keeps an explicitly requested completed run selected', async () => {
  renderPage('/evaluation/dataset-1?run=run-completed');
  await waitFor(() =>
    expect(screen.getByTestId('selected-run')).toHaveTextContent(
      'run-completed',
    ),
  );
  expect(screen.getByTestId('results-panel')).toHaveTextContent(
    'run-completed',
  );
});

it('removes an invalid run parameter when the dataset has no runs', async () => {
  mockRunsQuery = { ...mockRunsQuery, data: { runs: [], total: 0 } };
  renderPage('/evaluation/dataset-1?run=missing');
  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent(''),
  );
  expect(screen.queryByTestId('results-panel')).not.toBeInTheDocument();
});

it('opens a newly created run as soon as it appears in the refreshed run list', async () => {
  const view = renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'create-run' }));
  expect(screen.getByText('evaluation.preparingResults')).toBeInTheDocument();
  expect(screen.queryByTestId('results-panel')).not.toBeInTheDocument();

  mockRunsQuery = {
    ...mockRunsQuery,
    data: {
      runs: [
        { ...completedRun, id: 'run-new', name: 'New run', status: 'RUNNING' },
        completedRun,
        runningRun,
      ],
      total: 3,
    },
  };
  view.rerender(
    <MemoryRouter initialEntries={['/evaluation/dataset-1']}>
      <Routes>
        <Route path="/evaluation/:id" element={<EvaluationDetailPage />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );

  await waitFor(() =>
    expect(screen.getByTestId('results-panel')).toHaveTextContent('run-new'),
  );
  expect(screen.getByTestId('location')).toHaveTextContent('?run=run-new');
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
});
