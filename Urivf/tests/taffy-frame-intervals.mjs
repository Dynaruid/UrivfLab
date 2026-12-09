// SPDX-License-Identifier: BSD-3-Clause
// Executed in the measured WebView. Limit sampling to the resize itself so
// driver polling and time spent starting the next iteration aren't frame gaps.
export function beginFrameIntervals() {
  return new Promise((resolve) => {
    const times = [];
    const run = (time) => {
      const first = times.length === 0;
      times.push(time);
      window.finishFrameIntervals = () =>
        new Promise((done) => {
          cancelAnimationFrame(id);
          requestAnimationFrame((last) => {
            times.push(last);
            done(times.slice(1).map((end, i) => ({ start: times[i], ms: end - times[i] })));
          });
        });
      id = requestAnimationFrame(run);
      if (first) resolve(true);
    };
    let id = requestAnimationFrame(run);
  });
}
export function endFrameIntervals() {
  return window.finishFrameIntervals();
}
export function summarizeFrameIntervals(samples) {
  const values = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  return {
    animationFrameIntervals: values.length,
    frameIntervalP95: values[Math.ceil(values.length * 0.95) - 1] ?? null,
    frameIntervalOverBudgetRatio: samples.length
      ? samples.filter((s) => s.ms > s.budget + 0.1).length / samples.length
      : null,
  };
}

// The buttons are center-aligned within a Wrap run even though their heights differ.
export function floatingButtonCenters() {
  return ['Small', 'Create', 'Standard', 'Large'].map((label) => {
    const r = document.querySelector('[aria-label="' + label + '"]')?.getBoundingClientRect();
    return r && r.height > 0 ? r.y + r.height / 2 : null;
  });
}
export function expectedButtonRuns(centers, wrapped) {
  return (
    centers.length === 4 &&
    centers.every(Number.isFinite) &&
    Math.abs(centers[0] - centers[1]) < 1 &&
    Math.abs(centers[0] - centers[2]) < 1 &&
    (wrapped ? centers[3] > centers[0] + 10 : Math.abs(centers[3] - centers[0]) < 1)
  );
}

export function elevationLabels() {
  return document
    .querySelector('[role="list"][aria-label*="Surface Tint Color Only"]')
    ?.getAttribute('aria-label')
    ?.split('\n');
}
