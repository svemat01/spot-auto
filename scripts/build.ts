export {};
const version = process.env['GITHUB_REF_NAME'] ?? '0.1.0';
await Bun.build({
  entrypoints: ['./src/cli.ts'],
  compile: { target: 'bun-linux-x64' },
  minify: true,
  sourcemap: 'linked',
  outdir: './dist',
  naming: `spotauto-v${version}-linux-x64`,
});
