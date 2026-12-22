// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { Column, Text } from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import { RadioGroup } from '@urivf/core/framework/widgets/radio-group';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { appValueEquals } from '@urivf/core/internal/foundation/dart-value';
import { Color } from '@urivf/core/ui/color';
import { CupertinoRadio } from '@urivf/cupertino/widgets';
import { Radio, RadioListTile, Scaffold } from '@urivf/material/widgets';
import { mountApp, node, tap } from './support.mjs';

class City {
  constructor(name) {
    this.name = name;
  }
}
const kinds = {
  'plain objects': () => [{ name: 'Seoul' }, { name: 'Busan' }],
  arrays: () => [[1], [2]],
  'class instances': () => [new City('Seoul'), new City('Busan')],
  symbols: () => [Symbol('Seoul'), Symbol('Busan')],
  bigints: () => [1n, 2n],
  strings: () => ['Seoul', 'Busan'],
  numbers: () => [1, 2],
};

class Choice extends StatefulWidget {
  constructor(values, build) {
    super();
    this.values = values;
    this.build = build;
  }
  createState() {
    return new ChoiceState();
  }
}
class ChoiceState extends State {
  value = null;
  build() {
    const { values, build } = this.widget;
    const select = (value) => this.setState(() => (this.value = value));
    return new Scaffold({
      body: new Column([
        new Text('Selected ' + values.indexOf(this.value)),
        build(values, this.value, select),
      ]),
    });
  }
}

const token = Symbol('city');
const labelled = (label, child) =>
  new Semantics({ identifier: label, container: true, explicitChildNodes: true, child });
const forms = {
  Radio: (values, groupValue, onChanged) =>
    new Column(
      values.map((value, index) =>
        labelled('radio ' + index, new Radio({ value, groupValue, onChanged })),
      ),
    ),
  RadioListTile: (values, groupValue, onChanged) =>
    new Column(
      values.map((value, index) =>
        labelled(
          'radio ' + index,
          new RadioListTile({ value, groupValue, onChanged, title: new Text('City ' + index) }),
        ),
      ),
    ),
  'RadioGroup with RadioListTile': (values, groupValue, onChanged) =>
    new RadioGroup({
      typeToken: token,
      groupValue,
      onChanged,
      child: new Column(
        values.map((value, index) =>
          labelled(
            'radio ' + index,
            new RadioListTile({ value, groupToken: token, title: new Text('City ' + index) }),
          ),
        ),
      ),
    }),
  CupertinoRadio: (values, groupValue, onChanged) =>
    new Column(
      values.map((value, index) =>
        labelled('radio ' + index, new CupertinoRadio({ value, groupValue, onChanged })),
      ),
    ),
};

for (const [form, build] of Object.entries(forms))
  test(`${form} selects any application value`, async (t) => {
    for (const [kind, create] of Object.entries(kinds))
      await t.test(kind, async (t) => {
        const view = await mountApp(t, new Choice(create(), build), { width: 400, height: 500 });
        node(view, 'Selected -1');
        for (const index of [1, 0]) {
          await tap(view, 'radio ' + index);
          node(view, 'Selected ' + index);
        }
      });
  });

test('an application value keeps the equality its type defines', () => {
  assert.equal(appValueEquals(new Color(0xff102030), new Color(0xff102030)), true);
  assert.equal(appValueEquals(new Color(0xff102030), new Color(0xff102031)), false);
  assert.equal(appValueEquals(new Color(0xff102030), 1n), false);
  assert.equal(appValueEquals({ id: 1 }, { id: 1 }), false);
  assert.equal(appValueEquals(null, undefined), false);
  assert.equal(appValueEquals(undefined, undefined), true);
  assert.equal(appValueEquals(Object.create(null), null), false);
});
