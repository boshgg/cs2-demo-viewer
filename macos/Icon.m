// Draw all icon resolutions from one vector design. No image assets or
// additional build tools are needed on either macOS release runner.
#import <Cocoa/Cocoa.h>

static NSColor *rgb(int v) {
    return [NSColor colorWithSRGBRed:(v >> 16) / 255.0 green:((v >> 8) & 255) / 255.0
                                blue:(v & 255) / 255.0 alpha:1];
}

static void drawTriangle(NSPoint a, NSPoint b, NSPoint c, CGFloat thickness) {
    NSBezierPath *path = [NSBezierPath bezierPath];
    [path moveToPoint:a];
    [path lineToPoint:b];
    [path lineToPoint:c];
    [path closePath];
    path.lineWidth = thickness;
    path.lineJoinStyle = NSLineJoinStyleRound;
    [path fill];
    [path stroke];
}

static BOOL render(NSString *folder, NSInteger size, NSInteger scale) {
    NSInteger px = size * scale;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:px pixelsHigh:px
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
    NSAffineTransform *transform = [NSAffineTransform transform];
    [transform scaleBy:px / 1024.0];
    [transform concat];

    NSBezierPath *base = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(100, 100, 824, 824)
                                                         xRadius:190 yRadius:190];
    [NSGraphicsContext saveGraphicsState];
    NSShadow *shadow = [NSShadow new];
    shadow.shadowOffset = NSMakeSize(0, -15);
    shadow.shadowBlurRadius = 27;
    shadow.shadowColor = [NSColor colorWithWhite:0 alpha:0.28];
    [shadow set];
    [rgb(0x101418) setFill];
    [base fill];
    [NSGraphicsContext restoreGraphicsState];
    NSGradient *bg = [[NSGradient alloc] initWithStartingColor:rgb(0x313a40) endingColor:rgb(0x101419)];
    [bg drawInBezierPath:base angle:-72];
    [[NSColor colorWithWhite:1 alpha:0.10] setStroke];
    base.lineWidth = 6;
    [base stroke];

    [rgb(0xc1f45a) set];
    NSBezierPath *ring = [NSBezierPath bezierPath];
    [ring appendBezierPathWithArcWithCenter:NSMakePoint(512, 512) radius:263
                                 startAngle:201 endAngle:494 clockwise:NO];
    ring.lineWidth = 67;
    ring.lineCapStyle = NSLineCapStyleRound;
    [ring stroke];
    drawTriangle(NSMakePoint(222, 550), NSMakePoint(396, 651), NSMakePoint(248, 756), 24);
    drawTriangle(NSMakePoint(452, 399), NSMakePoint(452, 625), NSMakePoint(636, 512), 52);
    [NSGraphicsContext restoreGraphicsState];

    NSString *name = [NSString stringWithFormat:@"icon_%ldx%ld%@.png", size, size, scale == 2 ? @"@2x" : @""];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return [png writeToFile:[folder stringByAppendingPathComponent:name] atomically:YES];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSString *folder = [NSString stringWithUTF8String:argv[1]];
        for (NSNumber *size in @[@16, @32, @128, @256, @512]) {
            if (!render(folder, size.integerValue, 1) || !render(folder, size.integerValue, 2)) return 1;
        }
    }
    return 0;
}
