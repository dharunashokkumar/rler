// Generates rolling train/test windows for walk-forward validation. Each yield
// names the training and test ranges for one fold; the orchestrator trains on
// trainStart..trainEnd, evaluates on testStart..testEnd, and never lets test
// data leak into training.

export function* iterateWindows(rowCount, options = {}) {
  const trainBars = options.trainBars ?? Math.max(40, Math.floor(rowCount * 0.5));
  const testBars = options.testBars ?? Math.max(10, Math.floor(rowCount * 0.1));
  const stepBars = options.stepBars ?? testBars;
  const minTrainBars = options.minTrainBars ?? Math.min(trainBars, Math.max(20, Math.floor(rowCount * 0.3)));

  let fold = 0;
  let testStart = trainBars;

  while (testStart + testBars <= rowCount) {
    const trainEnd = testStart;
    const trainStart = Math.max(0, trainEnd - trainBars);
    if (trainEnd - trainStart < minTrainBars) {
      testStart += stepBars;
      continue;
    }
    yield {
      fold,
      trainStart,
      trainEnd,
      testStart,
      testEnd: testStart + testBars
    };
    fold += 1;
    testStart += stepBars;
  }
}

export function planWindows(rowCount, options = {}) {
  return Array.from(iterateWindows(rowCount, options));
}
