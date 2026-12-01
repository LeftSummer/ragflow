import { fireEvent, render, screen } from '@testing-library/react';
import EvaluationsPage from './index';
import { MemoryRouter } from 'react-router';
import { TooltipProvider } from '@/components/ui/tooltip';

let mockQuery: any;
const mockDelete = jest.fn();
const mockRefetch = jest.fn();

jest.mock('@/hooks/use-evaluation-request', () => ({
  useFetchEvaluationDatasets: () => mockQuery,
  useDeleteEvaluationDataset: () => ({ mutate: mockDelete }),
}));

jest.mock('@/components/list-filter-bar', () => ({
  __esModule: true,
  default: ({ title, searchString, onSearchChange, children }: any) => (
    <div>
      <h1>{title}</h1>
      <input
        aria-label="search"
        value={searchString}
        onChange={onSearchChange}
      />
      {children}
    </div>
  ),
}));

jest.mock('@/components/card-container', () => ({
  CardContainer: ({ children }: any) => <div>{children}</div>,
}));

jest.mock('@/components/ui/ragflow-pagination', () => ({
  RAGFlowPagination: () => null,
}));

jest.mock('./create-dataset-dialog', () => ({
  CreateEvaluationDatasetDialog: () => null,
}));

jest.mock('@/components/empty/empty', () => ({
  __esModule: true,
  default: ({ text, children }: any) => (
    <div>
      {text}
      {children}
    </div>
  ),
}));

jest.mock('@/routes', () => ({
  Routes: {
    Evaluations: '/evaluations',
    Evaluation: '/evaluation',
  },
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const dataset = {
  id: 'dataset-1',
  tenant_id: 'tenant-1',
  name: 'Support regression',
  description: 'Long dataset description',
  kb_ids: ['kb-1'],
  created_by: 'user-1',
  create_time: 1_700_000_000_000,
  update_time: 1_700_000_000_000,
  status: 1,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <EvaluationsPage />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockDelete.mockReset();
  mockRefetch.mockReset();
  mockQuery = {
    data: { datasets: [dataset], total: 1 },
    refetch: mockRefetch,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
  };
});

it('distinguishes initial loading from an empty dataset list', () => {
  mockQuery = { ...mockQuery, data: undefined, isLoading: true };
  renderPage();
  expect(screen.getByRole('status')).toHaveTextContent('evaluation.loading');
  expect(screen.queryByText('evaluation.noDatasets')).not.toBeInTheDocument();
});

it('shows a retry action when loading fails instead of an empty state', () => {
  mockQuery = {
    ...mockQuery,
    data: undefined,
    isError: true,
    error: new Error('Network unavailable'),
  };
  renderPage();
  expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
  expect(screen.queryByText('evaluation.noDatasets')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'evaluation.retry' }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it('offers dataset creation from the empty state', () => {
  mockQuery = { ...mockQuery, data: { datasets: [], total: 0 } };
  renderPage();
  expect(screen.getByText('evaluation.noDatasets')).toBeInTheDocument();
  expect(
    screen
      .getAllByRole('button', { name: 'evaluation.createDataset' })
      .every((button) => !(button as HTMLButtonElement).disabled),
  ).toBe(true);
});

it('requires confirmation before deleting a dataset', () => {
  renderPage();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'evaluation.deleteDatasetNamed',
    }),
  );
  expect(mockDelete).not.toHaveBeenCalled();
  expect(
    screen.getByRole('heading', { name: 'evaluation.deleteDatasetTitle' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
  expect(mockDelete).toHaveBeenCalledWith('dataset-1', expect.any(Object));
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    '/evaluation/dataset-1',
  );
});
