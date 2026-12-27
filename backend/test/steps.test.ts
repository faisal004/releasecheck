import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEPS, computeStatus } from '../src/steps.ts';

const allSteps = STEPS.map((step) => step.id);

test('no completed step is planned', () => {
  assert.deepEqual(computeStatus([]), 'planned');
});

test('one completed step, or all but one, is ongoing', () => {
  assert.deepEqual(computeStatus(allSteps.slice(0, 1)), 'ongoing');
  assert.deepEqual(computeStatus(allSteps.slice(1)), 'ongoing');
});

test('all completed steps is done', () => {
  assert.deepEqual(computeStatus(allSteps), 'done');
});

test('unknown and repeated steps do not count', () => {
  assert.deepEqual(computeStatus(['removed_step']), 'planned');
  assert.deepEqual(computeStatus(Array(STEPS.length).fill(allSteps[0])), 'ongoing');
});
