import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import http from 'node:http'
import https from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'

function removeModuleType(): Plugin {
  return {
    name: 'remove-module-type',
    apply: 'build',
    transformIndexHtml(html) {
      return html
        .replace(/<script type="module"/g, '<script defer')
        .replace(/ crossorigin/g, '')
    },
  }
}

function dynamicProxy(): Plugin {
  return {
    name: 'dynamic-proxy',
    configureServer(server) {
      server.middlewares.use('/svws-proxy', (req, res, next) => {
        const targetBase = req.headers['x-proxy-target'] as string | undefined
        if (!targetBase) return next()

        const targetUrl = new URL(req.url ?? '/', targetBase)
        const headers: Record<string, string | string[]> = {}
        for (const [k, v] of Object.entries(req.headers)) {
          if (k === 'x-proxy-target' || k === 'host') continue
          if (v !== undefined) headers[k] = v as string | string[]
        }
        headers['host'] = targetUrl.host

        const options = {
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80'),
          path: targetUrl.pathname + targetUrl.search,
          method: req.method,
          headers,
          rejectUnauthorized: false,
        }

        const transport = targetUrl.protocol === 'https:' ? https : http
        const proxyReq = transport.request(options, (proxyRes) => {
          res.writeHead(proxyRes.statusCode!, proxyRes.headers as Record<string, string | string[]>)
          proxyRes.pipe(res)
        })
        proxyReq.on('error', () => { res.writeHead(502); res.end('Proxy error') })
        req.pipe(proxyReq)
      })
    },
  }
}

/** Liest /config/db/schemata des SVWS-Servers serverseitig (kein CORS, selbstsignierte Zertifikate erlaubt). */
function schemaListProxy(): Plugin {
  const sendJson = (res: ServerResponse, status: number, payload: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(payload))
  }
  const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })

  return {
    name: 'svws-schema-proxy',
    configureServer(server) {
      server.middlewares.use('/api/svws/schemas', async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'Nur POST wird unterstützt.' })

        let baseUrl: URL
        let trustSelfSigned: boolean
        try {
          const body = JSON.parse(await readBody(req)) as { baseUrl?: unknown, trustSelfSigned?: unknown }
          if (typeof body.baseUrl !== 'string' || typeof body.trustSelfSigned !== 'boolean') throw new Error('Parameter')
          baseUrl = new URL(body.baseUrl.trim().replace(/\/+$/, ''))
          if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') throw new Error('Protokoll')
          trustSelfSigned = body.trustSelfSigned
        } catch {
          return sendJson(res, 400, { error: 'Ungültige Parameter.' })
        }

        const isHttps = baseUrl.protocol === 'https:'
        const target = new URL(`${baseUrl.pathname.replace(/\/+$/, '')}/config/db/schemata`, baseUrl)
        const upstream = (isHttps ? https : http).request(target, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeout: 5000,
          rejectUnauthorized: isHttps ? !trustSelfSigned : undefined,
        }, (response) => {
          const chunks: Buffer[] = []
          response.on('data', (c: Buffer) => chunks.push(c))
          response.on('end', () => {
            const status = response.statusCode ?? 502
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(status >= 200 && status < 300 ? Buffer.concat(chunks) : JSON.stringify({ error: `Status ${status}` }))
          })
        })
        upstream.on('timeout', () => upstream.destroy(new Error('Zeitüberschreitung')))
        upstream.on('error', error => {
          if (!res.headersSent) sendJson(res, 502, { error: error.message })
        })
        upstream.end()
      })
    },
  }
}

export default defineConfig({
  plugins: [vue(), removeModuleType(), dynamicProxy(), schemaListProxy()],
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        format: 'iife',
      },
    },
  },
  test: {
    environment: 'node',
  },
})
