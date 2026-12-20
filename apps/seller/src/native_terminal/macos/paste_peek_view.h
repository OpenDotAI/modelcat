#ifndef MODELCAT_PASTE_PEEK_VIEW_H
#define MODELCAT_PASTE_PEEK_VIEW_H

#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^ModelCatPastePeekActionBlock)(NSString *action);

@interface ModelCatPastePeekView : NSView

- (instancetype)initWithImageData:(NSData *)imageData
                            title:(NSString *)title
                             meta:(NSString *)meta
                           isDark:(BOOL)isDark
                         onAction:(ModelCatPastePeekActionBlock)onAction;

- (NSSize)preferredSizeForMaxWidth:(CGFloat)maxWidth maxHeight:(CGFloat)maxHeight;
- (void)updateAppearanceDark:(BOOL)isDark;
- (void)invalidateAndDismissNotify:(BOOL)notify;

@end

NS_ASSUME_NONNULL_END

#endif // MODELCAT_PASTE_PEEK_VIEW_H
