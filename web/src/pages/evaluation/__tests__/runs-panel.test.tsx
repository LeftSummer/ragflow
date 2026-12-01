import { fireEvent, render, screen } from '@testing-library/react';
import { RunsPanel } from '../components/runs-panel';

const mockDeleteRun = jest.fn();

jest.mock('@/hooks/use-evaluation-request', () => ({
  useDeleteEvaluationRun: () => ({
    mutate: mockDeleteRun,
    isPending: false,
  }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) =>
      params?.name ? `${key}:${params.name}` : key,
  }),
}));

const runs = [
  {
    id: 'run-1',
    dataset_id: 'dataset-1',
    dialog_id: 'chat-1',
    name: 'Evaluation Run 1',
    config_snapshot: {},
    status: 'COMPLETED' as const,
    created_by: 'user-1',
    create_time: 1_700_000_000_000,
  },
  {
    id: 'run-2',
    dataset_id: 'dataset-1',
    dialog_id: 'chat-1',
    name: 'Evaluation Run 2',
    config_snapshot: {},
    status: 'FAILED' as const,
    created_by: 'user-1',
    create_time: 1_700_000_001_000,
  },
];

beforeEach(() => {
  mockDeleteRun.mockReset();
});

it('opens confirmation dialog and deletes a run without selecting it', () => {
  const onSelect = jest.fn();
  render(
    <RunsPanel
      datasetId="dataset-1"
      runs={runs}
      isLoading={false}
      isError={false}
      error={null}
      refetch={jest.fn()}
      selectedRunId="run-1"
      onSelect={onSelect}
      onStart={jest.fn()}
      canStart
    />,
  );

  fireEvent.click(
    screen.getByRole('button', {
      name: 'evaluation.deleteRunNamed:Evaluation Run 2',
    }),
  );

  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.getByText('evaluation.deleteRunTitle')).toBeInTheDocument();
  expect(
    screen.getByText('evaluation.deleteRunDescription:Evaluation Run 2'),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
  expect(mockDeleteRun).toHaveBeenCalledWith(
    'run-2',
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
});

it('selects a run when clicking the run card', () => {
  const onSelect = jest.fn();
  render(
    <RunsPanel
      datasetId="dataset-1"
      runs={runs}
      isLoading={false}
      isError={false}
      error={null}
      refetch={jest.fn()}
      selectedRunId="run-1"
      onSelect={onSelect}
      onStart={jest.fn()}
      canStart
    />,
  );

  fireEvent.click(screen.getByText('Evaluation Run 2'));
  expect(onSelect).toHaveBeenCalledWith('run-2');
});
