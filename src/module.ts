import type { NuxtModule } from 'nuxt/schema'
import { addPlugin, addTemplate, addTypeTemplate, createResolver, defineNuxtModule } from '@nuxt/kit'

export interface ModuleOptions {
  /**
   * Selectors of the elements that scroll, besides the window. Elements with
   * `data-scroll-restoration-id` are tracked as well. Without it, the scrollers around the routed
   * page and those inside it are found on the page.
   */
  containers?: string[]
  /**
   * Keep re-applying a restored position while content loads, for at most this many milliseconds.
   * User input or a new navigation stops it. `false` restores once.
   * @default 3000
   */
  settle: number | false
}

const scrollRestoration: NuxtModule<ModuleOptions, ModuleOptions, false> = defineNuxtModule<ModuleOptions>({
  meta: {
    name: 'vue-router-scroll-restoration',
    configKey: 'scrollRestoration',
    compatibility: { nuxt: '>=4.0.0' },
  },
  defaults: {
    settle: 3000,
  },
  async setup(options, nuxt) {
    const resolver = createResolver(import.meta.url)
    // the module has always restored the window too
    if (options.containers)
      options.containers = [...new Set([...options.containers, 'window'])]
    // Nuxt reads this file to see whether it defines `routes`. A path without an extension can't be
    // read, so Nuxt assumes it does and turns off `experimental.early404`.
    const routerOptions = await resolver.resolvePath('./runtime/nuxt/router.options')

    const { dst } = addTemplate({
      filename: 'scroll-restoration-options.mjs',
      getContents: () => `export default ${JSON.stringify(options)}`,
    })
    addTemplate({
      filename: 'scroll-restoration-options.d.mts',
      getContents: () => `declare const options: import(${JSON.stringify(resolver.resolve('./module'))}).ModuleOptions\nexport default options\n`,
    })
    addTypeTemplate({
      filename: 'types/scroll-restoration.d.ts',
      getContents: () => [
        `import type { RouteLocationNormalized } from 'vue-router'`,
        '',
        `declare module 'nuxt/app' {`,
        '  interface PageMeta {',
        '    /**',
        '     * Shares one saved position between every visit to this route, links included, instead of',
        '     * one per history entry. Read from the matched leaf route only, so child routes don\'t inherit it.',
        '     */',
        '    scrollKey?: string | ((to: RouteLocationNormalized) => string | undefined)',
        '  }',
        '}',
        '',
        'export {}',
        '',
      ].join('\n'),
    })
    nuxt.options.alias['#scroll-restoration-options'] = dst

    // Right after Nuxt's built-in options, so an app's own `router.options` still wins
    nuxt.hook('pages:routerOptions', ({ files }) => {
      const index = files.findIndex(file => !file.optional)
      files.splice(index === -1 ? files.length : index, 0, { path: routerOptions })
    })
    addPlugin({ src: resolver.resolve('./runtime/nuxt/plugin.client'), mode: 'client' })
  },
})

export default scrollRestoration
