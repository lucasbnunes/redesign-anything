# css-rule-injection Specification

## Purpose

Applies locally stored redesign rules to HTTP(S) pages with cached startup injection, deterministic reconciliation, origin pauses, and resilience to dynamic DOM and URL changes.

## Requirements

### Requirement: Injection starts before page scripts
The extension SHALL run its lightweight CSS injector on HTTP and HTTPS pages at `document_start`, without loading React or other UI code in the content-script startup path.

#### Scenario: Matching page navigation
- **WHEN** Chrome loads an HTTP or HTTPS page covered by the manifest
- **THEN** the injector starts at `document_start` before ordinary page scripts execute and without mounting a user interface

### Requirement: Matching cached CSS restores synchronously
Before awaiting extension storage, the injector SHALL synchronously read the same-origin `__redesign_anything_cache__` entry and attach cached eligible rules that match the current URL in cascade order unless that origin is paused.

#### Scenario: Warm cached reload
- **WHEN** a reload has valid cached rules matching its URL and the origin is not paused
- **THEN** each rule is restored as a `<style data-redesign-id="...">` element without waiting for `chrome.storage.local`

#### Scenario: Cached rules for another route
- **WHEN** a cache entry contains rules from another URL on the same origin that do not match the current URL
- **THEN** the injector does not attach those rules during synchronous restoration

### Requirement: Cache failures do not disable injection
The injector SHALL ignore malformed cache data and continue with extension-storage reconciliation when origin storage is malformed, unavailable, or denied.

#### Scenario: Origin storage access throws
- **WHEN** reading or writing `window.localStorage` raises a browser security or storage error
- **THEN** the injector catches the error and continues applying authoritative rules from `chrome.storage.local`

### Requirement: Extension storage is authoritative
After startup restoration, the injector SHALL reconcile style elements against validated active rules from `chrome.storage.local` and the current URL, adding, updating, removing, and reordering elements to exactly match the eligible cascade.

#### Scenario: Stored rule differs from cache
- **WHEN** extension storage contains a changed stylesheet, disabled rule, deleted rule, or different set of URL matches
- **THEN** reconciliation replaces stale CSS and removes or reorders cached elements to match the stored state

#### Scenario: No rules match
- **WHEN** no active stored rule matches the current URL or the origin is paused
- **THEN** no extension-owned style elements remain attached to the page

### Requirement: Origin pauses preserve rule settings
The injector SHALL pause all matching CSS for origins listed in `pausedOrigins` without changing individual rule `enabled` values, and SHALL restore the current matching cascade when the origin is unpaused.

#### Scenario: Origin is paused
- **WHEN** `window.location.origin` is present in `pausedOrigins`
- **THEN** all extension-owned CSS is absent for that origin even though individual rules remain enabled

#### Scenario: Origin resumes
- **WHEN** the origin is removed from `pausedOrigins`
- **THEN** matching active rules are reapplied in deterministic cascade order without reloading the page

### Requirement: Reconciliation refreshes the startup cache
After authoritative reconciliation or a relevant storage change, the injector SHALL update the current origin's cache with pause state and sufficient rule data and CSS to repeat synchronous matching and ordering on a later document start.

#### Scenario: Successful rule reconciliation
- **WHEN** storage reconciliation produces a new applicable rule set or pause state
- **THEN** the same-origin cache records that state for the next navigation without changing rules stored in `chrome.storage.local`

### Requirement: Stored changes update open pages
The injector SHALL respond to changes to rules or `pausedOrigins` in `chrome.storage.local` by reconciling the current page without requiring a reload or an MCP server connection.

#### Scenario: Rule CSS changes while page is open
- **WHEN** a matching rule's CSS is changed in extension storage
- **THEN** the open page reflects the new CSS and its cache is refreshed

### Requirement: Extension styles survive host DOM changes
The injector SHALL restore any extension-owned style element removed by the host page and keep the complete extension style cascade after host stylesheets at the end of `document.documentElement` without creating duplicate rule elements.

#### Scenario: Hydration removes a rule
- **WHEN** the host page removes an injected style element during hydration or another DOM mutation
- **THEN** the injector reattaches that rule in its correct cascade position

#### Scenario: Host appends a stylesheet
- **WHEN** the host appends a style or stylesheet link after the extension cascade
- **THEN** the injector moves the extension cascade back to the end of `document.documentElement` in deterministic rule order

### Requirement: Same-document navigation reevaluates rules
The injector SHALL detect same-document URL changes, including history-state and fragment navigation, and immediately reconcile the applicable rules for the new URL.

#### Scenario: SPA route changes
- **WHEN** a page changes its URL through the Navigation API, history state, `popstate`, or a fragment change without a full reload
- **THEN** rules that no longer match are removed and newly matching stored rules are applied in cascade order
