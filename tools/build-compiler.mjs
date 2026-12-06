import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['vendor/mindar/compiler-entry.js'],
  bundle: true,
  format: 'esm',
  minify: true,
  target: ['es2020'],
  outfile: 'vendor/mindar/compiler.js',
  nodePaths: [process.env.ESBUILD_NODE_PATH || undefined].filter(Boolean),
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
