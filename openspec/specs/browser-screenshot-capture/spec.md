# browser-screenshot-capture Specification

## Purpose

Gives MCP agents reliable PNG images of selected browser tabs while respecting Chrome capture quotas and leaving the user's tabs, redesigns, and widgets unchanged.

## Requirements

### Requirement: Screenshot capture is available over stdio
The MCP server SHALL expose `capture_screenshot` with an optional `tabId` and optional `disableRedesign`, validated inputs, and structured browser errors.

#### Scenario: Agent discovers screenshot capture
- **WHEN** an MCP client connects over stdio and lists tools
- **THEN** `capture_screenshot` is available with both optional input fields documented

#### Scenario: Invalid screenshot input
- **WHEN** a call supplies an invalid tab ID or redesign option
- **THEN** the call fails with a useful validation error without activating tabs, changing page state, or requesting a capture

### Requirement: Screenshots return rendered PNG images
A successful call SHALL return a base64-encoded PNG as MCP image content with an `image/png` media type for the resolved target tab.

#### Scenario: Current page is captured
- **WHEN** an agent requests a screenshot without `tabId` and a standard browser window has an active tab
- **THEN** the tool captures the visible viewport of the active tab in the last-focused standard window and returns PNG image content

#### Scenario: Selected page is captured
- **WHEN** an agent supplies an existing capture-capable `tabId`
- **THEN** the tool returns an image of that tab rather than an unrelated active tab

### Requirement: Capture requests respect the browser quota
The extension SHALL serialize capture operations so visible-tab capture calls start at least 550 ms apart, including calls for different target tabs.

#### Scenario: Two captures arrive together
- **WHEN** two capture requests are pending at the same time
- **THEN** the second visible-tab capture does not start until at least 550 ms after the first starts

#### Scenario: Capture fails before browser capture
- **WHEN** a queued request fails during validation or tab preparation
- **THEN** later requests remain serialized and quota spacing is based on actual visible-tab capture attempts

### Requirement: Hidden targets fail before any state change
When the resolved target tab is not visible in its window, or its window is minimized, the tool SHALL reject the capture before any preparation with the structured error `capture_target_hidden`. The message SHALL name the hidden-target cause and the user action that fixes it, and the rejection SHALL change no tab activation, page control, or stored redesign state.

#### Scenario: Target window is minimized
- **WHEN** the resolved target tab belongs to a minimized window
- **THEN** the call fails with `capture_target_hidden` and a message that names the hidden window and asks the user to show it before retrying

#### Scenario: Target tab is not visible
- **WHEN** the resolved target tab is not visible in its window, for example because another window fully covers it
- **THEN** the call fails with `capture_target_hidden` before the extension activates the tab or prepares the page

#### Scenario: Fail-fast rejection touches no state
- **WHEN** a capture is rejected because the target is hidden
- **THEN** the extension activates no tab, hides no widget, suppresses no redesign presentation, and starts no visible-tab capture attempt

#### Scenario: Visible target is unaffected
- **WHEN** the resolved target tab is visible in a non-minimized window, even when its window is not focused
- **THEN** the capture proceeds through the existing activation and preparation behavior

### Requirement: Background targets are activated temporarily
Before capturing a background target, the extension SHALL record the previously active tab, activate the target, and allow at least 50 ms for the switch to settle; after capture it SHALL restore the previous active tab when it still exists.

#### Scenario: Background tab capture completes
- **WHEN** the selected target is not active and another tab was active before the operation
- **THEN** the target becomes active before capture and the previously active tab becomes active again afterward

#### Scenario: Target tab is already active
- **WHEN** the selected target is already active in the appropriate window
- **THEN** the capture avoids unnecessary tab activation and leaves the active tab unchanged

### Requirement: Temporary page controls produce clean comparisons
Before capture, the extension SHALL hide the floating widget through its capture hook and, when `disableRedesign` is true, temporarily remove injected redesign presentation without changing stored rule or origin-pause settings.

#### Scenario: Normal redesigned capture
- **WHEN** an agent captures with `disableRedesign` omitted or false
- **THEN** injected redesign CSS remains active for the image and the floating widget is absent

#### Scenario: Before-redesign capture
- **WHEN** an agent captures with `disableRedesign` set to true
- **THEN** the image shows the page without extension redesign presentation while persisted rules and pause state remain unchanged

#### Scenario: Widget is not yet installed
- **WHEN** the target page has no floating-widget capture hook
- **THEN** capture proceeds and the remaining preparation and restoration behavior still applies

### Requirement: Capture waits for the compositor
After tab activation and temporary page controls are applied, the target content script SHALL complete two sequential `requestAnimationFrame` callbacks before the extension asks Chrome to capture the visible tab. When the barrier does not complete within its bounded wait, the tool SHALL return a failure whose message states the frames completed, the page visibility and focus state at the deadline, and that the temporary capture state was restored and a retry is safe.

#### Scenario: Page changes need a paint
- **WHEN** widget hiding or redesign suppression changes rendered page state
- **THEN** Chrome capture begins only after the double-animation-frame barrier has completed

#### Scenario: Paint barrier cannot complete
- **WHEN** the content script cannot execute or the paint barrier does not complete within its bounded wait
- **THEN** the tool returns an error instead of claiming a successful fresh capture

#### Scenario: Barrier timeout reports observed facts
- **WHEN** the paint barrier does not complete within its bounded wait while the target tab remains visible
- **THEN** the failure message states how many frames completed, the page visibility and focus state at the deadline, and that the temporary capture state was restored and a retry is safe

### Requirement: Every capture attempt restores temporary state
The extension SHALL restore widget visibility, injected redesign presentation, and applicable prior tab activation after success or failure and SHALL leave no persistent capture override.

#### Scenario: Browser capture fails
- **WHEN** Chrome rejects the visible-tab capture or the target disappears during the operation
- **THEN** the tool reports the failure and restores any page and tab state that it changed before the failure

#### Scenario: Original active tab disappears
- **WHEN** the previously active tab no longer exists when restoration runs
- **THEN** the tool restores the remaining page state without creating, reopening, or selecting an unrelated tab

### Requirement: Screenshot failures are explicit
The tool SHALL return structured errors when no extension is connected, no eligible target exists, or the target cannot support capture rather than substituting another page or a stale image.

#### Scenario: Extension is disconnected
- **WHEN** an agent requests a screenshot while the leader has no extension connection
- **THEN** the call fails without producing an image

#### Scenario: Target cannot be captured
- **WHEN** the selected tab uses a restricted URL or cannot execute the required content-script preparation
- **THEN** the call identifies the capture failure and leaves persisted redesign state unchanged
