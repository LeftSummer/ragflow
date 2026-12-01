import Empty from '@/components/empty/empty';
import { Button } from '@/components/ui/button';
import { Spin } from '@/components/ui/spin';
import { AlertCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export function EvaluationLoading({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-h-40 flex-col items-center justify-center gap-3 text-text-secondary"
      role="status"
    >
      <Spin size="default" />
      <span className="text-sm">{label ?? t('evaluation.loading')}</span>
    </div>
  );
}

export function EvaluationError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-h-40 flex-col items-center justify-center gap-3 px-4 text-center"
      role="alert"
    >
      <AlertCircle className="size-6 text-state-error" />
      <div className="min-w-0">
        <p className="text-sm text-text-primary">
          {t('evaluation.loadFailed')}
        </p>
        {message && (
          <p className="mt-1 break-words text-xs text-text-secondary">
            {message}
          </p>
        )}
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t('evaluation.retry')}
      </Button>
    </div>
  );
}

export function EvaluationEmpty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Empty className="min-h-40 px-4 py-8" iconWidth={40}>
      <p className="text-sm font-medium text-text-primary">{title}</p>
      {description && (
        <p className="max-w-md text-sm text-text-secondary">{description}</p>
      )}
      {action && (
        <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>
      )}
    </Empty>
  );
}
