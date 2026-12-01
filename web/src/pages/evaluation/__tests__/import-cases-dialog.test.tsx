import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImportCasesDialog } from '../components/import-cases-dialog';

const mockImport = jest.fn();
let mockPending = false;

jest.mock('@/hooks/use-evaluation-request', () => ({
  useImportEvaluationCases: () => ({
    mutate: mockImport,
    isPending: mockPending,
  }),
}));

jest.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: any) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && 'count' in options ? `${key}:${options.count}` : key,
  }),
}));

function selectCsv(container: HTMLElement, text: string) {
  const file = new File([text], 'cases.csv', { type: 'text/csv' });
  Object.defineProperty(file, 'text', {
    value: jest.fn().mockResolvedValue(text),
  });
  const input = container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  mockImport.mockReset();
  mockPending = false;
});

it('previews quoted CSV rows and submits the parsed records', async () => {
  const { container } = render(
    <ImportCasesDialog visible hideModal={jest.fn()} datasetId="dataset-1" />,
  );
  selectCsv(
    container,
    'question,reference_answer,relevant_doc_ids,relevant_chunk_ids,case_metadata\n' +
      '"How do I reset, then verify?","Line one\nLine two",doc-1|doc-2,chunk-1|chunk-2,"{""category"":""faq""}"\n' +
      'Second question,,doc-3,chunk-3,\n',
  );

  expect(
    await screen.findByText(/How do I reset, then verify/),
  ).toBeInTheDocument();
  expect(screen.getByText('evaluation.importPreview:2')).toBeInTheDocument();
  const importButton = screen.getByRole('button', {
    name: 'evaluation.importCount:2',
  });
  expect(importButton).toBeEnabled();
  fireEvent.click(importButton);
  expect(mockImport).toHaveBeenCalledWith(
    [
      {
        question: 'How do I reset, then verify?',
        reference_answer: 'Line one\nLine two',
        relevant_doc_ids: ['doc-1', 'doc-2'],
        relevant_chunk_ids: ['chunk-1', 'chunk-2'],
        case_metadata: { category: 'faq' },
      },
      {
        question: 'Second question',
        reference_answer: undefined,
        relevant_doc_ids: ['doc-3'],
        relevant_chunk_ids: ['chunk-3'],
        case_metadata: undefined,
      },
    ],
    expect.any(Object),
  );
});

it('shows CSV issues and blocks import until the file is corrected', async () => {
  const { container } = render(
    <ImportCasesDialog visible hideModal={jest.fn()} datasetId="dataset-1" />,
  );
  selectCsv(container, 'answer,chunks\nyes,chunk-1\n');

  expect(
    await screen.findByText('evaluation.csvIssues.missingQuestionColumn'),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'evaluation.importCount:0' }),
  ).toBeDisabled();
  expect(mockImport).not.toHaveBeenCalled();
});

it('keeps import disabled while a request is pending', async () => {
  mockPending = true;
  render(
    <ImportCasesDialog visible hideModal={jest.fn()} datasetId="dataset-1" />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'evaluation.importing' }),
    ).toBeDisabled(),
  );
});
