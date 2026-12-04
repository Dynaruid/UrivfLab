// SPDX-License-Identifier: BSD-3-Clause
#import "../apple/selection_menu.h"

bool urivf_selection_supported(void) { return true; }

@interface UrivfSelectionMenu ()
@property(nonatomic, strong) NSMenu *menu;
@end

@implementation UrivfSelectionMenu
- (void)present {
    self.menu = [[NSMenu alloc] initWithTitle:@""];
    self.menu.autoenablesItems = NO;
    [self refreshItems:YES];
    // AppKit tracks the menu in a nested event loop. Return to the IPC caller first.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (urivf_current_menu(self.view) != self)
            return;
        if (!self.view.window) {
            urivf_retire_menu(self, UrivfMenuUnavailable);
            return;
        }
        // WKWebView can also receive the Escape that ends AppKit tracking and navigate back.
        id monitor =
            [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                                  handler:^NSEvent *(NSEvent *event) {
                                                      if (event.keyCode == 53 &&
                                                          urivf_current_menu(self.view) == self) {
                                                          [self.menu cancelTracking];
                                                          return nil;
                                                      }
                                                      return event;
                                                  }];
        [self.menu popUpMenuPositioningItem:nil atLocation:self.anchor.origin inView:self.view];
        [NSEvent removeMonitor:monitor];
        urivf_retire_menu(self, UrivfMenuDismissed);
    });
}
- (void)refreshItems:(BOOL)changed {
    if (!changed)
        return;
    [self.menu removeAllItems];
    [self.items
        enumerateObjectsUsingBlock:^(NSDictionary *item, NSUInteger index, BOOL *__unused stop) {
            NSMenuItem *entry = [[NSMenuItem alloc] initWithTitle:item[@"label"]
                                                           action:@selector(choose:)
                                                    keyEquivalent:@""];
            entry.target = self;
            entry.tag = (NSInteger)index;
            entry.representedObject = @(self.revision);
            entry.enabled = [item[@"enabled"] boolValue];
            [self.menu addItem:entry];
        }];
}
- (void)choose:(NSMenuItem *)item {
    if (self.event && self.revision == [item.representedObject unsignedIntValue])
        self.event(self.revision, (int32_t)item.tag);
}
- (void)close {
    [self.menu cancelTracking];
}
@end
