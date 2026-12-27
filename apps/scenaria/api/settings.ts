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
