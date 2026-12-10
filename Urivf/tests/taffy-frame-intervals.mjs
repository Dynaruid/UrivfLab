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

const round = (n) => (n === null || n === undefined ? null : Math.round(n * 100) / 100);
/** One row per measured resize frame, plus the classes that caused measurement callbacks. */
export function frameBreakdown(frames) {
  const classes = {};
  const commands = {};
  const rows = frames.map((frame) => {
    for (const [name, c] of Object.entries(frame.boundaries ?? {})) {
      const total = (classes[name] ??= {
        callbacks: 0,
        hostCalls: 0,
        rounds: 0,
        ms: 0,
      });
      total.callbacks += c.callbacks;
      total.hostCalls += c.calls;
      total.rounds += c.rounds;
      total.ms += c.ms;
    }
    for (const [name, c] of Object.entries(frame.commands ?? {})) {
      const total = (commands[name] ??= { calls: 0, ms: 0 });
      total.calls += c.calls;
      total.ms += c.ms;
    }
    return {
      width: frame.width,
      layoutMs: round(frame.layout),
      waitMs: round(frame.wait),
      hostCalls: frame.ipc,
      roundTripMs: round(frame.roundTrip),
      rustMs: round(frame.compute),
      applyMs: round(frame.apply),
      applied: frame.applied,
      textModeled: frame.modeled,
      textMismatches: frame.mismatches,
      callbacks: Object.values(frame.boundaries ?? {}).reduce((n, c) => n + c.callbacks, 0),
      commands: Object.fromEntries(
        Object.entries(frame.commands ?? {}).map(([name, c]) => [
          name.replace(/^taffy_/, ''),
          c.calls,
        ]),
      ),
      rounds: Object.fromEntries(
        Object.entries(frame.boundaries ?? {})
          .filter(([, c]) => c.rounds)
          .map(([name, c]) => [name, c.rounds]),
      ),
    };
  });
  const ranked = (totals, key) =>
    Object.fromEntries(
      Object.entries(totals)
        .sort((a, b) => b[1][key] - a[1][key])
        .map(([name, c]) => [name, { ...c, ms: round(c.ms) }]),
    );
  return {
    rows,
    classes: ranked(classes, 'hostCalls'),
    commands: ranked(commands, 'calls'),
  };
}

/** Runs in the page before the app. Groups the public frame diagnostics by frame. */
export function installFrameProbe() {
  window.samples = [];
  window.wire = { sent: 0, received: 0, calls: 0, millis: 0 };
  let readMetrics;
  window.urivfTestbedMetricsProbe = (read) => {
    readMetrics = read;
  };
  window.urivfTestbedFrameProbe = (drain, startup) => {
    const frames = new Map();
    window.startup = startup;
    window.readLayoutSamples = () => {
      const batch = drain();
      if (batch.overwritten || batch.invalid)
        throw new Error(
          'Lost frame diagnostics: ' +
            JSON.stringify({
              overwritten: batch.overwritten,
              invalid: batch.invalid,
            }),
        );
      for (const entry of batch.samples) {
        const id = entry.view + '/' + entry.owner + '/' + entry.frame;
        const sample = frames.get(id) ?? {
          id,
          width: entry.logicalWidth ?? readMetrics?.().logicalWidth,
          build: 0,
          layout: 0,
          paint: 0,
          wait: 0,
          apply: 0,
          applied: 0,
          modeled: 0,
          mismatches: 0,
          ipc: 0,
          roundTrip: 0,
          compute: null,
          commands: {},
          boundaries: {},
        };
        switch (entry.stage) {
          case 'build':
            sample.build += entry.duration;
            break;
          case 'layout':
            sample.layout += entry.duration;
            break;
          case 'paint':
            sample.paint += entry.duration;
            break;
          case 'layout-wait':
            sample.wait += entry.duration;
            break;
          case 'taffy-result-apply':
            sample.applied += entry.count;
          // fallthrough
          case 'layout-publish':
            sample.apply += entry.duration;
            break;
          case 'taffy-request':
            window.wire.sent += entry.bytes;
            window.wire.calls += entry.count;
            window.wire.millis += entry.duration;
            sample.ipc += entry.count;
            sample.roundTrip += entry.duration;
            break;
          case 'taffy-text-model':
            sample.modeled += entry.count;
            sample.mismatches += entry.bytes;
            break;
          case 'taffy-compute':
            sample.compute = (sample.compute ?? 0) + entry.duration;
            break;
          case 'taffy-command':
            sample.commands[entry.name] = {
              calls: entry.count,
              ms: entry.duration,
            };
            break;
          case 'taffy-boundary':
            sample.boundaries[entry.name] = {
              callbacks: entry.count,
              calls: entry.calls,
              rounds: entry.rounds,
              ms: entry.duration,
            };
            break;
          case 'taffy-response':
            window.wire.received += entry.bytes;
            break;
          case 'semantics-publish':
            sample.time = entry.end;
            break;
        }
        frames.set(id, sample);
      }
      // A host reply can add a row to a frame that has already been published.
      for (const sample of frames.values()) {
        if (!sample.time || sample.listed) continue;
        sample.listed = true;
        if (sample.layout > 0) window.samples.push(sample);
      }
      while (frames.size > 64) frames.delete(frames.keys().next().value);
      return window.samples;
    };
  };
}
