export function packWeightedFiles(fileCounts, count, fileTimings, fallbackSecondsPerTest) {
  const weightedFiles = [...fileCounts.entries()]
    .map(([file, testCount]) => {
      const measured = Object.hasOwn(fileTimings, file) ? fileTimings[file] : undefined;
      const perTest = Number.isFinite(measured) && measured > 0 ? measured : fallbackSecondsPerTest;
      return { file, seconds: perTest * testCount };
    })
    .sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const parts = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const entry of weightedFiles) {
    const lightest = parts.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    lightest.files.push(entry.file);
    lightest.seconds += entry.seconds;
  }

  return parts;
}
