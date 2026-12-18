# Spec Delta

## MODIFIED Requirements

### Requirement: Matching cached CSS restores synchronously
Before awaiting extension storage, the injector SHALL synchronously read the same-origin `__restyle_anything_cache__` entry and attach cached eligible rules that match the current URL in cascade order unless that origin is paused.

#### Scenario: Warm cached reload
- **WHEN** a reload has valid cached rules matching its URL and the origin is not paused
- **THEN** each rule is restored as a `<style data-restyle-id="...">` element without waiting for `chrome.storage.local`

#### Scenario: Cached rules for another route
- **WHEN** a cache entry contains rules from another URL on the same origin that do not match the current URL
- **THEN** the injector does not attach those rules during synchronous restoration
