export const STEPS = [
  { id: 'prs_merged', label: 'All relevant GitHub pull requests have been merged' },
  { id: 'changelog_updated', label: 'CHANGELOG.md files have been updated' },
  { id: 'tests_passing', label: 'All tests are passing' },
  { id: 'github_release', label: 'Releases in GitHub created' },
  { id: 'deployed_demo', label: 'Deployed in demo' },
  { id: 'tested_demo', label: 'Tested thoroughly in demo' },
  { id: 'deployed_production', label: 'Deployed in production' },
] as const;

export type Status = 'planned' | 'ongoing' | 'done';

export function isStepId(id: string): boolean {
  return STEPS.some((step) => step.id === id);
}

export function computeStatus(completedSteps: readonly string[]): Status {
  const completed = STEPS.filter((step) => completedSteps.includes(step.id)).length;
  if (completed === 0) return 'planned';
  return completed === STEPS.length ? 'done' : 'ongoing';
}
