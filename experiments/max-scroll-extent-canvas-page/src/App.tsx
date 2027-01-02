import { useEffect, useRef, useState } from 'react';
import {
  AFTER_TOUCHES,
  BUFFERS,
  CONTROLS,
  EXTENTS,
  EXTRA_HEIGHTS,
  FIELDS,
  formatConditions,
  HEIGHT_UNITS,
  HOMES,
  isSplit,
  LAYERS,
  MARGINS,
  MODES,
  OVERSCROLLS,
  PAINTS,
  parseConditions,
  POSITION_FRACTIONS,
  POSITIONS,
  TOUCH_STARTS,
  type Conditions,
  type Position,
} from './conditions.ts';
import { formatMetrics, type Metrics } from './metrics.ts';
import { mountStage, type Stage } from './stage.ts';

export default function App() {
  const [conditions, setConditions] = useState(() => parseConditions(location.search));
  const stage = useRef<Stage | null>(null);
  const metrics = useRef<Metrics | null>(null);
  const output = useRef<HTMLPreElement>(null);
  /** Where the last stage was left. Null until the first one opens at the `at` position. */
  const offset = useRef<number | null>(null);

  const { mode, extent, height, extra, controls, ruler, paint, panel } = conditions;
  const { safe, field, margin, buffers, lead, home, layer, gestures, touch, after } = conditions;
  const { overscroll } = conditions;
  const change = (next: Partial<Conditions>) => setConditions({ ...conditions, ...next });

  // The address always names the conditions in effect, also after an unknown value fell back.
  useEffect(() => {
    history.replaceState(null, '', formatConditions(conditions));
    window.scrollLab = {
      conditions,
      get metrics() {
        return metrics.current;
      },
      reset: () => stage.current?.resetMetrics(),
      // Not through the conditions, which would take a render to arrive.
      setExtent: (next) => stage.current?.setExtent(next),
      scrollTo: (next) => stage.current?.scrollTo(next),
      animateTo: (next, duration) => stage.current?.animateTo(next, duration),
    };
  }, [conditions]);

  useEffect(() => {
    const mounted = mountStage(conditions, (next) => {
      metrics.current = next;
      if (output.current) output.current.textContent = formatMetrics(next);
    });
    stage.current = mounted;
    if (offset.current === null) mounted.scrollToFraction(POSITION_FRACTIONS[conditions.at]);
    else mounted.scrollTo(offset.current);
    return () => {
      offset.current = mounted.offset;
      stage.current = null;
      mounted.dispose();
    };
    // Paint and extent are left out: they change the running stage below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    height,
    extra,
    layer,
    controls,
    safe,
    field,
    gestures,
    touch,
    after,
    margin,
    buffers,
    lead,
    home,
    overscroll,
    ruler,
  ]);

  useEffect(() => {
    stage.current?.setExtent(extent);
  }, [extent]);

  // The panel is listed because a reopened one needs a frame to show its metrics.
  useEffect(() => {
    stage.current?.setPaint(paint);
  }, [paint, panel]);

  if (!panel) {
    return (
      <button type="button" className="panel-open" onClick={() => change({ panel: true })}>
        패널
      </button>
    );
  }

  return (
    <section className="panel" aria-label="실험 조건">
      <header>
        <strong>실험 조건</strong>
        <button type="button" onClick={() => change({ panel: false })}>
          닫기
        </button>
      </header>
      <Choice
        name="모드"
        choices={MODES}
        value={mode}
        onChange={(value) => change({ mode: value })}
      />
      <Choice
        name="이동 범위"
        choices={EXTENTS}
        value={String(extent) as keyof typeof EXTENTS}
        onChange={(value) => change({ extent: Number(value) })}
      />
      <Choice
        name="표면 높이"
        choices={HEIGHT_UNITS}
        value={height}
        onChange={(value) => change({ height: value })}
      />
      <Choice
        name="추가 높이"
        choices={EXTRA_HEIGHTS}
        value={String(extra) as keyof typeof EXTRA_HEIGHTS}
        onChange={(value) => change({ extra: Number(value) })}
      />
      <Choice
        name="페인트"
        choices={PAINTS}
        value={paint}
        onChange={(value) => change({ paint: value })}
      />
      <Choice
        name="표면 종류"
        choices={LAYERS}
        value={layer}
        onChange={(value) => change({ layer: value })}
      />
      <Choice
        name="고정 UI"
        choices={CONTROLS}
        value={controls}
        onChange={(value) => change({ controls: value })}
      />
      <Choice
        name="텍스트 필드"
        choices={FIELDS}
        value={field}
        onChange={(value) => change({ field: value })}
      />
      <Choice
        name="관성 중 변경"
        choices={AFTER_TOUCHES}
        value={after}
        onChange={(value) => change({ after: value })}
      />
      <label>
        <span>제스처</span>
        <input
          type="checkbox"
          checked={gestures}
          onChange={(event) => change({ gestures: event.target.checked })}
        />
      </label>
      {gestures && (
        <Choice
          name="touchstart"
          choices={TOUCH_STARTS}
          value={touch}
          onChange={(value) => change({ touch: value })}
        />
      )}
      <label>
        <span>안전 영역 테두리</span>
        <input
          type="checkbox"
          checked={safe}
          onChange={(event) => change({ safe: event.target.checked })}
        />
      </label>
      {mode === 'window-canvas' && (
        <>
          <Choice
            name="창 여유"
            choices={MARGINS}
            value={String(margin) as keyof typeof MARGINS}
            onChange={(value) => change({ margin: Number(value) })}
          />
          <Choice
            name="창 개수"
            choices={BUFFERS}
            value={String(buffers) as keyof typeof BUFFERS}
            onChange={(value) => change({ buffers: Number(value) })}
          />
          <label>
            <span>창 앞당김</span>
            <input
              type="checkbox"
              checked={lead}
              onChange={(event) => change({ lead: event.target.checked })}
            />
          </label>
        </>
      )}
      {isSplit(mode) && (
        <Choice
          name="맨 위의 문서"
          choices={HOMES}
          value={home}
          onChange={(value) => change({ home: value })}
        />
      )}
      <Choice
        name="튕김·당겨 새로고침"
        choices={OVERSCROLLS}
        value={overscroll}
        onChange={(value) => change({ overscroll: value })}
      />
      <label>
        <span>문서 눈금</span>
        <input
          type="checkbox"
          checked={ruler}
          onChange={(event) => change({ ruler: event.target.checked })}
        />
      </label>
      <div className="actions">
        {(Object.keys(POSITIONS) as Position[]).map((position) => (
          <button
            key={position}
            type="button"
            onClick={() => stage.current?.scrollToFraction(POSITION_FRACTIONS[position])}
          >
            {POSITIONS[position]}
          </button>
        ))}
        <button type="button" onClick={() => stage.current?.resetMetrics()}>
          계측 초기화
        </button>
      </div>
      <pre ref={output} />
    </section>
  );
}

interface ChoiceProps<T extends string> {
  readonly name: string;
  readonly choices: Readonly<Record<T, string>>;
  readonly value: T;
  onChange(value: T): void;
}

function Choice<T extends string>({ name, choices, value, onChange }: ChoiceProps<T>) {
  return (
    <label>
      <span>{name}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {(Object.entries(choices) as [T, string][]).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
