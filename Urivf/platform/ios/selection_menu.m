// SPDX-License-Identifier: BSD-3-Clause
#import "../apple/selection_menu.h"

bool urivf_selection_supported(void) {
    if (@available(iOS 16.0, *))
        return true;
    return false;
}

API_AVAILABLE(ios(16.0))
@interface UrivfSelectionMenu () <UIEditMenuInteractionDelegate>
@property(nonatomic, strong) UIEditMenuInteraction *interaction;
@property(nonatomic) BOOL presented;
@property(nonatomic, strong) UITextView *serviceTextView;
@end

@implementation UrivfSelectionMenu
- (void)present {
    if (@available(iOS 16.0, *)) {
        self.interaction = [[UIEditMenuInteraction alloc] initWithDelegate:self];
        [self.view addInteraction:self.interaction];
        CGPoint point = CGPointMake(CGRectGetMidX(self.anchor), CGRectGetMidY(self.anchor));
        [self.interaction
            presentEditMenuWithConfiguration:[UIEditMenuConfiguration configurationWithIdentifier:self.owner
                                                                                      sourcePoint:point]];
        // UIKit may decline silently (for example while a scene is losing its window).
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (!self.presented)
                urivf_retire_menu(self, UrivfMenuUnavailable);
        });
    }
}
- (void)refreshItems:(BOOL)changed {
    if (@available(iOS 16.0, *)) {
        self.serviceTextView.frame = self.anchor;
        if (changed)
            [self.interaction reloadVisibleMenu];
        [self.interaction updateVisibleMenuPositionAnimated:NO];
    }
}
- (void)close {
    if (@available(iOS 16.0, *)) {
        [self.serviceTextView removeFromSuperview];
        self.serviceTextView = nil;
        [self.interaction dismissMenu];
        [self.view removeInteraction:self.interaction];
        self.interaction = nil;
    }
}
// Standard text services need a UITextInput target. Keep the actual editor's first responder
// and give these commands a noninteractive, read-only view of this menu's selection.
- (NSArray<UIMenuElement *> *)textServices:(NSArray<UIMenuElement *> *)suggestions
                            includesLookup:(BOOL *)includesLookup API_AVAILABLE(ios(16.0)) {
    if (!self.selectedText.length) {
        [self.serviceTextView removeFromSuperview];
        self.serviceTextView = nil;
        return @[];
    }
    if (!self.serviceTextView) {
        UITextView *source = [[UITextView alloc] initWithFrame:self.anchor];
        source.editable = NO;
        source.selectable = YES;
        source.userInteractionEnabled = NO;
        source.accessibilityElementsHidden = YES;
        source.scrollsToTop = NO;
        source.textColor = UIColor.clearColor;
        source.tintColor = UIColor.clearColor;
        source.backgroundColor = UIColor.clearColor;
        source.textContainer.maximumNumberOfLines = 1;
        source.textContainer.lineFragmentPadding = 0;
        source.textContainerInset = UIEdgeInsetsZero;
        [self.view addSubview:source];
        self.serviceTextView = source;
    }
    UITextView *source = self.serviceTextView;
    if (![source.text isEqualToString:self.selectedText]) {
        source.text = self.selectedText;
        source.selectedRange = NSMakeRange(0, source.text.length);
    }
    UIMenu *textMenu = [source editMenuForTextRange:source.selectedTextRange suggestedActions:suggestions];
    NSMutableArray *services = [NSMutableArray array];
    __weak UrivfSelectionMenu *session = self;
    uint32_t revision = self.revision;
    for (UIMenuElement *element in textMenu.children ?: suggestions) {
        if (![element isKindOfClass:UIMenu.class])
            continue;
        UIMenu *group = (UIMenu *)element;
        BOOL lookup = [group.identifier isEqual:UIMenuLookup];
        if (!lookup && ![group.identifier isEqual:UIMenuSpeech] && ![group.identifier isEqual:UIMenuLearn])
            continue;
        NSMutableArray *commands = [NSMutableArray array];
        for (UIMenuElement *child in group.children) {
            if (![child isKindOfClass:UICommand.class])
                continue;
            UICommand *command = (UICommand *)child;
            if (![source canPerformAction:command.action withSender:command])
                continue;
            [commands addObject:[UIAction actionWithTitle:command.title
                                                    image:command.image
                                               identifier:nil
                                                  handler:^(UIAction *sender) {
                                                      UrivfSelectionMenu *menu = session;
                                                      if (menu.event && menu.revision == revision &&
                                                          menu.serviceTextView == source &&
                                                          [source canPerformAction:command.action
                                                                        withSender:command])
                                                          [command performWithSender:sender target:source];
                                                  }]];
        }
        if (commands.count) {
            if (lookup)
                *includesLookup = YES;
            [services addObject:[group menuByReplacingChildren:commands]];
        }
    }
    return services;
}
- (UIMenu *)editMenuInteraction:(UIEditMenuInteraction *)interaction
           menuForConfiguration:(UIEditMenuConfiguration *)configuration
               suggestedActions:(NSArray<UIMenuElement *> *)suggestions API_AVAILABLE(ios(16.0)) {
    BOOL includesLookup = NO;
    NSArray *services = [self textServices:suggestions includesLookup:&includesLookup];
    NSMutableArray *actions = [NSMutableArray arrayWithCapacity:self.items.count];
    uint32_t revision = self.revision;
    __weak UrivfSelectionMenu *session = self;
    __block NSUInteger serviceIndex = NSNotFound;
    [self.items enumerateObjectsUsingBlock:^(NSDictionary *item, NSUInteger index, BOOL *__unused stop) {
        if (services.count && serviceIndex == NSNotFound &&
            ([item[@"type"] isEqual:@"lookUp"] || [item[@"type"] isEqual:@"share"]))
            serviceIndex = actions.count;
        if (includesLookup && [item[@"type"] isEqual:@"lookUp"])
            return;
        UIAction *action = [UIAction actionWithTitle:item[@"label"]
                                               image:nil
                                          identifier:nil
                                             handler:^(UIAction *__unused sender) {
                                                 UrivfSelectionMenu *menu = session;
                                                 if (menu.event && menu.revision == revision)
                                                     menu.event(revision, (int32_t)index);
                                             }];
        if (![item[@"enabled"] boolValue])
            action.attributes = UIMenuElementAttributesDisabled;
        [actions addObject:action];
    }];
    if (services.count) {
        NSUInteger index = serviceIndex == NSNotFound ? actions.count : serviceIndex;
        [actions insertObjects:services
                     atIndexes:[NSIndexSet indexSetWithIndexesInRange:NSMakeRange(index, services.count)]];
    }
    return [UIMenu menuWithChildren:actions];
}
- (CGRect)editMenuInteraction:(UIEditMenuInteraction *)interaction
    targetRectForConfiguration:(UIEditMenuConfiguration *)configuration API_AVAILABLE(ios(16.0)) {
    return self.anchor;
}
- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
    willPresentMenuForConfiguration:(UIEditMenuConfiguration *)configuration
                           animator:(id<UIEditMenuInteractionAnimating>)animator API_AVAILABLE(ios(16.0)) {
    self.presented = YES;
}
- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
    willDismissMenuForConfiguration:(UIEditMenuConfiguration *)configuration
                           animator:(id<UIEditMenuInteractionAnimating>)animator API_AVAILABLE(ios(16.0)) {
    [animator addCompletion:^{
        urivf_retire_menu(self, UrivfMenuDismissed);
    }];
}
@end

