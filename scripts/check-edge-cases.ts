import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const catalogue = readFileSync(path.join(root, 'EDGE_CASES.md'), 'utf8');
const ids = [...catalogue.matchAll(/^\|\s*([A-Z]+-\d+)\s*\|/gm)].map((match) => match[1]!);
const testsRoot = path.join(root, 'tests');
const testFiles: string[] = [];

function visit(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      visit(fullPath);
    } else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
      testFiles.push(fullPath);
    }
  }
}

if (ids.length === 0) {
  throw new Error('No edge-case IDs found in EDGE_CASES.md');
}
visit(testsRoot);

const testSources = testFiles.map((file) => readFileSync(file, 'utf8'));
const missing = [...new Set(ids)].filter((id) => {
  const prefix = id.toLowerCase();
  return !testSources.some((source) => {
    const testNames = source.matchAll(/\b(?:it|test)(?:\.(?:skip|only|todo))?\s*\(\s*(['"`])([^'"`]+)\1/g);
    for (const [, , title] of testNames) {
      if (title?.startsWith(prefix) && (title.length === prefix.length || /\s|-/.test(title[prefix.length]!))) {
        return true;
      }
    }
    return false;
  });
});

if (missing.length > 0) {
  console.error(`Missing edge-case tests (${missing.length}/${new Set(ids).size}):`);
  for (const id of missing) console.error(`  ${id}`);
  process.exitCode = 1;
} else {
  console.log(`All ${new Set(ids).size} edge cases have matching test names.`);
}
