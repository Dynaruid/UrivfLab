// SPDX-License-Identifier: BSD-3-Clause
#import "selection_menu.h"

static char urivfMenuKey;
UrivfSelectionMenu *urivf_current_menu(UrivfMenuView *view) {
    return objc_getAssociatedObject(view, &urivfMenuKey);
}

void urivf_retire_menu(UrivfSelectionMenu *menu, UrivfMenuResult result) {
    if (!menu || urivf_current_menu(menu.view) != menu)
        return;
    UrivfMenuEvent event = menu.event;
    menu.event = nil;
    objc_setAssociatedObject(menu.view, &urivfMenuKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [menu close];
    if (event && result != UrivfMenuClosedByOwner)
        event(menu.revision, result);
}

void urivf_selection_close(UrivfMenuView *view, NSString *owner) {
    UrivfSelectionMenu *menu = urivf_current_menu(view);
    if ([menu.owner isEqualToString:owner])
        urivf_retire_menu(menu, UrivfMenuClosedByOwner);
}

bool urivf_selection_menu(UrivfMenuView *view, NSString *owner, NSString *json, bool open,
                          UrivfMenuEvent event) {
    if (!urivf_selection_supported() || !view.window)
        return false;
    NSDictionary *data =
        [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding]
                                        options:0
                                          error:NULL];
    if (!data)
        return false;
    UrivfSelectionMenu *menu = urivf_current_menu(view);
    if (open) {
        urivf_retire_menu(menu, UrivfMenuDismissed);
        menu = [UrivfSelectionMenu new];
        menu.owner = owner;
        menu.view = view;
        menu.event = event;
    } else if (![menu.owner isEqualToString:owner]) {
        return false;
    }
#if TARGET_OS_IOS
    menu.selectedText = data[@"selectedText"];
    CGFloat scale = view.window.screen.scale;
#else
    CGFloat scale = view.window.backingScaleFactor;
#endif
    NSDictionary *above = data[@"above"], *below = data[@"below"];
    CGFloat x = [above[@"x"] doubleValue] / scale + CGRectGetMinX(view.bounds);
    CGFloat y = [above[@"y"] doubleValue] / scale;
    CGFloat height = MAX(1, ([below[@"y"] doubleValue] - [above[@"y"] doubleValue]) / scale);
#if !TARGET_OS_IOS
    if (!view.flipped)
        y = CGRectGetHeight(view.bounds) - y - height;
#endif
    y += CGRectGetMinY(view.bounds);
    menu.anchor = CGRectIntersection(CGRectMake(x, y, 1, height), view.bounds);
    if (CGRectIsEmpty(menu.anchor)) {
        if (!open)
            urivf_retire_menu(menu, UrivfMenuUnavailable);
        return false;
    }
    BOOL changed = menu.revision != [data[@"revision"] unsignedIntValue];
    menu.items = data[@"items"];
    menu.revision = [data[@"revision"] unsignedIntValue];
    if (open) {
        objc_setAssociatedObject(view, &urivfMenuKey, menu, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [menu present];
    } else {
        [menu refreshItems:changed];
    }
    return true;
}
