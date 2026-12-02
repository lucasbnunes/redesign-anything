/**
 * Content-script entry for the floating control.
 *
 * CRXJS builds this entry with its async loader, so the toggle loads after
 * `document_start` and keeps Vite HMR during development. The injector entry
 * is the standalone `main.iife.ts` script.
 */
import { startUiEntry } from "./ui-startup";

startUiEntry();
