import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts', core: 'src/core.ts', browser: 'src/browser.ts',
    node: 'src/node.ts', skills: 'src/skills.ts', mcp: 'src/mcp.ts',
    'node-mcp': 'src/node-mcp.ts', testing: 'src/testing.ts', providers: 'src/providers.ts', images: 'src/images.ts'
  },
  format: ['esm'],
  target: 'es2022',
  platform: 'neutral',
  removeNodeProtocol: false,
  external: [/^node:/],
  dts: true,
  sourcemap: true,
  splitting: false,
  clean: true
});
