import type { OptimizeReport } from '~/lib/formats/registry';

export type OptimizerRun = 'preview' | 'optimize';

export interface OptimizerOutcome {
	run: OptimizerRun;
	report: OptimizeReport;
}
