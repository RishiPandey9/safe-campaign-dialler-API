import { readFileSync } from 'node:fs';
import path from 'node:path';

interface VitestAssertionResult {
  title?: string;
  status?: string;
}

interface VitestReport {
  testResults?: { assertionResults?: VitestAssertionResult[] }[];
}

const root = process.cwd();
const catalogue = readFileSync(path.join(root, 'EDGE_CASES.md'), 'utf8');
const ids = [...new Set([...catalogue.matchAll(/^\|\s*([A-Z]+-\d+)\s*\|/gm)].map((match) => match[1]!))];
const reportPath = path.resolve(root, process.argv[2] ?? '.vitest-report.json');

if (ids.length === 0) {
  throw new Error('No edge-case IDs found in EDGE_CASES.md');
}

let report: VitestReport;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8')) as VitestReport;
} catch (error) {
  throw new Error(
    `Could not read Vitest JSON report at ${reportPath}. Run \`pnpm test:all\` first.`,
    { cause: error },
  );
}

const passedTitles = (report.testResults ?? [])
  .flatMap((suite) => suite.assertionResults ?? [])
  .filter((test) => test.status === 'passed')
  .map((test) => test.title?.toLowerCase() ?? '');

const missing = ids.filter((id) => {
  const prefix = id.toLowerCase();
  return !passedTitles.some(
    (title) => title.startsWith(prefix) && (title.length === prefix.length || /\s|-/.test(title[prefix.length]!)),
  );
});

if (missing.length > 0) {
  console.error(`Edge cases without a passing test (${missing.length}/${ids.length}):`);
  for (const id of missing) console.error(`  ${id}`);
  process.exitCode = 1;
} else {
  console.log(`All ${ids.length} edge cases have passing test names.`);
}
