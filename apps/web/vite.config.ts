import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // deepagents/browser 间接加载 picomatch。仅替换它检测 Node 平台的两个常量。
  define: { 'process.platform': JSON.stringify('browser'), 'process.version': JSON.stringify('') },
  resolve: {
    alias: {
      // picomatch 加载时读取路径分隔符，仅引入浏览器可用的路径字符串处理。
      path: fileURLToPath(import.meta.resolve('pathe')),
      // 沿用 LangSmith 自带的无上下文路径，避免初始化 Node 的 async_hooks。
      'langsmith/traceable': 'langsmith/singletons/traceable',
    },
  },
  plugins: [
    react(),
    {
      name: 'comfyshop-local-workers',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url?.split('?')[0].endsWith('.worker.ts'))
            response.setHeader('Content-Security-Policy', "connect-src 'self' data: blob:");
          next();
        });
      },
    },
    {
      name: 'comfyshop-precompress-scripts',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') continue;
            const source = Buffer.from(chunk.code);
            const variants = {
              gz: gzipSync(source, { level: 9 }),
              br: brotliCompressSync(source, {
                params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT },
              }),
            };
            for (const [extension, compressed] of Object.entries(variants)) {
              if (compressed.length < source.length) {
                this.emitFile({
                  type: 'asset',
                  fileName: chunk.fileName + '.' + extension,
                  source: compressed,
                });
              }
            }
          }
        },
      },
    },
  ],
  build: {
    license: { fileName: 'licenses/THIRD-PARTY-NOTICES.txt' },
    rolldownOptions: {
      output: {
        // 独立缓存 Three.js 的核心和 WebGL 引擎，打开 GLB 时由 Vite 并行预加载。
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /\/three\/build\/three\.core\.js$/ },
            { name: 'three-webgl', test: /\/three\/build\/three\.module\.js$/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '^/(api|downloads)(/|$)': { target: 'http://127.0.0.1:8688', changeOrigin: false } },
  },
});
