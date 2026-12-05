import ts from 'typescript';

type Method = { name: string; start: number; end: number; text: string };
function methods(source: string): Method[] {
  const file = ts.createSourceFile('calendar.ts', source, ts.ScriptTarget.Latest, true);
  const result: Method[] = [];
  for (const node of file.statements) {
    if (!ts.isClassDeclaration(node)) continue;
    const name = node.name?.text;
    if (name !== '_DayPickerGridDelegate' && name !== '_YearPickerGridDelegate') continue;
    const method = node.members.find(
      (m) => ts.isMethodDeclaration(m) && m.name.getText(file) === 'getLayout',
    );
    if (!method) throw Error('Missing ' + name + '.getLayout');
    result.push({
      name,
      start: method.getStart(file),
      end: method.end,
      text: method.getText(file),
    });
  }
  if (result.length !== 2) throw new Error('Expected both calendar grid delegates');
  return result;
}
const layoutImport =
  "import { afterLayout as afterCalendarGridLayout } from '@urivf/core/framework/rendering/layout-result';\n";
function replaceMethods(source: string, emit: (name: string) => string): string {
  for (const m of methods(source).reverse())
    source = source.slice(0, m.start) + emit(m.name) + source.slice(m.end);
  if (source.includes(layoutImport.trim())) return source;
  const marker = source.indexOf('import ');
  return source.slice(0, marker) + layoutImport + source.slice(marker);
}
/** Apply only the emitted layout members to a source with adopted locale, focus and haptic behavior. */
export function adoptCalendarGridLayouts(source: string, emitted: string): string {
  const compiled = methods(emitted);
  return replaceMethods(source, (name) => compiled.find((m) => m.name === name)!.text);
}
/** Both adopted Dart delegates retain the original theme and text-scaler callbacks. */
export function calendarGridLayouts(source: string): string {
  return replaceMethods(source, (name) => {
    const day = name === '_DayPickerGridDelegate';
    const row = day
      ? "SourceDateTheme.of(this.context).useMaterial3 && scrollbarRawObjectEquals(orientation, 'portrait') ? _dayPickerRowHeightM3 : _dayPickerRowHeightM2"
      : '_yearPickerRowHeight';
    return `override getLayout(constraints: SliverConstraints, session: import('@urivf/core/hosting/taffy').TaffySession): import('@urivf/core/framework/rendering/layout-result').LayoutResult<SliverGridLayout> {
      const font=MediaQuery.textScalerOf(this.context).clamp({maxScaleFactor:3}).scale(_fontSizeToScale);
      ${day ? 'const orientation=dateOrientationOf(this.context);' : ''}
      const row=${row};
      return afterCalendarGridLayout(session.calendarGrid({day:${day},font,reference:_fontSizeToScale,row,
        columns:${day ? 'DateTime.daysPerWeek' : '_yearPickerColumnCount'},rows:${day ? '_maxDayPickerRowCount' : '0'},spacing:${day ? '0' : '_yearPickerRowSpacing'},
        cross:constraints.crossAxisExtent,viewport:constraints.viewportMainAxisExtent,reverse:axisDirectionIsReversed(constraints.crossAxisDirection)}),tile=>new SliverGridRegularTileLayout({
          childCrossAxisExtent:tile.cross,childMainAxisExtent:tile.main,crossAxisCount:tile.count,crossAxisStride:tile.cross_stride,mainAxisStride:tile.main_stride,reverseCrossAxis:tile.reverse},session));
    }`;
  });
}
