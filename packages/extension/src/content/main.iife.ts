/**
 * Standalone content-script entry for Redesign Anything.
 *
 * The `.iife` filename convention makes CRXJS build this entry as one
 * synchronous IIFE file and reference it directly from the manifest, so the
 * injector runs at `document_start` without an async loader. The module is
 * intentionally free of React and every UI import; the floating control is a
 * separate `document_idle` entry that learns eligibility state through DOM
 * events.
 */
import { startContentScript } from "./startup";

startContentScript();