bool urivf_dictionary_has_definition(NSString *term) {
    return [UIReferenceLibraryViewController dictionaryHasDefinitionForTerm:term];
}
static bool urivf_present_selection_action(UIView *view, bool share, NSString *text, double x, double y) {
    UIViewController *presenter = view.window.rootViewController;
    while (presenter.presentedViewController)
        presenter = presenter.presentedViewController;
    if (!presenter.view.window || presenter.isBeingDismissed)
        return false;
    UIViewController *controller;
    if (share) {
        controller = [[UIActivityViewController alloc] initWithActivityItems:@[ text ]
                                                       applicationActivities:nil];
    } else {
        if (!urivf_dictionary_has_definition(text))
            return false;
        controller = [[UIReferenceLibraryViewController alloc] initWithTerm:text];
    }
    if (share) {
        BOOL pad = view.traitCollection.userInterfaceIdiom == UIUserInterfaceIdiomPad;
        controller.modalPresentationStyle = pad ? UIModalPresentationPopover : UIModalPresentationPageSheet;
        // Recent iPhones can also present the activity controller as a popover.
        UIPopoverPresentationController *popover = controller.popoverPresentationController;
        if (popover && pad) {
            CGFloat scale = view.window.screen.scale;
            popover.sourceView = view;
            popover.sourceRect =
                CGRectMake(MIN(CGRectGetMaxX(view.bounds) - 1,
                               MAX(CGRectGetMinX(view.bounds), CGRectGetMinX(view.bounds) + x / scale)),
                           MIN(CGRectGetMaxY(view.bounds) - 1,
                               MAX(CGRectGetMinY(view.bounds), CGRectGetMinY(view.bounds) + y / scale)),
                           1, 1);
        } else if (!pad && controller.modalPresentationStyle == UIModalPresentationPopover) {
            // Some system versions insist on a popover even after requesting a sheet. Its
            // layout can be constrained to the space beside the WebView's selection.
            UIActivityViewController *activity = (UIActivityViewController *)controller;
            UINavigationController *sheet =
                [[UINavigationController alloc] initWithRootViewController:activity];
            sheet.navigationBarHidden = YES;
            sheet.modalPresentationStyle = UIModalPresentationPageSheet;
            sheet.sheetPresentationController.detents = @[
                UISheetPresentationControllerDetent.mediumDetent,
                UISheetPresentationControllerDetent.largeDetent
            ];
            sheet.sheetPresentationController.prefersGrabberVisible = YES;
            __weak UINavigationController *weakSheet = sheet;
            activity.completionWithItemsHandler =
                ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) {
                    [weakSheet dismissViewControllerAnimated:YES completion:nil];
                };
            controller = sheet;
        }
    }
    [presenter presentViewController:controller animated:YES completion:nil];
    return true;
}

void urivf_selection_action(UIView *view, bool share, NSString *text, double x, double y,
                            void (^reply)(int32_t)) {
    // The dictionary can run a nested UIKit event loop. Let the Tauri WebView callback return first.
    dispatch_async(dispatch_get_main_queue(), ^{
        reply(urivf_present_selection_action(view, share, text, x, y));
    });
}
