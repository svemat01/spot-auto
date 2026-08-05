import { version as packageVersion } from '../package.json';

const ref = process.env['GITHUB_REF_NAME'] ?? `v${packageVersion}`;
const version = ref.startsWith('v') ? ref : `v${ref}`;
const targets = [
  ['linux-x64', 'bun-linux-x64'],
  ['linux-x64-baseline', 'bun-linux-x64-baseline'],
  ['linux-arm64', 'bun-linux-arm64'],
  ['darwin-x64', 'bun-darwin-x64'],
  ['darwin-arm64', 'bun-darwin-arm64'],
  ['windows-x64', 'bun-windows-x64'],
] as const satisfies readonly (readonly [string, Bun.Build.CompileTarget])[];

for (const [name, target] of targets) {
  const output = `./dist/spotauto-${version}-${name}${name.startsWith('windows-') ? '.exe' : ''}`;
  const process = Bun.spawn(
    [
      'bun',
      'build',
      './src/cli.ts',
      '--compile',
      '--target',
      target,
      '--minify',
      '--define',
      `process.env.SPOTAUTO_VERSION=${JSON.stringify(version)}`,
      '--outfile',
      output,
    ],
    {
      stderr: 'inherit',
      stdout: 'inherit',
    },
  );
  if ((await process.exited) !== 0) throw new Error(`Failed to compile ${name}.`);
}
