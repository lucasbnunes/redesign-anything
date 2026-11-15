# Tasks

## 1. Shared browser RPC contracts

- [x] 1.1 Add Zod schemas and inferred types for tab descriptors, DOM nodes, computed-style and geometry results, screenshot results, and the four tool parameter sets; export them from `packages/shared/src` and verify focused schema tests cover defaults, valid values, and invalid selectors, IDs, depths, and properties.
- [x] 1.2 Add the four operations to `RpcOperationSchema` and define versioned, correlated `browser-request` and success/error `browser-response` WebSocket messages; extend the RPC and WebSocket tests to verify round trips, request-ID correlation data, PNG result validation, malformed responses, unknown operations, and unchanged rule-message compatibility.
- [x] 1.3 Run `npm test --workspace @redesign-anything/shared` and `npm run typecheck --workspace @redesign-anything/shared` and verify both commands pass before downstream packages consume the contracts.

## 2. Content-script inspection and temporary capture state

- [ ] 2.1 Implement the plain-JSON DOM serializer in `packages/extension/src/content/inspector.ts` with selector scope, default/maximum depth, safe attribute options, 160-character text and 200-node bounds, accessibility details, hidden/script/style pruning, and raw SVG path removal; verify focused `happy-dom` tests for every filter, option, and bound pass without adding React to the content import graph.
- [ ] 2.2 Implement computed-style, inline-style, and bounding-rect reads in document order with the 10-element cap, requested-property filtering, invalid-selector errors, and empty-match success; verify focused tests cover more than 10 matches, geometry, and selector failures.
- [ ] 2.3 Add an independent `StyleInjector` capture-suppression token plus a no-op-safe widget hook registration and capture-start/capture-end events, integrated with reconciliation and mutation restoration; verify tests prove that new or reattached styles stay suppressed during capture, release preserves the latest route/rules/durable pause, storage and cache remain unchanged, and absent and fixture-registered widget hooks both work.
- [ ] 2.4 Start a lightweight content message listener for inspection plus capture preparation/restoration and enforce the sequential double-`requestAnimationFrame` barrier with bounded errors; verify message tests cover listener routing, frame ordering before acknowledgement, restoration, and restricted or timed-out responses through injected adapters.

## 3. Extension background browser operations

- [ ] 3.1 Add an injected-Chrome target resolver and `list_tabs` implementation with explicit IDs or active-tab selection in the last-focused normal window; verify tests cover HTTP(S) eligibility, restricted-tab metadata, enabled non-deleted `matchedRuleIds`, missing tabs, and no implicit fallback to an unrelated tab.
- [ ] 3.2 Add background browser-request dispatch, validated browser responses, bounded content messaging, and structured errors; verify background integration tests route all four request types to the correct tab and preserve unknown-request, disconnected-listener, late-response, and malformed-payload failure behavior.
- [ ] 3.3 Implement the screenshot service's single serialized queue, 550 ms visible-capture spacing based on actual capture starts, temporary activation and 50 ms settle delay, PNG data-url conversion, and calls to the content capture controller; verify fake-clock tests cover concurrent targets, activation order, pre-capture failures, and image output.
- [ ] 3.4 Wrap each capture job in scoped restoration of content state and prior active-tab state, including capture, timeout, target-loss, and original-tab-loss paths; verify failure-injection tests prove no stored rule or origin pause changes and no redesign or widget override survives completion.

## 4. MCP tools and leader/follower browser routing

- [ ] 4.1 Add a leader-side browser broker at the extension bridge boundary with unique IDs, pending-call timeouts, operation-specific validation, exactly-one-extension routing, disconnect rejection, and a separate 32 MiB WebSocket payload budget while retaining the 1 MiB HTTP request-body limit; verify integration tests correlate concurrent out-of-order results and reject ambiguous peers, malformed or oversized responses, and closed-socket calls without disturbing synchronization.
- [ ] 4.2 Thread browser operations through the application interfaces, leader/follower factories, switchable coordinator, RPC dispatch, and generalized error mapping; register all four MCP tools with text/structured inspection results and a single `image/png` image block for screenshots; verify MCP client tests discover all 11 tools, validate arguments, and receive typed results or stable errors without duplicate base64 text output.
- [ ] 4.3 Extend follower `/rpc` execution and forwarding for all four operations while retaining leader-owned extension connections; verify bridge tests cover direct and forwarded inspection, image responses, extension-disconnected errors, unknown operations, and subsequent browser calls after failover and extension reconnection.

## 5. Update the real-browser verification skill

- [ ] 5.1 Update `.agents/skills/verify-redesign-anything/fixtures/page.html` with stable structural, accessibility, long-text/depth, hidden, script/style, SVG, inline/computed-style, geometry, more-than-10-match, and capture-widget-hook targets while preserving existing probe behavior; add reusable payloads for all four tools and verify the fixture server serves every target with unchanged port ownership checks.
- [ ] 5.2 Extend `drive-extension.mjs` with deterministic CDP tab activation and Chrome numeric-tab-ID to CDP-target mapping for background-capture verification; verify two fixture tabs can be selected and restored predictably, and document in `SKILL.md` and the feature index that numeric Chrome `tabId` differs from string CDP `targetId` and the existing CDP screenshot helper does not prove MCP capture.
- [ ] 5.3 Extend `mcp-call.mjs` with `--image-out` to save returned image data into `evidence/<runId>/`, retain MCP JSON evidence, and print a concise result instead of raw base64; verify one real `capture_screenshot` call produces a decodable PNG and JSON at the documented paths while existing rule-tool calls still work.
- [ ] 5.4 Add `features/page-inspection-and-screenshots.md` and update `features/README.md` and `SKILL.md` with repeatable `list_tabs`, scoped `inspect_dom`, and `get_computed_styles` procedures, including explicit/default targets, matched rule IDs, pruning, text/depth bounds, geometry, the 10-element cap, and disconnected/restricted-tab errors; execute those procedures against the built app and retain MCP responses plus independent page or service-worker evidence.
- [ ] 5.5 Extend the new feature recipe and `SKILL.md` with normal and `disableRedesign` MCP-image comparisons, background activation/restoration, optional hook behavior, queued-capture quota evidence, failover, ambiguous-extension failures, and success/failure cleanup; execute the documented procedures and retain before/after MCP PNGs, active-tab evidence, computed-style probes, and unchanged stored-rule evidence, while marking real widget-hide verification unavailable until Slice 4.

## 6. End-to-end integration checks

- [ ] 6.1 Run `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` from the repository root and verify all commands pass and the extension and MCP server build outputs contain the new browser-operation code.
- [ ] 6.2 Run the updated `verify-redesign-anything` workflow end to end with its doctor, leader, fixture, Chromium extension, evidence, and teardown steps; verify the retained evidence covers every new tool and shows restored tabs, active redesign styles, visible widget-hook state, and no leftover verification processes or rules.
