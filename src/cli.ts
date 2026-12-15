#!/usr/bin/env node
import express from "express"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import pkg from "../package.json" with { type: "json" }
import getPort, { portNumbers } from "get-port"
import open from "open"
import { describeAsyncJob, getLatestVersion, normalizeAndResolvePath } from "~/shared/util.server.ts"
import { generateVersionComparisonLink, semverCompare, promiseHelper } from "~/shared/util.ts"
import { log } from "~/server/log"
import { AnalysisManager } from "~/server/AnalysisManager"
import { getUsageText, parseArgsWithDefaults } from "~/shared/utils/args"
import { GitService } from "~/server/git-service"

const args = parseArgsWithDefaults()

if (args.help) {
  console.log(getUsageText())
  process.exit(0)
}

console.log(`Git Truck version ${pkg.version}${await getUpdateMessage()}\n`)

if (args.version) {
  process.exit(0)
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BUILD_PATH = path.join(__dirname, "build/server/index.js")
const BUILD_CLIENT_PATH = path.join(__dirname, "build/client")
const BUILD_ASSETS_PATH = path.join(__dirname, "build/client/assets")

const SERVER_APP_PATH = "./src/server/app.ts"
const DEVELOPMENT = process.env.NODE_ENV !== "production"

let PORT: number
let HMR_PORT: number | null = null

const envPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : Number.NaN
const hasValidEnvPort = Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535

if (hasValidEnvPort) {
  PORT = envPort
} else {
  if (process.env.PORT) {
    log.warn(`Invalid PORT environment variable "${process.env.PORT}". Falling back to an available port.`)
  }
  PORT = await getPort({ port: [...portNumbers(3000, 4000)] })
}

if (DEVELOPMENT) {
  HMR_PORT = await getPort({ port: [...portNumbers(24678, 24778)] })
}

const app = express()

if (DEVELOPMENT) {
  const createViteDevServer = () =>
    import("vite").then((vite) =>
      vite.createServer({
        server: {
          middlewareMode: true,
          ...(HMR_PORT
            ? {
                hmr: {
                  port: HMR_PORT,
                  clientPort: HMR_PORT
                }
              }
            : {})
        }
      })
    )

  let viteDevServer = await createViteDevServer()
  let restartPromise: Promise<void> | undefined

  app.use((req, res, next) => viteDevServer.middlewares(req, res, next))
  app.use(async (req, res, next) => {
    try {
      const source: { app: typeof app } = (await viteDevServer.ssrLoadModule(SERVER_APP_PATH)) as { app: typeof app }
      return await source.app(req, res, next)
    } catch (error) {
      if (error instanceof Error && error.message.includes("Vite module runner has been closed")) {
        restartPromise ??= viteDevServer
          .restart()
          .catch(async () => {
            await viteDevServer.close()
            viteDevServer = await createViteDevServer()
          })
          .finally(() => {
            restartPromise = undefined
          })
        await restartPromise
        const source: { app: typeof app } = (await viteDevServer.ssrLoadModule(SERVER_APP_PATH)) as { app: typeof app }
        return await source.app(req, res, next)
      }
      if (typeof error === "object" && error instanceof Error) {
        viteDevServer.ssrFixStacktrace(error)
      }
      next(error)
    }
  })
} else {
  app.use("/assets", express.static(BUILD_ASSETS_PATH, { immutable: true, maxAge: "1y" }))
  app.use(express.static(BUILD_CLIENT_PATH, { maxAge: "1h" }))
  app.use(await import(pathToFileURL(BUILD_PATH).href).then((mod) => mod.app))
}

const server = process.env.HOST ? app.listen(PORT, process.env.HOST, onListen) : app.listen(PORT, onListen)

process.once("SIGTERM", stopHandler)
process.once("SIGINT", stopHandler)

process.on("unhandledRejection", (err) => {
  const error = new Error("Unhandled Rejection", {
    cause: err instanceof Error ? err : undefined
  })
  console.error("UNHANDLED:", error)
})

async function getUpdateMessage() {
  if (process.env.NODE_ENV === "development") {
    return " (development build)"
  }

  const [latestVersion] = await promiseHelper(getLatestVersion())

  if (!latestVersion) {
    return " (offline)"
  }

  if (semverCompare(latestVersion, pkg.version) !== 1) {
    return " (latest)"
  }

  const isExperimental = pkg.version.startsWith("0.0.0")

  if (isExperimental) {
    return " (experimental build)"
  }

  return ` [!] Update available: ${latestVersion}

To update, run:
npm install -g git-truck@latest

See what's changed here:
${generateVersionComparisonLink({ currentVersion: pkg.version, latestVersion: latestVersion })}

`
}

async function stopHandler() {
  const promise = AnalysisManager.closeAllDBInstances()
  log.info("Shutting down server")
  server.close(console.error)
  log.info("Web server shut down")
  await describeAsyncJob({
    job: () => promise,
    beforeMsg: "Stopping Git Truck...",
    afterMsg: "Successfully stopped Git Truck",
    errorMsg: "Failed to stop Git Truck"
  })
  process.exit(0)
}

async function onListen() {
  const url = `http://localhost:${PORT}`
  const publicURL = new URL(process.env.PORTLESS_URL || url)

  publicURL.searchParams.set("path", args.path)
  publicURL.pathname = (await GitService.isValidGitRepo(normalizeAndResolvePath(args.path))) ? "/view" : "/browse"

  if (args.headless === undefined && process.env.NODE_ENV === "development") {
    args.headless = true
  }

  console.log(`Application available at ${publicURL.toString()}`)

  if (!args.headless) {
    log.debug(`Opening ${publicURL.toString()}`)
    await describeAsyncJob({
      job: () => open(publicURL.toString()),
      beforeMsg: "Opening Git Truck in your browser",
      afterMsg: "Opened Git Truck in your browser",
      errorMsg: `Failed to open Git Truck in your browser. To continue, open this link manually:\n\n${publicURL.toString()}\n`
    })
  }
}
