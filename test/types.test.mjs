import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'

const root = path.resolve(import.meta.dirname, '..')

function diagnosticsFor(tsconfigRel, virtualFileRel, sourceText) {
  const configPath = path.resolve(root, tsconfigRel)
  const parsed = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    ts.sys,
    path.dirname(configPath),
  )
  const virtualFile = path.resolve(root, virtualFileRel)
  const host = ts.createCompilerHost(parsed.options)
  const readFile = host.readFile.bind(host)
  const fileExists = host.fileExists.bind(host)
  host.readFile = file => path.resolve(file) === virtualFile ? sourceText : readFile(file)
  host.fileExists = file => path.resolve(file) === virtualFile ? true : fileExists(file)
  const program = ts.createProgram([...parsed.fileNames, virtualFile], parsed.options, host)
  return program.getSemanticDiagnostics(program.getSourceFile(virtualFile))
}

test('Nuxt module augments PageMeta and RouteMeta with scrollKey', () => {
  const valid = diagnosticsFor(
    'playground/tsconfig.json',
    'playground/app/__scroll_key_valid.ts',
    `import type { RouteMeta } from 'vue-router'
import type { ScrollRestorationOptions } from '../../src/runtime/index'
definePageMeta({ scrollKey: to => to.path, scrollToTop: (to, from) => to.path !== from.path })
export type Check = [ScrollRestorationOptions, RouteMeta['scrollKey'], RouteMeta['scrollToTop']]
`,
  )
  assert.deepEqual(valid.map(d => d.code), [])

  const invalid = diagnosticsFor(
    'playground/tsconfig.json',
    'playground/app/__scroll_key_invalid.ts',
    'definePageMeta({ scrollKey: 123 })\n',
  )
  assert.deepEqual(invalid.map(d => d.code), [2322])
})

test('Vue Router entry augments RouteMeta with scrollToTop', () => {
  const valid = diagnosticsFor(
    'playground-vue/tsconfig.json',
    'playground-vue/__scroll_to_top_valid.ts',
    `import type { RouteRecordRaw } from 'vue-router'
export const route: RouteRecordRaw = {
  path: '/keep',
  component: {},
  meta: { scrollToTop: (to, from) => to.path === from.path },
}
`,
  )
  assert.deepEqual(valid.map(d => d.code), [])

  const invalid = diagnosticsFor(
    'playground-vue/tsconfig.json',
    'playground-vue/__scroll_to_top_invalid.ts',
    `import type { RouteRecordRaw } from 'vue-router'
export const route: RouteRecordRaw = {
  path: '/keep',
  component: {},
  meta: { scrollToTop: 'yes' },
}
`,
  )
  assert.deepEqual(invalid.map(d => d.code), [2322])
})

test('README page transitions example typechecks under strict mode', () => {
  const readme = readFileSync(path.resolve(root, 'README.md'), 'utf8')
  const match = readme.match(/### Page transitions[\s\S]*?```ts\n([\s\S]*?)```/)
  assert.ok(match, 'expected a ts block under ### Page transitions in README.md')
  const snippet = match[1]
  const diagnostics = diagnosticsFor(
    'playground-vue/tsconfig.json',
    'playground-vue/__readme_transitions.ts',
    `import { createRouter, createWebHistory } from 'vue-router'
import { setupScrollRestoration } from '../src/runtime/index'
const router = createRouter({ history: createWebHistory(), routes: [] })
${snippet}
`,
  )
  assert.deepEqual(diagnostics.map(d => d.code), [])
})
