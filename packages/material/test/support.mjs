// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { StatefulWidget, State, StatelessWidget } from '@urivf/core/framework/widgets/framework';
import { Column, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { MaterialApp, Scaffold } from '@urivf/material/widgets';
import { TextButton } from '@urivf/material/text-button';
import { mountWidget } from '@urivf/widget-test';

export const font = {
  family: 'UrivfSample',
  bytes: readFileSync(
    new URL(
      '../../../Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
      import.meta.url,
    ),
  ),
};

/** Mounts `home` in an English Material app and disposes it with the test. */
export async function mountApp(t, home, { app = {}, ...options } = {}) {
  const view = await mountWidget(
    () => new MaterialApp({ supportedLocales: ['en-US'], ...app, home }),
    { font, ...options },
  );
  t.after(() => view.dispose());
  await view.pumpAndSettle();
  return view;
}

/** The one semantics node with this name or identifier. */
export function node(view, query) {
  const found = view.findSemantics(query);
  assert.equal(found.length, 1, `Expected one "${query}", found ${found.length}`);
  return found[0];
}

export async function tap(view, query) {
  view.tap(node(view, query));
  await view.pumpAndSettle(16, 120);
}

/** An empty widget that hands its context to `receive`. */
export class Capture extends StatelessWidget {
  constructor(receive) {
    super();
    this.receive = receive;
  }
  build(context) {
    this.receive(context);
    return SizedBox.shrink();
  }
}

class Trial extends StatefulWidget {
  constructor(build, size) {
    super();
    this.build = build;
    this.size = size;
  }
  createState() {
    return new TrialState();
  }
}
class TrialState extends State {
  count = 0;
  failing = false;
  build() {
    return new Scaffold({
      body: new Column([
        new TextButton({
          child: new Text('Add'),
          onPressed: () => this.setState(() => this.count++),
        }),
        new TextButton({
          child: new Text('Switch'),
          onPressed: () => this.setState(() => (this.failing = !this.failing)),
        }),
        new Text('Count ' + this.count),
        new SizedBox(
          this.widget.size.width,
          this.widget.size.height,
          this.widget.build(this.failing),
        ),
      ]),
    });
  }
}

/**
 * Mounts `build(failing)` under a counter. The application survives an error when the counter
 * still answers, both while the subject fails and after it is replaced by a working one.
 */
export async function trial(t, build, { subject = { width: 400, height: 300 }, ...options } = {}) {
  const errors = [];
  const view = await mountApp(t, new Trial(build, subject), {
    width: 400,
    height: 500,
    reportError: ({ exception }) => errors.push(exception),
    ...options,
  });
  let count = 0;
  return {
    view,
    errors,
    switch: () => tap(view, 'Switch'),
    async answers() {
      await tap(view, 'Add');
      node(view, 'Count ' + ++count);
    },
  };
}
