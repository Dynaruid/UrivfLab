// SPDX-License-Identifier: BSD-3-Clause
#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#import <objc/runtime.h>
#include <stdbool.h>
#if TARGET_OS_IOS
#import <UIKit/UIKit.h>
typedef UIView UrivfMenuView;
#else
#import <AppKit/AppKit.h>
typedef NSView UrivfMenuView;
#endif

typedef NS_ENUM(int32_t, UrivfMenuResult) {
    UrivfMenuDismissed = -1,
    UrivfMenuUnavailable = -2,
    UrivfMenuClosedByOwner = -3,
};
typedef void (^UrivfMenuEvent)(uint32_t revision, int32_t index);
@interface UrivfSelectionMenu : NSObject
@property(nonatomic, weak) UrivfMenuView *view;
@property(nonatomic, copy) NSString *owner;
#if TARGET_OS_IOS
@property(nonatomic, copy) NSString *selectedText;
#endif
@property(nonatomic, copy) UrivfMenuEvent event;
@property(nonatomic, copy) NSArray<NSDictionary *> *items;
@property(nonatomic) uint32_t revision;
@property(nonatomic) CGRect anchor;
- (void)present;
- (void)refreshItems:(BOOL)changed;
- (void)close;
@end

UrivfSelectionMenu *urivf_current_menu(UrivfMenuView *view);
void urivf_retire_menu(UrivfSelectionMenu *menu, UrivfMenuResult result);
bool urivf_selection_supported(void);
