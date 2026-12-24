import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { workflowRun } from '../db/schema/workflow.js';
import type { WorkflowService } from '../jobs/workflow.service.js';

// the workflow that has the second model check a draft
export const VERIFY_WORKFLOW = 'verify';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;

// Starts a check of a draft whose row `tx` holds locked. While one is open for the draft, that one is
// answered: it reads the draft again before each call, and hands what comes too late to another run.
export async function startVerify(
  tx: Tx,
  workflows: WorkflowService,
  draftId: string,
): Promise<string> {
  const [open] = await tx
    .select({ id: workflowRun.id })
    .from(workflowRun)
    .where(
      and(
        eq(workflowRun.kind, VERIFY_WORKFLOW),
        eq(workflowRun.subjectId, draftId),
        inArray(workflowRun.status, [...OPEN]),
      ),
    )
    .limit(1);
  return open?.id ?? (await workflows.startRun(VERIFY_WORKFLOW, draftId, tx));
}
