import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import chatService from '@/services/next-chat-service';
import { RunDialog } from '../components/run-dialog';

const mockListChats = chatService.listChats as jest.Mock;
const mockStart = jest.fn();
let mockPending = false;

jest.mock('@/services/next-chat-service', () => ({
  __esModule: true,
  default: { listChats: jest.fn() },
}));

jest.mock('@/hooks/use-evaluation-request', () => {
  const actual = jest.requireActual('@/hooks/use-evaluation-request');
  return {
    ...actual,
    useStartEvaluationRun: () => ({
      mutate: mockStart,
      isPending: mockPending,
    }),
  };
});

jest.mock('@/routes', () => ({ Routes: { Chat: '/chat' } }));

// jsdom lacks ResizeObserver, which Radix size-aware primitives such as the
// judge-model select rely on.
beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: jest.fn() },
}));

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <RunDialog
          visible
          hideModal={jest.fn()}
          datasetId="dataset-1"
          caseCount={2}
          onCreated={jest.fn()}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockListChats.mockReset();
  mockStart.mockReset();
  mockPending = false;
});

it('offers a recovery path and disables start when no assistant exists', async () => {
  mockListChats.mockResolvedValue({
    data: { code: 0, data: { chats: [], total: 0 } },
  });
  renderDialog();

  await waitFor(() => expect(mockListChats).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('evaluation.noAssistants')).toBeVisible();
  expect(
    screen.getByRole('link', { name: 'evaluation.createAssistant' }),
  ).toHaveAttribute('href', '/chat');
  expect(
    screen.getByRole('button', { name: 'evaluation.startRun' }),
  ).toBeDisabled();
});

it('starts the selected assistant with an optional run name', async () => {
  mockListChats.mockResolvedValue({
    data: {
      code: 0,
      data: {
        chats: [
          { id: 'chat-1', name: 'First assistant' },
          { id: 'chat-2', name: 'Second assistant' },
        ],
        total: 2,
      },
    },
  });
  renderDialog();

  const first = await screen.findByRole('radio', { name: 'First assistant' });
  const second = screen.getByRole('radio', { name: 'Second assistant' });
  expect(first).toBeChecked();
  fireEvent.click(second);
  fireEvent.change(screen.getByLabelText('evaluation.runName'), {
    target: { value: 'Regression pass' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'evaluation.startRun' }));

  await waitFor(() =>
    expect(mockStart).toHaveBeenCalledWith(
      { dialog_id: 'chat-2', name: 'Regression pass', enable_judge: false },
      expect.any(Object),
    ),
  );
});

it('clears the selection and disables start when a search has no matches', async () => {
  mockListChats.mockImplementation((config) => {
    const keywords = config.params.keywords;
    return Promise.resolve({
      data: {
        code: 0,
        data: {
          chats: keywords ? [] : [{ id: 'chat-1', name: 'First assistant' }],
          total: keywords ? 0 : 1,
        },
      },
    });
  });
  renderDialog();

  expect(
    await screen.findByRole('radio', { name: 'First assistant' }),
  ).toBeChecked();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'evaluation.selectAssistant' }),
    {
      target: { value: 'missing' },
    },
  );

  expect(
    await screen.findByText('evaluation.noMatchingAssistants'),
  ).toBeVisible();
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'evaluation.startRun' }),
  ).toBeDisabled();
});

it('shows assistant load errors instead of presenting an empty list', async () => {
  mockListChats.mockResolvedValue({
    data: { code: 1, message: 'Assistant service unavailable', data: null },
  });
  renderDialog();

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Assistant service unavailable',
  );
  expect(screen.queryByText('evaluation.noAssistants')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'evaluation.startRun' }),
  ).toBeDisabled();
});
