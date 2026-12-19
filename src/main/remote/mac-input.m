// Loaded in Electron's main process so Accessibility permission belongs to Barebone.
// Only the session controller in mac.ts calls perform, after its checks pass.
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <node_api.h>

static napi_value fail(napi_env env, const char *reason) {
  napi_throw_error(env, NULL, reason);
  return NULL;
}

static napi_value front(napi_env env, napi_callback_info info) {
  napi_value value;
  napi_create_int32(env, NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, &value);
  return value;
}

static napi_value capturePermission(napi_env env, napi_callback_info info) {
  bool granted = CGPreflightScreenCaptureAccess();
  napi_value value;
  napi_get_boolean(env, granted, &value);
  return value;
}

// Only after a local click. Ask ScreenCaptureKit whether it can list displays,
// without taking a screenshot or passing any window information to JS.
static void finishDisplayCheck(napi_env env, napi_value cb, void *context, void *data) {
  if (!env || !cb) return;
  napi_value result, receiver;
  napi_create_int32(env, (int32_t)(intptr_t)data, &result);
  napi_get_undefined(env, &receiver);
  napi_call_function(env, receiver, cb, 1, &result, NULL);
}

static napi_value checkDisplays(napi_env env, napi_callback_info info) {
  napi_value cb, name, result;
  napi_threadsafe_function completion;
  size_t count = 1;
  napi_get_cb_info(env, info, &count, &cb, NULL, NULL);
  napi_create_string_utf8(env, "Barebone display check", NAPI_AUTO_LENGTH, &name);
  if (!count || napi_create_threadsafe_function(env, cb, NULL, name, 1, 1, NULL, NULL,
        NULL, finishDisplayCheck, &completion) != napi_ok)
    return fail(env, "Could not start the display check.");
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES
      completionHandler:^(SCShareableContent *content, NSError *error) {
        NSInteger code = error ? error.code : (content.displays.count ? 0 : SCStreamErrorNoDisplayList);
        napi_call_threadsafe_function(completion, (void *)(intptr_t)code, napi_tsfn_nonblocking);
        napi_release_threadsafe_function(completion, napi_tsfn_release);
      }];
  napi_get_undefined(env, &result);
  return result;
}

// What an action would reach, for the checks in mac.ts: the element under a point,
// or the focused element for keys and text. Never reads a field's value.
static id attr(AXUIElementRef element, CFStringRef key) {
  CFTypeRef value = NULL;
  if (!element || AXUIElementCopyAttributeValue(element, key, &value) != kAXErrorSuccess) return nil;
  return CFBridgingRelease(value);
}
static NSString *shortLabel(id value) {
  if (![value isKindOfClass:NSString.class]) return @"";
  return [value substringToIndex:MIN([value length], 180)];
}
static napi_value context(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value args[2], output;
    size_t count = 2;
    int32_t x, y;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (count != 2 || napi_get_value_int32(env, args[0], &x) != napi_ok ||
        napi_get_value_int32(env, args[1], &y) != napi_ok || !AXIsProcessTrusted())
      return fail(env, "Cannot check the Mac target.");
    AXUIElementRef system = AXUIElementCreateSystemWide();
    AXUIElementSetMessagingTimeout(system, 0.25);
    id target = nil;
    if (x >= 0 && y >= 0) {
      AXUIElementRef hit = NULL;
      if (AXUIElementCopyElementAtPosition(system, x, y, &hit) == kAXErrorSuccess)
        target = CFBridgingRelease(hit);
    } else {
      // Spotlight and other panels can own keyboard focus while another app stays frontmost.
      target = attr(system, kAXFocusedUIElementAttribute);
    }
    CFRelease(system);
    AXUIElementRef el = (__bridge AXUIElementRef)target;
    pid_t pid = 0;
    if (!el || AXUIElementGetPid(el, &pid) != kAXErrorSuccess || !pid)
      pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    NSRunningApplication *owner = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    NSString *title = shortLabel(attr(el, kAXTitleAttribute));
    NSDictionary *data = @{
      @"pid": @(pid),
      @"app": owner.bundleIdentifier ?: @"",
      @"role": shortLabel(attr(el, kAXRoleAttribute)),
      @"sub": shortLabel(attr(el, kAXSubroleAttribute)),
      @"label": title.length ? title : shortLabel(attr(el, kAXDescriptionAttribute)),
      @"secure": @(IsSecureEventInputEnabled())
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:data options:0 error:nil];
    if (!json) return fail(env, "Cannot read the Mac target.");
    napi_create_string_utf8(env, json.bytes, json.length, &output);
    return output;
  }
}

