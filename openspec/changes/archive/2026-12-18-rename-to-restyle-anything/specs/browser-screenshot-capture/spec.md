# Spec Delta

## MODIFIED Requirements

### Requirement: Screenshot capture is available over stdio
The MCP server SHALL expose `capture_screenshot` with an optional `tabId` and optional `disableRestyle`, validated inputs, and structured browser errors.

#### Scenario: Agent discovers screenshot capture
- **WHEN** an MCP client connects over stdio and lists tools
- **THEN** `capture_screenshot` is available with both optional input fields documented

#### Scenario: Invalid screenshot input
- **WHEN** a call supplies an invalid tab ID or restyle option
- **THEN** the call fails with a useful validation error without activating tabs, changing page state, or requesting a capture

### Requirement: Temporary page controls produce clean comparisons
Before capture, the extension SHALL hide the floating widget through its capture hook and, when `disableRestyle` is true, temporarily remove injected restyle presentation without changing stored rule or origin-pause settings.

#### Scenario: Normal redesigned capture
- **WHEN** an agent captures with `disableRestyle` omitted or false
- **THEN** injected restyle CSS remains active for the image and the floating widget is absent

#### Scenario: Before-redesign capture
- **WHEN** an agent captures with `disableRestyle` set to true
- **THEN** the image shows the page without extension restyle presentation while persisted rules and pause state remain unchanged

#### Scenario: Widget is not yet installed
- **WHEN** the target page has no floating-widget capture hook
- **THEN** capture proceeds and the remaining preparation and restoration behavior still applies
