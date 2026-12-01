import { Badge } from '@/components/ui/badge';
import type { IEvaluationRun } from '@/interfaces/database/evaluation';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';

const StatusVariants: Record<IEvaluationRun['status'], string> = {
  PENDING: 'border-state-warning/30 bg-state-warning/5 text-state-warning',
  RUNNING: 'border-state-warning/30 bg-state-warning/5 text-state-warning',
  COMPLETED: 'border-state-success/20 bg-state-success/5 text-state-success',
  FAILED: 'border-state-error/20 bg-state-error/5 text-state-error',
  CANCELLED: 'border-border-button bg-bg-card text-text-secondary',
};

export function RunStatusBadge({
  status,
}: {
  status: IEvaluationRun['status'];
}) {
  const { t } = useTranslation();
  return (
    <Badge
      variant="outline"
      className={cn('gap-1.5 rounded-full', StatusVariants[status])}
    >
      {status === 'RUNNING' && (
        <span
          className="size-1.5 animate-pulse rounded-full bg-state-warning"
          aria-hidden="true"
        />
      )}
      {t(`evaluation.runStatus.${status.toLowerCase()}`)}
    </Badge>
  );
}
