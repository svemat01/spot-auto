const minimumLineCoverage = 75;
const minimumFunctionCoverage = 75;

const lcov = await Bun.file(new URL('../coverage/lcov.info', import.meta.url)).text();
let totalLines = 0;
let coveredLines = 0;
let totalFunctions = 0;
let coveredFunctions = 0;

for (const line of lcov.split('\n')) {
  if (line.startsWith('DA:')) {
    const hits = Number(line.split(',')[1]);
    totalLines += 1;
    if (hits > 0) coveredLines += 1;
  }
  if (line.startsWith('FNF:')) totalFunctions += Number(line.slice('FNF:'.length));
  if (line.startsWith('FNH:')) coveredFunctions += Number(line.slice('FNH:'.length));
}

const lineCoverage = (coveredLines / totalLines) * 100;
const functionCoverage = (coveredFunctions / totalFunctions) * 100;
if (Number.isNaN(lineCoverage) || Number.isNaN(functionCoverage))
  throw new Error('LCOV report did not contain line and function coverage data.');
console.log(
  `Coverage: ${lineCoverage.toFixed(2)}% lines, ${functionCoverage.toFixed(2)}% functions.`,
);
if (lineCoverage < minimumLineCoverage || functionCoverage < minimumFunctionCoverage)
  throw new Error(
    `Coverage must be at least ${minimumLineCoverage}% lines and ${minimumFunctionCoverage}% functions.`,
  );
