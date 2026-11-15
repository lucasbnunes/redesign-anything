# browser-page-inspection Specification

## Purpose

Gives MCP agents a validated view of open browser tabs and live HTTP(S) pages so they can inspect page structure, rendered styles, and element geometry.

## Requirements

### Requirement: Browser inspection tools are available over stdio
The MCP server SHALL expose `list_tabs`, `inspect_dom`, and `get_computed_styles` with validated inputs and structured errors.

#### Scenario: Agent discovers inspection tools
- **WHEN** an MCP client connects over stdio and lists tools
- **THEN** all three inspection tools are available with their optional and required input fields

#### Scenario: Invalid inspection input
- **WHEN** a call supplies an invalid tab ID, CSS selector, depth, or style-property list
- **THEN** the call fails with a useful validation error and does not change browser or rule state

### Requirement: Agents can discover open tabs
`list_tabs` SHALL return each discoverable tab's `tabId`, `windowId`, `url`, `title`, `active` state, and IDs of enabled rules matching its URL.

#### Scenario: Open tabs are listed
- **WHEN** an agent calls `list_tabs` while tabs are open and rule state is available
- **THEN** each result identifies the tab and its current matching enabled rules, including an empty ID list when no rules match

#### Scenario: Tab has an unsupported URL
- **WHEN** an open tab cannot host the extension content script because of its URL scheme
- **THEN** its listing still identifies the available tab metadata without implying that page inspection will succeed

### Requirement: Omitted tab IDs select the user's current tab
Page inspection calls SHALL use the supplied `tabId`, or select the active tab in the last-focused standard browser window when `tabId` is omitted.

#### Scenario: Explicit tab is inspected
- **WHEN** an agent supplies the ID of an existing inspectable tab
- **THEN** the server returns information for that tab rather than the currently active tab

#### Scenario: Current tab is inspected by default
- **WHEN** an agent omits `tabId` and a standard browser window has an active tab
- **THEN** the server inspects the active tab in the last-focused standard window

#### Scenario: No target can be selected
- **WHEN** the supplied tab no longer exists or no eligible active tab can be resolved
- **THEN** the call fails with a structured target error and does not fall back to an unrelated tab

### Requirement: DOM results are compact and safe to inspect
`inspect_dom` SHALL optionally scope output to a CSS selector and depth, and SHALL return tag names, IDs, classes, ARIA roles, landmark attributes, and bounded text previews while pruning scripts, styles, hidden content, and raw SVG path data.

#### Scenario: Page structure is inspected
- **WHEN** an agent inspects a rendered page with default options
- **THEN** the response preserves useful structural and accessibility information without script or stylesheet source, non-rendered content, or SVG path payloads

#### Scenario: Inspection is scoped
- **WHEN** an agent supplies a selector, maximum depth, or attribute inclusion option
- **THEN** the response is limited accordingly instead of returning unrelated page content

### Requirement: Computed styles include layout geometry
`get_computed_styles` SHALL return computed styles, inline styles, and each element's bounding rectangle width, height, top, and left for no more than the first 10 matches of the required selector.

#### Scenario: Requested properties are read
- **WHEN** an agent supplies a selector and a property list matching several rendered elements
- **THEN** each returned element includes the requested computed values, its inline declarations, and its current bounding rectangle

#### Scenario: More than 10 elements match
- **WHEN** a selector matches more than 10 elements
- **THEN** the response contains at most 10 results in document order and never serializes the remaining matches

#### Scenario: Selector has no matches
- **WHEN** a valid selector matches no elements
- **THEN** the tool succeeds with an empty result set

### Requirement: Browser inspection failures are explicit
Inspection tools SHALL return structured errors when the extension is disconnected, the target cannot host a content script, the content listener is unavailable, or a browser request does not complete within its bounded wait.

#### Scenario: MCP server is online but extension is offline
- **WHEN** an agent calls a browser inspection tool without a connected extension
- **THEN** the call reports that browser inspection is unavailable rather than returning fabricated or cached page data

#### Scenario: Target cannot be inspected
- **WHEN** the selected tab uses a restricted URL or has no reachable inspection listener
- **THEN** the call identifies the failed target and does not redirect the request to another tab
