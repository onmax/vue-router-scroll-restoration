<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import FixtureRows from '../FixtureRows.vue'

const route = useRoute()
const loaded = ref(false)
onMounted(() => {
  setTimeout(() => loaded.value = true, 350)
})
</script>

<!-- Several root elements and two unnamed scrollers, as in a list and a detail dashboard panel -->
<!-- eslint-disable vue/no-multiple-template-root -->
<template>
  <h1 data-testid="title">
    Panel
  </h1>
  <RouterLink
    v-if="route.params.id"
    data-testid="next-panel"
    to="/group/2"
  >
    Next
  </RouterLink>
  <div
    data-testid="panel"
    class="panel"
  >
    <FixtureRows label="Panel" />
  </div>
  <div
    v-if="loaded"
    data-testid="detail"
    class="panel"
  >
    <FixtureRows label="Detail" />
  </div>
  <div
    data-testid="short"
    class="panel"
  >
    <FixtureRows
      label="Short"
      :count="8"
    />
  </div>
  <div
    data-testid="sibling"
    class="panel"
  >
    <FixtureRows label="Sibling" />
  </div>
  <aside
    v-if="loaded"
    data-scroll-restoration-id="marked"
    data-testid="marked"
    class="panel"
  >
    <FixtureRows label="Marked" />
  </aside>
  <section><FixtureRows label="Outer" /></section>
</template>

<style>
.panel { height: 300px; margin: 0 20px 20px; overflow-y: auto; border: 1px solid var(--line); border-radius: 8px; }
</style>