static void post(CGEventRef event) {
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

// Arguments are validated and converted to display points and virtual key codes in TypeScript.
static napi_value perform(napi_env env, napi_callback_info info) {
  napi_value args[8];
  size_t count = 8;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  int32_t n[7];
  if (count != 8) return fail(env, "Incomplete Mac action.");
  for (int i = 0; i < 7; ++i)
    if (napi_get_value_int32(env, args[i], &n[i]) != napi_ok)
      return fail(env, "Invalid Mac action.");
  int pid = n[0], x = n[1], y = n[2], clicks = n[3], scroll = n[4], key = n[5], flags = n[6];
  if (!AXIsProcessTrusted() || IsSecureEventInputEnabled())
    return fail(env, "Mac input unavailable. Check Accessibility and leave secure fields.");
  if (!pid || NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid)
    return fail(env, "The active app changed. Read the screen again.");
  if (clicks || scroll) {
    CGPoint point = CGPointMake(x, y);
    if (!CGRectContainsPoint(CGDisplayBounds(CGMainDisplayID()), point))
      return fail(env, "Point outside the main display.");
    post(CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, point, kCGMouseButtonLeft));
    if (scroll) {
      CGEventRef wheel = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -scroll);
      CGEventSetLocation(wheel, point);
      post(wheel);
    } else {
      for (int i = 1; i <= clicks; ++i) {
        for (int down = 1; down >= 0; --down) {
          CGEventRef event = CGEventCreateMouseEvent(NULL, down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp, point, kCGMouseButtonLeft);
          CGEventSetIntegerValueField(event, kCGMouseEventClickState, i);
          CGEventSetFlags(event, 0);
          post(event);
        }
      }
    }
  } else if (key >= 0) {
    for (int down = 1; down >= 0; --down) {
      CGEventRef event = CGEventCreateKeyboardEvent(NULL, key, down);
      CGEventSetFlags(event, flags);
      post(event);
    }
  } else {
    // Send Unicode directly. Never replace or read the user's clipboard.
    char16_t text[1001];
    size_t length;
    if (napi_get_value_string_utf16(env, args[7], text, 1001, &length) != napi_ok || !length)
      return fail(env, "Missing text.");
    for (size_t start = 0; start < length;) {
      size_t end = MIN(length, start + 20);
      if (end < length && CFStringIsSurrogateHighCharacter(text[end - 1])) --end;
      for (int down = 1; down >= 0; --down) {
        CGEventRef event = CGEventCreateKeyboardEvent(NULL, 0, down);
        CGEventSetFlags(event, 0);
        CGEventKeyboardSetUnicodeString(event, end - start, text + start);
        post(event);
      }
      start = end;
    }
  }
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
    {"front", NULL, front, NULL, NULL, NULL, napi_default, NULL},
    {"capturePermission", NULL, capturePermission, NULL, NULL, NULL, napi_default, NULL},
    {"checkDisplays", NULL, checkDisplays, NULL, NULL, NULL, napi_default, NULL},
    {"context", NULL, context, NULL, NULL, NULL, napi_default, NULL},
    {"perform", NULL, perform, NULL, NULL, NULL, napi_default, NULL}
  };
  if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok)
    return fail(env, "Could not register the Mac input driver.");
  return exports;
}
