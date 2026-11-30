// SPDX-License-Identifier: BSD-3-Clause
// Adapted from DorotiTestbedApp and the Flutter Material 3 sample. See LICENSE.flutter.
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { Padding, Text } from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget, type BuildContext } from '@urivf/core/framework/widgets/framework';
import { Icon } from '@urivf/core/framework/widgets/icon';
import * as M from '@urivf/material/widgets';

const { Icons } = M;
export const mailDestinations = [
  ['Inbox', Icons.inbox_outlined, Icons.inbox],
  ['Outbox', Icons.send_outlined, Icons.send],
  ['Favorites', Icons.favorite_outline, Icons.favorite],
  ['Trash', Icons.delete_outline, Icons.delete],
] as const;
const labelDestinations = ['Family', 'School', 'Work'].map(
  (label) => [label, Icons.bookmark_border, Icons.bookmark] as const,
);

export class GalleryDrawer extends StatefulWidget {
  override createState() {
    return new GalleryDrawerState();
  }
}

class GalleryDrawerState extends State<GalleryDrawer> {
  private selected = 0;

  override build(context: BuildContext) {
    const heading = (text: string) =>
      new Padding(
        EdgeInsets.fromLTRB(28, 16, 16, 10),
        new Text(text, { style: M.Theme.of(context).textTheme.titleSmall ?? undefined }),
      );
    const destination = ([label, icon, selectedIcon]:
      | (typeof mailDestinations)[number]
      | (typeof labelDestinations)[number]) =>
      new M.NavigationDrawerDestination({
        label: new Text(label),
        icon: new Icon(icon),
        selectedIcon: new Icon(selectedIcon),
      });
    return new M.NavigationDrawer({
      selectedIndex: this.selected,
      onDestinationSelected: (index) =>
        this.setState(() => {
          this.selected = index;
        }),
      children: [
        heading('Mail'),
        ...mailDestinations.map(destination),
        new M.Divider({ indent: 28, endIndent: 28 }),
        heading('Labels'),
        ...labelDestinations.map(destination),
      ],
    });
  }
}
