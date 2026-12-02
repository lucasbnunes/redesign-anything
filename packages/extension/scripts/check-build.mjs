/**
 * Post-build contract check for the two content-script entries.
 *
 * The flash-of-unstyled-content regression this checks for was invisible in
 * source: CRXJS wrapped the injector in an async loader and the manifest
 * referenced that loader. These assertions inspect the actual build output.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const extensionRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(extensionRoot, "dist");
const manifestPath = join(dist, "manifest.json");

const errors = [];

function describeEntries(entries) {
	return entries
		.map((entry) => `${entry.run_at}: ${(entry.js ?? []).join(", ")}`)
		.join("; ");
}

function checkFileExists(file) {
	const path = join(dist, file);
	if (!existsSync(path)) {
		errors.push(`referenced file does not exist: ${file}`);
		return null;
	}
	return path;
}

if (!existsSync(manifestPath)) {
	console.error(
		`[check-build] ${manifestPath} is missing. Run the extension build first.`,
	);
	process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const entries = Array.isArray(manifest.content_scripts)
	? manifest.content_scripts
	: [];

const startEntries = entries.filter(
	(entry) => entry.run_at === "document_start",
);
const idleEntries = entries.filter((entry) => entry.run_at === "document_idle");

if (startEntries.length === 0) {
	errors.push("no document_start content-script entry exists");
}

if (idleEntries.length === 0) {
	errors.push("no document_idle content-script entry exists");
}

const standaloneFiles = [];

for (const entry of startEntries) {
	for (const file of entry.js ?? []) {
		if (/loader/i.test(file)) {
			errors.push(
				`document_start entry references a loader instead of a standalone script: ${file}`,
			);
			continue;
		}
		if (checkFileExists(file) !== null) {
			standaloneFiles.push(file);
		}
	}
}

let loaderEntries = 0;
for (const entry of idleEntries) {
	for (const file of entry.js ?? []) {
		if (/loader/i.test(file) && checkFileExists(file) !== null) {
			loaderEntries += 1;
		}
	}
}

if (idleEntries.length > 0 && loaderEntries === 0) {
	errors.push(
		`no document_idle entry is loader-based (${describeEntries(idleEntries)})`,
	);
}

const forbiddenMarkers = [
	{ label: "React", pattern: /react/i },
	{ label: "JSX runtime", pattern: /jsx[-_]?runtime/i },
	{ label: "FloatingToggle", pattern: /FloatingToggle/ },
	{ label: "floating-toggle", pattern: /floating-toggle/i },
	{ label: "dynamic import", pattern: /\bimport\s*\(/ },
];

for (const file of standaloneFiles) {
	const source = readFileSync(join(dist, file), "utf8");
	for (const marker of forbiddenMarkers) {
		if (marker.pattern.test(source)) {
			errors.push(
				`standalone bundle ${file} contains a ${marker.label} marker`,
			);
		}
	}
}

if (errors.length > 0) {
	console.error("[check-build] Content-script build contract failed:");
	for (const error of errors) {
		console.error(`  - ${error}`);
	}
	process.exit(1);
}

console.log(
	`[check-build] OK: ${standaloneFiles.join(", ")} is standalone at document_start; ` +
		`${loaderEntries} loader-based document_idle entry; no UI markers in the startup bundle.`,
);
