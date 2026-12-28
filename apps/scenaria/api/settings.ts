import { homedir } from 'node:os';
import { join } from 'node:path';
import { defaultSubscriptionModel } from '../../../libs/scenaria/planning/service.ts';

const retired = ['ORIGIN', 'SESSION_KEY', 'DEV_GENERATION_USER', 'DATABASE', 'ARTWORK_ROOT', 'COMFY_ORIGIN']
  .map(suffix => 'SCENERRA_' + suffix);

// Call before opening SQLite or writing files. The old names are never read, only
// refused: a stale artwork root would otherwise split artwork between two
// directories without an error. This check stays after the rename.
export function refuseRetiredSettings() {
  const found = retired.filter(name => Object.hasOwn(process.env, name));
  if (found.length) {
    throw new Error('Remove the retired settings ' + found.join(', ') + ' and use the SCENARIA_ names');
  }
}

export function wholeGameSetting(): boolean {
  const value = process.env.SCENARIA_WHOLE_GAME;
  if (value === undefined || value === '' || value === '0') return false;
  if (value === '1') return true;
  throw new Error('SCENARIA_WHOLE_GAME must be 1 or 0');
}

export function refuseWholeGameSetting() {
  if (wholeGameSetting()) {
    throw new Error('SCENARIA_WHOLE_GAME is only supported in the local app');
  }
}
export function ideaSettings() {
  const enabled = process.env.SCENARIA_PLAN_SUBSCRIPTION;
  if (enabled !== undefined && enabled !== '0' && enabled !== '1') {
    throw new Error('SCENARIA_PLAN_SUBSCRIPTION must be 1 or 0');
  }
  const estimatedCostUsd = Number(process.env.SCENARIA_PLAN_OPENROUTER_COST_USD ?? '0.001');
  if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) {
    throw new Error('SCENARIA_PLAN_OPENROUTER_COST_USD must be a nonnegative cost in USD');
  }
  return {
    enabled: enabled === '1',
    command: process.env.SCENARIA_PLAN_COMMAND ?? (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA ?? homedir(), 'agy', 'bin', 'agy.exe')
      : join(homedir(), '.local', 'bin', 'agy')),
    subscriptionModel: process.env.SCENARIA_PLAN_MODEL ?? defaultSubscriptionModel,
    openRouterModel: process.env.SCENARIA_PLAN_OPENROUTER_MODEL ?? 'openai/gpt-6.1-terra',
    estimatedCostUsd,
  };
}
