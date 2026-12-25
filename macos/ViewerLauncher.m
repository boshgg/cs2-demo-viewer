// The signed menu bar app stays separate from the replaceable Go executable.
// Go owns browser launch, port fallback, same-version reuse and the library lock.
#import <Cocoa/Cocoa.h>

static NSString *text(NSString *zh, NSString *en) {
    return [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"] ? zh : en;
}

@interface ViewerLauncher : NSObject <NSApplicationDelegate>
@property (strong) NSStatusItem *item;
@property (strong) NSURL *folder;
@property (strong) NSTask *server;
@property (strong) dispatch_source_t quitSignal;
@property BOOL stopping;
@end

@implementation ViewerLauncher

- (NSURL *)program {
    return [self.folder URLByAppendingPathComponent:@"bin/cs2-viewer"];
}

- (BOOL)locateViewer {
    self.folder = NSBundle.mainBundle.bundleURL.URLByDeletingLastPathComponent;
    if ([NSFileManager.defaultManager isExecutableFileAtPath:self.program.path]) return YES;

    // A quarantined app may be running from App Translocation, or the user
    // may have dragged out only the .app. Never guess a path or bypass macOS.
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseDirectories = YES;
    panel.canChooseFiles = NO;
    panel.prompt = text(@"选择文件夹", @"Choose Folder");
    panel.message = text(@"请选择完整解压的 CS2 Demo Viewer 文件夹，其中应有 bin/cs2-viewer。",
                         @"Choose the extracted CS2 Demo Viewer folder containing bin/cs2-viewer.");
    [NSApp activateIgnoringOtherApps:YES];
    if ([panel runModal] != NSModalResponseOK) return NO;
    self.folder = panel.URL;
    return YES;
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    if (![self locateViewer]) {
        [NSApp terminate:nil];
        return;
    }
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
    self.item.button.image = [NSImage imageWithSystemSymbolName:@"play.circle.fill"
                                       accessibilityDescription:@"CS2 Demo Viewer"];
    self.item.button.toolTip = @"CS2 Demo Viewer";
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"CS2 Demo Viewer"];
    [menu addItemWithTitle:text(@"打开 Demo Viewer", @"Open Demo Viewer")
                    action:@selector(openViewer:) keyEquivalent:@""].target = self;
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:text(@"退出 Demo Viewer", @"Quit Demo Viewer")
                    action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
    self.item.menu = menu;
    [self openViewer:nil];

    // Command-line launches can request the same orderly exit as the menu.
    signal(SIGTERM, SIG_IGN);
    self.quitSignal = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.quitSignal, ^{ [NSApp terminate:nil]; });
    dispatch_resume(self.quitSignal);
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    if (self.item) [self openViewer:nil];
    return NO;
}

- (void)showError:(NSString *)detail {
    NSAlert *alert = [NSAlert new];
    alert.messageText = text(@"无法启动 CS2 Demo Viewer", @"Could not start CS2 Demo Viewer");
    alert.informativeText = detail;
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
    if (!self.server.running) [NSApp terminate:nil];
}

- (void)openViewer:(id)sender {
    if (self.stopping) return;
    NSTask *task = [NSTask new];
    task.executableURL = self.program;
    task.currentDirectoryURL = self.folder;
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    // Accept the same optional port and no-browser flags as Start Viewer.command.
    NSArray *args = NSProcessInfo.processInfo.arguments;
    NSMutableArray *flags = [NSMutableArray array];
    if (![args containsObject:@"-open=false"]) [flags addObject:@"-open"];
    NSUInteger port = [args indexOfObject:@"-port"];
    if (port != NSNotFound && port + 1 < args.count) {
        [flags addObjectsFromArray:@[@"-port", args[port + 1]]];
    }
    task.arguments = flags;

    __weak ViewerLauncher *owner = self;
    task.terminationHandler = ^(NSTask *finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            ViewerLauncher *app = owner;
            if (!app || app.stopping) return;
            if (finished.terminationStatus != 0) {
                [app showError:text(@"请确认已完整解压到可写目录。可使用 Start Viewer.command 查看错误详情。",
                                    @"Extract the complete ZIP to a writable folder. Run Start Viewer.command for details.")];
            } else if (finished == app.server) {
                [NSApp terminate:nil];
            }
        });
    };
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        [self showError:error.localizedDescription];
        return;
    }
    // A repeat launch opens the browser through the running viewer and
    // returns immediately. It must never replace the task we own.
    if (!self.server.running) self.server = task;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    self.stopping = YES;
    if (self.server.running) {
        // NSTask sends SIGINT to its process group, including a new Go
        // process started by an in-place update. Let it finish saving data.
        [self.server interrupt];
        [self.server waitUntilExit];
    }
    return NSTerminateNow;
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        __attribute__((objc_precise_lifetime)) ViewerLauncher *delegate = [ViewerLauncher new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
